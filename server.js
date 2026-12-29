import 'dotenv/config';

import express from 'express';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import {
  AccessToken,
  RoomServiceClient,
  WebhookReceiver
} from 'livekit-server-sdk';

import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import db from './db.js';

const app = express();

const PORT = Number(process.env.PORT) || 3000;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const SECRET = process.env.JWT_SECRET;

const LIVEKIT_URL = process.env.LIVEKIT_URL;
const LIVEKIT_API_KEY = process.env.LIVEKIT_API_KEY;
const LIVEKIT_API_SECRET = process.env.LIVEKIT_API_SECRET;

const OWNER_EMAIL = String(
  process.env.OWNER_EMAIL || ''
).trim().toLowerCase();

const OWNER_PASSWORD = process.env.OWNER_PASSWORD;

if (!SECRET || SECRET.length < 32) {
  throw Error('JWT_SECRET must contain at least 32 characters.');
}

if (!LIVEKIT_URL || !LIVEKIT_API_KEY || !LIVEKIT_API_SECRET) {
  throw Error('Missing LiveKit environment variables.');
}

if (
  !OWNER_EMAIL ||
  !OWNER_PASSWORD ||
  OWNER_PASSWORD.length < 12
) {
  throw Error('Configure OWNER_EMAIL and OWNER_PASSWORD.');
}

const LIVEKIT_HTTP_URL = LIVEKIT_URL
  .replace(/^wss:/i, 'https:')
  .replace(/^ws:/i, 'http:');

const roomService = new RoomServiceClient(
  LIVEKIT_HTTP_URL,
  LIVEKIT_API_KEY,
  LIVEKIT_API_SECRET
);

const webhookReceiver = new WebhookReceiver(
  LIVEKIT_API_KEY,
  LIVEKIT_API_SECRET
);

app.disable('x-powered-by');

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader(
    'Referrer-Policy',
    'strict-origin-when-cross-origin'
  );
  next();
});

const asyncRoute = fn => (req, res, next) => {
  Promise.resolve(fn(req, res, next)).catch(next);
};

function clean(value, max = 200) {
  return String(value ?? '').trim().slice(0, max);
}

function validEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function publicUser(user) {
  if (!user) return null;

  return {
    id: user.id,
    email: user.email,
    role: user.role,
    approved: user.approved,
    avatar: user.avatar || '',
    coins: Number(user.coins || 0)
  };
}

function auth(req, res, next) {
  const header = req.headers.authorization || '';

  const token = header.startsWith('Bearer ')
    ? header.slice(7)
    : '';

  if (!token) {
    return res.status(401).json({
      error: 'Please login first.'
    });
  }

  try {
    const payload = jwt.verify(token, SECRET, {
      algorithms: ['HS256']
    });

    const user = db.findUserById(payload.id);

    if (!user) {
      return res.status(401).json({
        error: 'Account not found.'
      });
    }

    req.user = user;
    next();
  } catch {
    res.status(401).json({
      error: 'Session expired. Please login again.'
    });
  }
}

function ownerOnly(req, res, next) {
  if (req.user?.role !== 'owner') {
    return res.status(403).json({
      error: 'Owner access required.'
    });
  }

  next();
}

function requireHost(req, res, next) {
  if (!['host', 'owner'].includes(req.user.role)) {
    return res.status(403).json({
      error: 'Host account required.'
    });
  }

  if (
    req.user.role !== 'owner' &&
    Number(req.user.approved) !== 1
  ) {
    return res.status(403).json({
      error: 'Host account awaiting approval.'
    });
  }

  next();
}

function liveStream(room) {
  return db.findLiveByRoom(clean(room, 180));
}

async function issueLiveKitToken({
  identity,
  name,
  room,
  canPublish,
  canSubscribe
}) {
  const accessToken = new AccessToken(
    LIVEKIT_API_KEY,
    LIVEKIT_API_SECRET,
    {
      identity: String(identity),
      name: clean(name, 120),
      ttl: '2h'
    }
  );

  accessToken.addGrant({
    roomJoin: true,
    room: clean(room, 180),
    canPublish,
    canSubscribe
  });

  return accessToken.toJwt();
}

/* LIVE VIEWERS */

const liveViewers = new Map();

