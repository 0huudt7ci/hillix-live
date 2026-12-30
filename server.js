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
  throw new Error('JWT_SECRET must contain at least 32 characters.');
}

if (!LIVEKIT_URL || !LIVEKIT_API_KEY || !LIVEKIT_API_SECRET) {
  throw new Error('Missing LiveKit environment variables.');
}

if (!OWNER_EMAIL || !OWNER_PASSWORD || OWNER_PASSWORD.length < 12) {
  throw new Error('Configure OWNER_EMAIL and a strong OWNER_PASSWORD.');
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

/* SECURITY */

app.disable('x-powered-by');

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

/* LIVEKIT WEBHOOK */

app.post(
  '/api/livekit/webhook',
  express.raw({
    type: 'application/webhook+json',
    limit: '1mb'
  }),
  async (req, res) => {
    try {
      const rawBody = req.body.toString('utf8');

      const event = await webhookReceiver.receive(
        rawBody,
        req.headers.authorization
      );

      if (event.event === 'participant_left') {
        const stream = db.findLiveByRoom(
          event.room?.name || ''
        );

        if (
          stream &&
          String(stream.user_id) ===
          String(event.participant?.identity)
        ) {
          await endStream(
            stream.room,
            stream.user_id,
            true
          );
        }
      }

      res.json({ success: true });
    } catch (error) {
      console.error('LiveKit webhook error:', error);
      res.status(400).json({ error: 'Invalid webhook.' });
    }
  }
);

/* EXPRESS */

app.use(express.json({ limit: '1mb' }));

app.use(express.static(
  path.join(__dirname, 'public')
));

/* PAGES */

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

/* HELPERS */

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
    roleapp.use(express.json());// =====================================
// HILLIX LIVE - FOLLOW SYSTEM
// =====================================

const fs = require("fs");
const path = require("path");

const followFile = path.join(__dirname, "follows.json");

function loadFollows() {
  if (!fs.existsSync(followFile)) {
    fs.writeFileSync(followFile, "{}");
  }

  return JSON.parse(fs.readFileSync(followFile, "utf8"));
}

function saveFollows(data) {
  fs.writeFileSync(
    followFile,
    JSON.stringify(data, null, 2)
  );
}

// FOLLOW USER
app.post("/api/follow", (req, res) => {
  const { userId, targetId } = req.body || {};

  if (
    typeof userId !== "string" ||
    typeof targetId !== "string" ||
    !userId.trim() ||
    !targetId.trim()
  ) {
    return res.status(400).json({
      error: "Both user IDs are required"
    });
  }

  if (userId === targetId) {
    return res.status(400).json({
      error: "You cannot follow yourself"
    });
  }

  const follows = loadFollows();

  if (!follows[userId]) {
    follows[userId] = [];
  }

  if (!follows[userId].includes(targetId)) {
    follows[userId].push(targetId);
  }

  saveFollows(follows);

  res.json({
    success: true,
    following: true
  });
});

// UNFOLLOW USER
app.post("/api/unfollow", (req, res) => {
  const { userId, targetId } = req.body || {};

  if (!userId || !targetId) {
    return res.status(400).json({
      error: "Both user IDs are required"
    });
  }

  const follows = loadFollows();

  if (follows[userId]) {
    follows[userId] = follows[userId].filter(
      id => id !== targetId
    );
  }

  saveFollows(follows);

  res.json({
    success: true,
    following: false
  });
});

// GET FOLLOWERS
app.get("/api/followers/:userId", (req, res) => {
  const follows = loadFollows();
  const userId = req.params.userId;

  const followers = Object.keys(follows).filter(
    id => follows[id].includes(userId)
  );

  res.json({
    followers,
    count: followers.length
  });
});

// GET FOLLOWING
app.get("/api/following/:userId", (req, res) => {
  const follows = loadFollows();

  const following = follows[req.params.userId] || [];

  res.json({
    following,
    count: following.length
  });
});

// GET FOLLOW STATUS
app.get("/api/follow-status", (req, res) => {
  const { userId, targetId } = req.query;

  const follows = loadFollows();

  const following = (follows[userId] || []).includes(targetId);

  res.json({ following });
});import 'dotenv/config';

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
  throw new Error(
    'JWT_SECRET must contain at least 32 characters.'
  );
}

if (
  !LIVEKIT_URL ||
  !LIVEKIT_API_KEY ||
  !LIVEKIT_API_SECRET
) {
  throw new Error(
    'Missing LiveKit environment variables.'
  );
}