function recordViewer(room, userId) {
  if (!liveViewers.has(room)) {
    liveViewers.set(room, new Map());
  }

  liveViewers.get(room).set(String(userId), Date.now());
}

function getViewerCount(room) {
  const viewers = liveViewers.get(room);
  if (!viewers) return 0;

  const cutoff = Date.now() - 45000;

  for (const [id, timestamp] of viewers) {
    if (timestamp < cutoff) viewers.delete(id);
  }

  if (!viewers.size) {
    liveViewers.delete(room);
    return 0;
  }

  return viewers.size;
}

async function endStream(room, userId, force = false) {
  const stream = liveStream(room);

  if (!stream) {
    liveViewers.delete(room);
    return false;
  }

  const stopped = db.stopStream(room, userId, force);

  if (!stopped) return false;

  liveViewers.delete(room);

  try {
    await roomService.deleteRoom(room);
  } catch (error) {
    console.error('LiveKit cleanup:', error.message);
  }

  return true;
}

/* LIVEKIT WEBHOOK */

app.post(
  '/api/livekit/webhook',
  express.raw({
    type: 'application/webhook+json',
    limit: '1mb'
  }),
  asyncRoute(async (req, res) => {
    const rawBody = req.body.toString('utf8');

    let event;

    try {
      event = await webhookReceiver.receive(
        rawBody,
        req.headers.authorization
      );
    } catch {
      return res.status(400).json({
        error: 'Invalid webhook.'
      });
    }

    if (event.event === 'participant_left') {
      const stream = liveStream(event.room?.name || '');

      if (
        stream &&
        String(stream.user_id) ===
        String(event.participant?.identity)
      ) {
        await endStream(stream.room, stream.user_id, true);
      }
    }

    res.json({ success: true });
  })
);

/*
  Video uploads are sent as base64 JSON.
  A 25 MB file can exceed 33 MB after encoding.
*/

app.use(express.json({ limit: '36mb' }));

app.use(express.static(
  path.join(__dirname, 'public')
));

app.get('/', (req, res) => {
  res.sendFile(
    path.join(__dirname, 'public', 'index.html')
  );
});

app.get('/host', (req, res) => {
  res.sendFile(
    path.join(__dirname, 'public', 'host.html')
  );
});

app.get('/admin', (req, res) => {
  res.sendFile(
    path.join(__dirname, 'public', 'admin.html')
  );
});

/* HEALTH */

app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    app: 'HILLIX LIVE',
    time: Date.now()
  });
});

/* REGISTRATION */

app.post('/api/register', asyncRoute(async (req, res) => {
  const email = clean(req.body.email, 120).toLowerCase();
  const password = String(req.body.password || '');

  if (!validEmail(email)) {
    return res.status(400).json({
      error: 'Enter a valid email.'
    });
  }

  if (password.length < 8 || password.length > 100) {
    return res.status(400).json({
      error: 'Password must be 8–100 characters.'
    });
  }

  if (db.findUserByEmail(email)) {
    return res.status(409).json({
      error: 'Email already registered.'
    });
  }

  const wantHost = req.body.wantHost === true;

  const hash = await bcrypt.hash(password, 12);

  const user = db.addUser({
    email,
    password: hash,
    role: wantHost ? 'host' : 'viewer',
    approved: wantHost ? 1 : 0,
    coins: 1000
  });

  res.status(201).json({
    success: true,
    user: publicUser(user)
  });
}));

/* LOGIN */

app.post('/api/login', asyncRoute(async (req, res) => {
  const email = clean(req.body.email, 120).toLowerCase();
  const password = String(req.body.password || '');

  const user = db.findUserByEmail(email);

  if (
    !user ||
    !(await bcrypt.compare(password, user.password))
  ) {
    return res.status(401).json({
      error: 'Incorrect email or password.'
    });
  }

  const token = jwt.sign(
    { id: user.id },
    SECRET,
    {
      algorithm: 'HS256',
      expiresIn: '7d'
    }
  );

  res.json({
    token,
    ...publicUser(user)
  });
}));

app.get('/api/me', auth, (req, res) => {
  res.json(publicUser(req.user));
});

/* AVATAR */

app.post('/api/avatar', auth, (req, res) => {
  const avatar = String(req.body.avatar || '');

  if (
    !/^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(avatar)
  ) {
    return res.status(400).json({
      error: 'Invalid image format.'
    });
  }

  if (avatar.length > 900000) {
    return res.status(413).json({
      error: 'Avatar too large.'
    });
  }

  db.updateUser(req.user.id, { avatar });

  res.json({ success: true });
});

/* OWNER MANAGEMENT */

app.get('/api/admin/users', auth, ownerOnly, (req, res) => {
  res.json(db.getUsers().map(publicUser));
});

function approveUser(req, res) {
  const id = req.body.id ?? req.body.userId;
  const user = db.findUserById(id);

  if (!user) {
    return res.status(404).json({ error: 'User not found.' });
  }

  if (user.role === 'owner') {
    return res.status(403).json({
      error: 'Owner account protected.'
    });
  }

  db.updateUser(id, {
    role: 'host',
    approved: 1
  });

  res.json({ success: true });
}

async function revokeUser(req, res) {
  const id = req.body.id ?? req.body.userId;
  const user = db.findUserById(id);

  if (!user) {
    return res.status(404).json({ error: 'User not found.' });
  }

  if (user.role === 'owner') {
    return res.status(403).json({
      error: 'Owner account protected.'
    });
  }

  const streams = db.getLiveStreams().filter(
    stream => String(stream.user_id) === String(id)
  );

  for (const stream of streams) {
    await endStream(stream.room, id, true);
  }

  db.updateUser(id, {
    role: 'viewer',
    approved: 0
  });

  res.json({ success: true });
}

async function deleteUser(req, res) {
  const id = req.body.id ?? req.body.userId;
  const user = db.findUserById(id);

  if (!user) {
    return res.status(404).json({ error: 'User not found.' });
  }

  if (user.role === 'owner') {
    return res.status(403).json({
      error: 'Owner account protected.'
    });
  }

  const streams = db.getLiveStreams().filter(
    stream => String(stream.user_id) === String(id)
  );

  for (const stream of streams) {
    await endStream(stream.room, id, true);
  }

  db.deleteUser(id);

  res.json({ success: true });
}

for (const prefix of ['/api/admin', '/api/admin/users']) {
  app.post(
    `${prefix}/approve`,
    auth,
    ownerOnly,
    asyncRoute(approveUser)
  );

  app.post(
    `${prefix}/revoke`,
    auth,
    ownerOnly,
    asyncRoute(revokeUser)
  );

  app.post(
    `${prefix}/delete`,
    auth,
    ownerOnly,
    asyncRoute(deleteUser)
  );
}

app.get('/api/admin/streams', auth, ownerOnly, (req, res) => {
  res.json(
    db.getAllStreams().map(stream => ({
      ...stream,
      host: db.findUserById(stream.user_id)?.email || 'Unknown',
      viewers: getViewerCount(stream.room)
    }))
  );
});

async function adminStopStream(req, res) {
  const room = clean(req.body.room, 180);

  if (!room) {
    return res.status(400).json({ error: 'Room required.' });
  }

  const stopped = await endStream(room, req.user.id, true);

  if (!stopped) {
    return res.status(404).json({
      error: 'Stream not found.'
    });
  }

  res.json({ success: true });
}

app.post(
  '/api/admin/stop',
  auth,
  ownerOnly,
  asyncRoute(adminStopStream)
);

app.post(
  '/api/admin/streams/stop',
  auth,
  ownerOnly,
  asyncRoute(adminStopStream)
);

/* LIVE STREAM START */

app.post(
  '/api/stream/start',
  auth,
  requireHost,
  asyncRoute(async (req, res) => {
    const existing = db.getLiveStreams().find(
      stream =>
        String(stream.user_id) === String(req.user.id)
    );

    if (existing) {
      return res.status(409).json({
        error: 'You already have an active stream.'
      });
    }

    const title = clean(
      req.body.title || 'HILLIX LIVE Stream',
      100
    );

    const room =
      `hillix-${req.user.id}-${crypto.randomUUID()}`;

    const token = await issueLiveKitToken({
      identity: req.user.id,
      name: req.user.email,
      room,
      canPublish: true,
      canSubscribe: true
    });

    db.addStream({
      room,
      title,
      user_id: req.user.id,
      host_email: req.user.email,
      started_at: Date.now()
    });

    res.json({
      success: true,
      room,
      url: LIVEKIT_URL,
      token
    });
  })
);