if (
  !OWNER_EMAIL ||
  !OWNER_PASSWORD ||
  OWNER_PASSWORD.length < 12
) {
  throw new Error(
    'Configure OWNER_EMAIL and a strong OWNER_PASSWORD.'
  );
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

/*
  LIVEKIT WEBHOOK

  Configure the LiveKit webhook URL as:

  https://YOUR-DOMAIN/api/livekit/webhook

  The webhook must receive the original raw request body.
*/

app.post(
  '/api/livekit/webhook',
  express.raw({ type: 'application/webhook+json', limit: '1mb' }),
  async (req, res) => {
    try {
      const rawBody = req.body.toString('utf8');

      const event = await webhookReceiver.receive(
        rawBody,
        req.headers.authorization
      );

      if (event.event === 'participant_left') {
        const stream = db.findLiveByRoom(
          event.room?.name || ''
        );

        if (
          stream &&
          String(stream.user_id) ===
          String(event.participant?.identity)
        ) {
          await endStream(stream.room, stream.user_id, true);
        }
      }

      res.json({ success: true });
    } catch (error) {
      console.error('LiveKit webhook error:', error);
      res.status(400).json({
        error: 'Invalid webhook.'
      });
    }
  }
);

app.use(express.json({ limit: '1mb' }));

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

/* AUTHENTICATION */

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

/* LIVE STREAM HELPERS */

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

/* VIEWER TRACKING */

const liveViewers = new Map();

function recordViewer(room, userId) {
  if (!liveViewers.has(room)) {
    liveViewers.set(room, new Map());
  }

  liveViewers.get(room).set(
    String(userId),
    Date.now()
  );
}

function getViewerCount(room) {
  const viewers = liveViewers.get(room);

  if (!viewers) return 0;

  const cutoff = Date.now() - 45000;

  for (const [id, timestamp] of viewers) {
    if (timestamp < cutoff) {
      viewers.delete(id);
    }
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

  const stopped = db.stopStream(
    room,
    userId,
    force
  );

  if (!stopped) return false;

  liveViewers.delete(room);

  try {
    await roomService.deleteRoom(room);
  } catch (error) {
    console.error(
      'LiveKit room cleanup:',
      error.message
    );
  }

  return true;
}

/* OWNER SETUP */

async function setupOwner() {
  if (!validEmail(OWNER_EMAIL)) {
    throw new Error('Invalid OWNER_EMAIL.');
  }

  let owner = db.findUserByEmail(OWNER_EMAIL);

  if (!owner) {
    const hash = await bcrypt.hash(
      OWNER_PASSWORD,
      12
    );

    owner = db.addUser({
      email: OWNER_EMAIL,
      password: hash,
      role: 'owner',
      approved: 1,
      coins: 0
    });

    console.log('Owner account created.');
  } else if (owner.role !== 'owner') {
    // Do not automatically promote an existing account.
    throw new Error(
      'OWNER_EMAIL belongs to a non-owner account.'
    );
  }
}

/* HEALTH */

app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    app: 'HILLIX LIVE',
    time: Date.now()
  });
});

/* REGISTER */