/* STOP STREAM */

app.post(
  '/api/stream/stop',
  auth,
  asyncRoute(async (req, res) => {
    const room = clean(req.body.room, 180);
    const stream = liveStream(room);

    if (!room) {
      return res.status(400).json({
        error: 'Room required.'
      });
    }

    if (!stream) {
      return res.json({ success: true });
    }

    if (
      String(stream.user_id) !== String(req.user.id) &&
      req.user.role !== 'owner'
    ) {
      return res.status(403).json({
        error: 'Cannot stop this stream.'
      });
    }

    await endStream(
      room,
      req.user.id,
      req.user.role === 'owner'
    );

    res.json({ success: true });
  })
);

/* LIVE STREAM LIST */

app.get('/api/streams/live', (req, res) => {
  const streams = db.getLiveStreams().map(stream => {
    const host = db.findUserById(stream.user_id);

    return {
      room: stream.room,
      title: stream.title,
      host: host?.email || stream.host_email,
      hostId: stream.user_id,
      avatar: host?.avatar || '',
      followers: db.getFollowers(stream.user_id).length,
      likes: db.getLikeCount(stream.room),
      coins: Number(host?.coins || 0),
      viewers: getViewerCount(stream.room)
    };
  });

  res.json(streams);
});

/* JOIN LIVE STREAM */

app.post(
  '/api/stream/join',
  auth,
  asyncRoute(async (req, res) => {
    const room = clean(req.body.room, 180);

    if (!liveStream(room)) {
      return res.status(404).json({
        error: 'Stream is no longer live.'
      });
    }

    const token = await issueLiveKitToken({
      identity: req.user.id,
      name: req.user.email,
      room,
      canPublish: false,
      canSubscribe: true
    });

    res.json({
      success: true,
      url: LIVEKIT_URL,
      token
    });
  })
);

/* VIEWERS */

app.post('/api/viewer/heartbeat', auth, (req, res) => {
  const room = clean(req.body.room, 180);

  if (!liveStream(room)) {
    liveViewers.delete(room);

    return res.status(404).json({
      error: 'Stream ended.'
    });
  }

  recordViewer(room, req.user.id);

  res.json({
    success: true,
    viewers: getViewerCount(room)
  });
});

app.get('/api/viewers/:room', (req, res) => {
  const room = clean(req.params.room, 180);

  res.json({
    count: liveStream(room)
      ? getViewerCount(room)
      : 0
  });
});

/* CO-HOST REQUESTS */

app.post('/api/cohost/request', auth, (req, res) => {
  const room = clean(req.body.room, 180);
  const stream = liveStream(room);

  if (!stream) {
    return res.status(404).json({
      error: 'Stream ended.'
    });
  }

  if (String(stream.user_id) === String(req.user.id)) {
    return res.status(400).json({
      error: 'You are already the host.'
    });
  }

  const request = db.requestCohost(room, req.user.id);

  res.json({
    success: true,
    request
  });
});

app.get('/api/cohost/status/:room', auth, (req, res) => {
  const room = clean(req.params.room, 180);

  if (!liveStream(room)) {
    return res.json({ status: 'ended' });
  }

  const request = db.getCohostRequest(room, req.user.id);

  res.json({
    status: request?.status || 'none'
  });
});

app.get('/api/cohost/requests/:room', auth, (req, res) => {
  const room = clean(req.params.room, 180);
  const stream = liveStream(room);

  if (!stream) {
    return res.status(404).json({
      error: 'Stream ended.'
    });
  }

  if (
    String(stream.user_id) !== String(req.user.id) &&
    req.user.role !== 'owner'
  ) {
    return res.status(403).json({
      error: 'Host access required.'
    });
  }

  res.json(
    db.getCohostRequests(room).map(request => ({
      ...request,
      email:
        db.findUserById(request.user_id)?.email || 'Unknown',
      avatar:
        db.findUserById(request.user_id)?.avatar || ''
    }))
  );
});