app.post('/api/register', asyncRoute(async (req, res) => {
  const email = clean(
    req.body.email,
    120
  ).toLowerCase();

  const password = String(
    req.body.password || ''
  );

  if (!validEmail(email)) {
    return res.status(400).json({
      error: 'Enter a valid email.'
    });
  }

  if (
    password.length < 8 ||
    password.length > 100
  ) {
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
  const email = clean(
    req.body.email,
    120
  ).toLowerCase();

  const password = String(
    req.body.password || ''
  );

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

/* OWNER USER MANAGEMENT */

app.get(
  '/api/admin/users',
  auth,
  ownerOnly,
  (req, res) => {
    res.json(db.getUsers().map(publicUser));
  }
);

function approveUser(req, res) {
  const id = req.body.id ?? req.body.userId;

  const user = db.findUserById(id);

  if (!user) {
    return res.status(404).json({
      error: 'User not found.'
    });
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
    return res.status(404).json({
      error: 'User not found.'
    });
  }

  if (user.role === 'owner') {
    return res.status(403).json({
      error: 'Owner account protected.'
    });
  }

  const streams = db.getLiveStreams().filter(
    s => String(s.user_id) === String(id)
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
    return res.status(404).json({
      error: 'User not found.'
    });
  }

  if (user.role === 'owner') {
    return res.status(403).json({
      error: 'Owner account protected.'
    });
  }

  const streams = db.getLiveStreams().filter(
    s => String(s.user_id) === String(id)
  );

  for (const stream of streams) {
    await endStream(stream.room, id, true);
  }

  db.deleteUser(id);

  res.json({ success: true });
}

for (const prefix of [
  '/api/admin',
  '/api/admin/users'
]) {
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

/* OWNER STREAM MANAGEMENT */

app.get(
  '/api/admin/streams',
  auth,
  ownerOnly,
  (req, res) => {
    const streams = db.getAllStreams().map(s => {
      const host = db.findUserById(s.user_id);

      return {
        ...s,
        host: host?.email || 'Unknown',
        viewers: getViewerCount(s.room)
      };
    });

    res.json(streams);
  }
);

async function adminStopStream(req, res) {
  const room = clean(req.body.room, 180);

  if (!room) {
    return res.status(400).json({
      error: 'Room required.'
    });
  }

  const stopped = await endStream(
    room,
    req.user.id,
    true
  );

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

/* START LIVE STREAM */

app.post(
  '/api/stream/start',
  auth,
  requireHost,
  asyncRoute(async (req, res) => {
    const existing = db.getLiveStreams().find(
      s => String(s.user_id) === String(req.user.id)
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

    const room = `hillix-${req.user.id}-${crypto.randomUUID()}`;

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

/* STOP LIVE STREAM */

app.post(
  '/api/stream/stop',
  auth,
  asyncRoute(async (req, res) => {
    const room = clean(req.body.room, 180);

    if (!room) {
      return res.status(400).json({
        error: 'Room required.'
      });
    }

    const stream = liveStream(room);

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
  const streams = db.getLiveStreams().map(s => {
    const host = db.findUserById(s.user_id);

    return {
      room: s.room,
      title: s.title,
      host: host?.email || s.host_email,
      hostId: s.user_id,
      avatar: host?.avatar || '',
      followers: db.getFollowers(s.user_id).length,
      likes: db.getLikeCount(s.room),
      coins: Number(host?.coins || 0),
      viewers: getViewerCount(s.room)
    };
  });

  res.json(streams);
});

/* JOIN STREAM */

app.post(
  '/api/stream/join',
  auth,
  asyncRoute(async (req, res) => {
    const room = clean(req.body.room, 180);

    const stream = liveStream(room);

    if (!stream) {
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

/* VIEWER COUNT */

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

/* CO-HOST REQUEST */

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

  const request = db.requestCohost(
    room,
    req.user.id
  );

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

  const request = db.getCohostRequest(
    room,
    req.user.id
  );

  res.json({
    status: request?.status || 'none'
  });
});

app.get(
  '/api/cohost/requests/:room',
  auth,
  (req, res) => {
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

    const requests = db.getCohostRequests(room).map(r => {
      const user = db.findUserById(r.user_id);

      return {
        ...r,
        email: user?.email || 'Unknown',
        avatar: user?.avatar || ''
      };
    });

    res.json(requests);
  }
);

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
    db.setCohostStatus(
      room,
      req.user.id,
      'ended'
    );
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
  const text = clean(req.body.text, 500);

  if (!liveStream(room)) {
    return res.status(404).json({
      error: 'Stream ended.'
    });
  }

  if (!text) {
    return res.status(400).json({
      error: 'Message cannot be empty.'
    });
  }

  const message = db.addChat(
    room,
    req.user.email,
    text
  );

  res.json({
    success: true,
    message
  });
});

/* GIFTS */

const giftTypes = [
  { id: 'rose', name: 'Rose', icon: '🌹', price: 10 },
  { id: 'heart', name: 'Heart', icon: '❤️', price: 20 },
  { id: 'star', name: 'Star', icon: '⭐', price: 50 },
  { id: 'diamond', name: 'Diamond', icon: '💎', price: 100 },
  { id: 'crown', name: 'Crown', icon: '👑', price: 250 },
  { id: 'rocket', name: 'Rocket', icon: '🚀', price: 500 },
  { id: 'lion', name: 'Lion', icon: '🦁', price: 1000 },
  { id: 'fire', name: 'Fire', icon: '🔥', price: 5 },
  { id: 'coffee', name: 'Coffee', icon: '☕', price: 15 },
  { id: 'balloon', name: 'Balloon', icon: '🎈', price: 30 }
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

  const gift = giftTypes.find(
    g => g.id === giftId
  );

  if (!gift) {
    return res.status(400).json({
      error: 'Invalid gift.'
    });
  }

  if (
    String(stream.user_id) ===
    String(req.user.id)
  ) {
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
  const room = clean(req.params.room, 180);

  res.json(
    db.getGifts(room).slice(-50)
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

  const target = db.findUserById(targetId);

  if (!target) {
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

app.get(
  '/api/follow/status/:userId',
  auth,
  (req, res) => {
    const targetId = req.params.userId;

    res.json({
      following: db.isFollowing(
        req.user.id,
        targetId
      ),
      followers: db.getFollowers(targetId).length
    });
  }
);

app.get('/api/followers/:userId', auth, (req, res) => {
  const list = db.getFollowers(
    req.params.userId
  ).map(f => {
    const user = db.findUserById(
      f.follower_id
    );

    return {
      id: user?.id,
      email: user?.email,
      avatar: user?.avatar || ''
    };
  });

  res.json(list);
});

/* NOTIFICATIONS */

app.get('/api/notifications', auth, (req, res) => {
  res.json(
    db.getNotifications?.(req.user.id) || []
  );
});

app.post(
  '/api/notifications/read',
  auth,
  (req, res) => {
    db.markNotificationsRead?.(req.user.id);

    res.json({ success: true });
  }
);

/* LIKES */

app.post('/api/like', auth, (req, res) => {
  const room = clean(req.body.room, 180);

  if (!liveStream(room)) {
    return res.status(404).json({
      error: 'Stream ended.'
    });
  }

  const count = db.likeRoom(
    room,
    req.user.id
  );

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

  const count = db.tapLike(
    room,
    req.user.id
  );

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

  const count = db.unlikeRoom(
    room,
    req.user.id
  );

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

/* ERROR HANDLER */

app.use((error, req, res, next) => {
  console.error('Server error:', error);

  if (res.headersSent) {
    return next(error);
  }

  res.status(500).json({
    error: 'An unexpected server error occurred.'
  });
});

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
    console.error(
      'HILLIX LIVE startup failed:',
      error
    );

    process.exit(1);
  });