function changeCohostStatus(status) {
  return (req, res) => {
    const room = clean(req.body.room, 180);
    const stream = liveStream(room);

    if (!stream) {
      return res.status(404).json({
        error: 'Stream ended.'
      });
    }

    if (
      String(stream.user_id) !== String(req.user.id) &&
      req.user.role !== 'owner'
    ) {
      return res.status(403).json({
        error: 'Host access required.'
      });
    }

    const request = db.setCohostStatus(
      room,
      req.body.userId,
      status
    );

    if (!request) {
      return res.status(404).json({
        error: 'Request not found.'
      });
    }

    res.json({ success: true });
  };
}

app.post(
  '/api/cohost/approve',
  auth,
  changeCohostStatus('approved')
);

app.post(
  '/api/cohost/decline',
  auth,
  changeCohostStatus('declined')
);

app.post(
  '/api/cohost/join',
  auth,
  asyncRoute(async (req, res) => {
    const room = clean(req.body.room, 180);

    if (!liveStream(room)) {
      return res.status(404).json({
        error: 'Stream ended.'
      });
    }

    const request = db.getCohostRequest(
      room,
      req.user.id
    );

    if (request?.status !== 'approved') {
      return res.status(403).json({
        error: 'Co-host request not approved.'
      });
    }

    const token = await issueLiveKitToken({
      identity: req.user.id,
      name: req.user.email,
      room,
      canPublish: true,
      canSubscribe: true
    });

    res.json({
      success: true,
      url: LIVEKIT_URL,
      token
    });
  })
);

app.post('/api/cohost/leave', auth, (req, res) => {
  const room = clean(req.body.room, 180);

  const request = db.getCohostRequest(
    room,
    req.user.id
  );

  if (request?.status === 'approved') {
    db.setCohostStatus(room, req.user.id, 'ended');
  }

  res.json({ success: true });
});

/* CHAT */

app.get('/api/chat/:room', auth, (req, res) => {
  const room = clean(req.params.room, 180);

  res.json(
    liveStream(room)
      ? db.getChat(room)
      : []
  );
});

app.post('/api/chat/:room', auth, (req, res) => {
  const room = clean(req.params.room, 180);
  const messageText = clean(req.body.text, 500);

  if (!liveStream(room)) {
    return res.status(404).json({
      error: 'Stream ended.'
    });
  }

  if (!messageText) {
    return res.status(400).json({
      error: 'Message cannot be empty.'
    });
  }

  const message = db.addChat(
    room,
    req.user.email,
    messageText
  );

  res.json({
    success: true,
    message
  });
});

/* GIFTS */

const giftTypes = [
  { id:'rose', name:'Rose', icon:'🌹', price:10 },
  { id:'heart', name:'Heart', icon:'❤️', price:20 },
  { id:'star', name:'Star', icon:'⭐', price:50 },
  { id:'diamond', name:'Diamond', icon:'💎', price:100 },
  { id:'crown', name:'Crown', icon:'👑', price:250 },
  { id:'rocket', name:'Rocket', icon:'🚀', price:500 },
  { id:'lion', name:'Lion', icon:'🦁', price:1000 },
  { id:'fire', name:'Fire', icon:'🔥', price:5 },
  { id:'coffee', name:'Coffee', icon:'☕', price:15 },
  { id:'balloon', name:'Balloon', icon:'🎈', price:30 }
];

app.get('/api/gift/types', (req, res) => {
  res.json(giftTypes);
});

app.post('/api/gift/send', auth, (req, res) => {
  const room = clean(req.body.room, 180);
  const giftId = clean(req.body.giftId, 50);

  const stream = liveStream(room);

  if (!stream) {
    return res.status(404).json({
      error: 'Stream ended.'
    });
  }

  const gift = giftTypes.find(item => item.id === giftId);

  if (!gift) {
    return res.status(400).json({
      error: 'Invalid gift.'
    });
  }

  if (String(stream.user_id) === String(req.user.id)) {
    return res.status(400).json({
      error: 'You cannot gift yourself.'
    });
  }

  const sender = db.findUserById(req.user.id);
  const host = db.findUserById(stream.user_id);

  if (!sender || !host) {
    return res.status(404).json({
      error: 'User not found.'
    });
  }

  try {
    const result = db.sendGift(
      sender.id,
      host.id,
      {
        room,
        fromEmail: sender.email,
        toEmail: host.email,
        icon: gift.icon,
        name: gift.name,
        price: gift.price
      }
    );

    res.json({
      success: true,
      coinsLeft: result.coinsLeft
    });
  } catch (error) {
    res.status(400).json({
      error: error.message
    });
  }
});

app.get('/api/gift/list/:room', auth, (req, res) => {
  const room = clean(req.params.room, 180);

  res.json(
    liveStream(room)
      ? db.getGifts(room)
      : []
  );
});

app.get('/api/gift/feed/:room', (req, res) => {
  res.json(
    db.getGifts(clean(req.params.room, 180)).slice(-50)
  );
});

/* FOLLOWERS */

app.post('/api/follow', auth, (req, res) => {
  const targetId = req.body.userId;

  if (String(targetId) === String(req.user.id)) {
    return res.status(400).json({
      error: 'Cannot follow yourself.'
    });
  }

  if (!db.findUserById(targetId)) {
    return res.status(404).json({
      error: 'User not found.'
    });
  }

  db.follow(req.user.id, targetId);

  res.json({
    success: true,
    following: true,
    followers: db.getFollowers(targetId).length
  });
});

app.post('/api/unfollow', auth, (req, res) => {
  const targetId = req.body.userId;

  if (!db.findUserById(targetId)) {
    return res.status(404).json({
      error: 'User not found.'
    });
  }

  db.unfollow(req.user.id, targetId);

  res.json({
    success: true,
    following: false,
    followers: db.getFollowers(targetId).length
  });
});

app.get('/api/follow/status/:userId', auth, (req, res) => {
  const targetId = req.params.userId;

  res.json({
    following: db.isFollowing(req.user.id, targetId),
    followers: db.getFollowers(targetId).length
  });
});

app.get('/api/followers/:userId', auth, (req, res) => {
  res.json(
    db.getFollowers(req.params.userId).map(follower => {
      const user = db.findUserById(follower.follower_id);

      return {
        id: user?.id,
        email: user?.email,
        avatar: user?.avatar || ''
      };
    })
  );
});

/* LIKES */

app.post('/api/like', auth, (req, res) => {
  const room = clean(req.body.room, 180);

  if (!liveStream(room)) {
    return res.status(404).json({
      error: 'Stream ended.'
    });
  }

  const count = db.likeRoom(room, req.user.id);

  res.json({
    success: true,
    liked: true,
    count
  });
});

app.post('/api/like/tap', auth, (req, res) => {
  const room = clean(req.body.room, 180);

  if (!liveStream(room)) {
    return res.status(404).json({
      error: 'Stream ended.'
    });
  }

  const count = db.tapLike(room, req.user.id);

  res.json({
    success: true,
    liked: true,
    count
  });
});

app.post('/api/unlike', auth, (req, res) => {
  const room = clean(req.body.room, 180);

  if (!liveStream(room)) {
    return res.status(404).json({
      error: 'Stream ended.'
    });
  }

  const count = db.unlikeRoom(room, req.user.id);

  res.json({
    success: true,
    liked: false,
    count
  });
});

app.get('/api/likes/:room', (req, res) => {
  res.json({
    count: db.getLikeCount(
      clean(req.params.room, 180)
    )
  });
});

/* NOTIFICATIONS */

app.get('/api/notifications', auth, (req, res) => {
  res.json(db.getNotifications(req.user.id));
});

app.post('/api/notifications/read', auth, (req, res) => {
  db.markNotificationsRead(req.user.id);
  res.json({ success: true });
});

/* VIDEO UPLOADS */

const MAX_VIDEO_BYTES = 25 * 1024 * 1024;

function videoPublic(video) {
  const creator = db.findUserById(video.user_id);

  return {
    id: video.id,
    title: video.title,
    description: video.description,
    category: video.category,
    creator: creator?.email || 'Creator',
    user_id: video.user_id,
    created_at: video.created_at
  };
}

app.post('/api/videos', auth, requireHost, (req, res) => {
  const title = clean(req.body.title, 100);
  const description = clean(req.body.description, 500);
  const category = clean(req.body.category || 'general', 30);
  const data = String(req.body.data || '');

  if (!title) {
    return res.status(400).json({
      error: 'Video title required.'
    });
  }

  if (!['general','drama','music','gaming','comedy'].includes(category)) {
    return res.status(400).json({
      error: 'Invalid video category.'
    });
  }

  const match = data.match(
    /^data:(video\/mp4|video\/webm);base64,([A-Za-z0-9+/]+={0,2})$/
  );

  if (!match) {
    return res.status(400).json({
      error: 'Upload an MP4 or WebM video.'
    });
  }

  const buffer = Buffer.from(match[2], 'base64');

  if (!buffer.length || buffer.length > MAX_VIDEO_BYTES) {
    return res.status(413).json({
      error: 'Video must be between 1 byte and 25 MB.'
    });
  }

  const video = db.addVideo({
    user_id: req.user.id,
    title,
    description,
    category,
    mime: match[1],
    data: data
  });

  res.status(201).json({
    success: true,
    video: videoPublic(video)
  });
});

app.get('/api/videos', (req, res) => {
  const category = clean(req.query.category || '', 30);

  res.json(
    db.getVideos(category).map(videoPublic)
  );
});

app.get('/api/videos/mine', auth, (req, res) => {
  res.json(
    db.getMyVideos(req.user.id).map(videoPublic)
  );
});

app.get('/api/videos/:id/media', (req, res) => {
  const video = db.findVideo(req.params.id);

  if (!video || !video.published) {
    return res.status(404).json({
      error: 'Video not found.'
    });
  }

  const match = String(video.data || '').match(
    /^data:(video\/mp4|video\/webm);base64,([A-Za-z0-9+/]+={0,2})$/
  );

  if (!match) {
    return res.status(404).json({
      error: 'Video media unavailable.'
    });
  }

  const buffer = Buffer.from(match[2], 'base64');
  const size = buffer.length;

  res.setHeader('Content-Type', match[1]);
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Cache-Control', 'private, max-age=60');

  const range = req.headers.range;

  if (range) {
    const parsed = /^bytes=(\d*)-(\d*)$/.exec(range);

    if (!parsed || (!parsed[1] && !parsed[2])) {
      res.setHeader('Content-Range', `bytes */${size}`);
      return res.sendStatus(416);
    }

    let start;
    let end;

    if (!parsed[1]) {
      const suffix = Number(parsed[2]);
      if (!Number.isSafeInteger(suffix) || suffix <= 0) {
        res.setHeader('Content-Range', `bytes */${size}`);
        return res.sendStatus(416);
      }
      start = Math.max(0, size - suffix);
      end = size - 1;
    } else {
      start = Number(parsed[1]);
      end = parsed[2] ? Number(parsed[2]) : size - 1;
    }

    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start >= size ||
      end < start
    ) {
      res.setHeader('Content-Range', `bytes */${size}`);
      return res.sendStatus(416);
    }

    end = Math.min(end, size - 1);

    res.status(206);
    res.setHeader(
      'Content-Range',
      `bytes ${start}-${end}/${size}`
    );
    res.setHeader('Content-Length', end - start + 1);

    return res.end(buffer.subarray(start, end + 1));
  }

  res.setHeader('Content-Length', size);
  res.end(buffer);
});

/* ERROR HANDLER */

app.use((error, req, res, next) => {
  console.error('Server error:', error);

  if (res.headersSent) return next(error);

  if (error.type === 'entity.too.large') {
    return res.status(413).json({
      error: 'Upload exceeds the server size limit.'
    });
  }

  res.status(500).json({
    error: 'An unexpected server error occurred.'
  });
});

/* OWNER SETUP */

async function setupOwner() {
  if (!validEmail(OWNER_EMAIL)) {
    throw Error('Invalid OWNER_EMAIL.');
  }

  let owner = db.findUserByEmail(OWNER_EMAIL);

  if (!owner) {
    const hash = await bcrypt.hash(OWNER_PASSWORD, 12);

    owner = db.addUser({
      email: OWNER_EMAIL,
      password: hash,
      role: 'owner',
      approved: 1,
      coins: 0
    });

    console.log('Owner account created.');
  } else if (owner.role !== 'owner') {
    throw Error(
      'OWNER_EMAIL belongs to a non-owner account.'
    );
  }
}

/* START SERVER */

setupOwner()
  .then(() => {
    app.listen(PORT, () => {
      console.log(
        `HILLIX LIVE running on port ${PORT}`
      );
    });
  })
  .catch(error => {
    console.error('HILLIX LIVE startup failed:', error);
    process.exit(1);
  });
