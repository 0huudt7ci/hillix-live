
import 'dotenv/config';

import express from 'express';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { AccessToken } from 'livekit-server-sdk';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import db from './db.js';

const app = express();
const PORT = process.env.PORT || 3000;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const SECRET = process.env.JWT_SECRET;
const LIVEKIT_URL = process.env.LIVEKIT_URL;
const LIVEKIT_API_KEY = process.env.LIVEKIT_API_KEY;
const LIVEKIT_API_SECRET = process.env.LIVEKIT_API_SECRET;

if (!SECRET || SECRET.length < 32) {
  console.error('JWT_SECRET must be at least 32 characters.');
  process.exit(1);
}

if (!LIVEKIT_URL || !LIVEKIT_API_KEY || !LIVEKIT_API_SECRET) {
  console.error('Missing LiveKit environment variables.');
  process.exit(1);
}

app.disable('x-powered-by');

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

app.use(express.json({ limit: '1mb' }));

app.use(express.static(path.join(__dirname, 'public')));

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

app.get('/host', (req, res) => {
  res.sendFile(path.join(__dirname, 'host.html'));
});

app.get('/admin', (req, res) => {
  res.sendFile(path.join(__dirname, 'admin.html'));
});

const asyncRoute = fn => (req, res, next) =>
  Promise.resolve(fn(req, res, next)).catch(next);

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
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';

  if (!token) {
    return res.status(401).json({ error: 'Please login first.' });
  }

  try {
    const payload = jwt.verify(token, SECRET);
    const user = db.findUserById(payload.id);

    if (!user) {
      return res.status(401).json({ error: 'Account not found.' });
    }

    req.user = user;
    next();
  } catch {
    return res.status(401).json({
      error: 'Session expired. Please login again.'
    });
  }
}

function ownerOnly(req, res, next) {
  if (req.user?.role !== 'owner') {
    return res.status(403).json({ error: 'Owner access required.' });
  }

  next();
}

function requireHost(req, res, next) {
  if (!['host', 'owner'].includes(req.user.role)) {
    return res.status(403).json({ error: 'Host account required.' });
  }

  if (
    req.user.role !== 'owner' &&
    Number(req.user.approved) !== 1
  ) {
    return res.status(403).json({
      error: 'Your host account is awaiting approval.'
    });
  }

  next();
}

function liveStream(room) {
  return db.findLiveByRoom(clean(room, 180));
}

// VIEWER TRACKING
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

  for (const [userId, lastSeen] of viewers.entries()) {
    if (lastSeen < cutoff) {
      viewers.delete(userId);
    }
  }

  if (viewers.size === 0) {
    liveViewers.delete(room);
    return 0;
  }

  return viewers.size;
}

function clearViewerTracking(room) {
  liveViewers.delete(room);
}

async function issueLiveKitToken({
  identity,
  name,
  room,
  canPublish,
  canSubscribe
}) {
  const token = new AccessToken(
    LIVEKIT_API_KEY,
    LIVEKIT_API_SECRET,
    {
      identity: String(identity),
      name: clean(name, 120),
      ttl: '2h'
    }
  );

  token.addGrant({
    roomJoin: true,
    room: clean(room, 180),
    canPublish,
    canSubscribe
  });

  return await token.toJwt();
}

// OWNER SETUP
async function setupOwner() {
  const email = clean(process.env.OWNER_EMAIL, 120).toLowerCase();
  const password = process.env.OWNER_PASSWORD;

  if (!email || !password) {
    console.error('OWNER_EMAIL and OWNER_PASSWORD must be configured.');
    process.exit(1);
  }

  if (!validEmail(email) || password.length < 12) {
    console.error('Owner email or password is invalid.');
    process.exit(1);
  }

  let owner = db.findUserByEmail(email);

  if (!owner) {
    const hash = await bcrypt.hash(password, 12);

    owner = db.addUser({
      email,
      password: hash,
      role: 'owner',
      approved: 1,
      coins: 0
    });

    console.log('Owner account created.');
  } else if (owner.role !== 'owner') {
    db.updateUser(owner.id, {
      role: 'owner',
      approved: 1
    });
  }
}

// HEALTH
app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    app: 'HILLIX LIVE',
    time: Date.now()
  });
});

// REGISTER
app.post('/api/register', asyncRoute(async (req, res) => {
  const email = clean(req.body.email, 120).toLowerCase();
  const password = String(req.body.password || '');

  if (!validEmail(email)) {
    return res.status(400).json({
      error: 'Enter a valid email address.'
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

  const hash = await bcrypt.hash(password, 12);

  const user = db.addUser({
    email,
    password: hash,
    role: req.body.wantHost ? 'host' : 'viewer',
    approved: 0,
    coins: 1000
  });

  res.status(201).json({
    success: true,
    user: publicUser(user)
  });
}));

// LOGIN
app.post('/api/login', asyncRoute(async (req, res) => {
  const email = clean(req.body.email, 120).toLowerCase();
  const password = String(req.body.password || '');

  const user = db.findUserByEmail(email);

  if (!user || !(await bcrypt.compare(password, user.password))) {
    return res.status(401).json({
      error: 'Incorrect email or password.'
    });
  }

  const token = jwt.sign(
    { id: user.id },
    SECRET,
    { expiresIn: '7d' }
  );

  res.json({
    token,
    ...publicUser(user)
  });
}));

// CURRENT USER
app.get('/api/me', auth, (req, res) => {
  res.json(publicUser(req.user));
});

// AVATAR
app.post('/api/avatar', auth, (req, res) => {
  const avatar = String(req.body.avatar || '');

  if (
    !/^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(avatar)
  ) {
    return res.status(400).json({
      error: 'Use PNG, JPG, WEBP or GIF.'
    });
  }

  if (avatar.length > 900000) {
    return res.status(413).json({
      error: 'Avatar is too large.'
    });
  }

  db.updateUser(req.user.id, { avatar });

  res.json({ success: true });
});

// ADMIN USERS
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
    return res.status(400).json({
      error: 'Owner account cannot be changed.'
    });
  }

  db.updateUser(id, {
    role: 'host',
    approved: 1
  });

  res.json({ success: true });
}

function revokeUser(req, res) {
  const id = req.body.id ?? req.body.userId;
  const user = db.findUserById(id);

  if (!user) {
    return res.status(404).json({ error: 'User not found.' });
  }

  if (user.role === 'owner') {
    return res.status(400).json({
      error: 'Cannot revoke owner permissions.'
    });
  }

  const streams = db.getLiveStreams().filter(
    stream => String(stream.user_id) === String(id)
  );

  for (const stream of streams) {
    db.stopStream(stream.room, req.user.id, true);
    clearViewerTracking(stream.room);
  }

  db.updateUser(id, {
    role: 'viewer',
    approved: 0
  });

  res.json({ success: true });
}

function deleteUser(req, res) {
  const id = req.body.id ?? req.body.userId;
  const user = db.findUserById(id);

  if (!user) {
    return res.status(404).json({ error: 'User not found.' });
  }

  if (user.role === 'owner') {
    return res.status(400).json({
      error: 'Cannot delete owner account.'
    });
  }

  const streams = db.getLiveStreams().filter(
    stream => String(stream.user_id) === String(id)
  );

  for (const stream of streams) {
    db.stopStream(stream.room, req.user.id, true);
    clearViewerTracking(stream.room);
  }

  db.deleteUser(id);

  res.json({ success: true });
}

app.post('/api/admin/approve', auth, ownerOnly, approveUser);
app.post('/api/admin/revoke', auth, ownerOnly, revokeUser);
app.post('/api/admin/delete', auth, ownerOnly, deleteUser);

app.post('/api/admin/users/approve', auth, ownerOnly, approveUser);
app.post('/api/admin/users/revoke', auth, ownerOnly, revokeUser);
app.post('/api/admin/users/delete', auth, ownerOnly, deleteUser);

// ADMIN STREAMS
app.get('/api/admin/streams', auth, ownerOnly, (req, res) => {
  const streams = db.getAllStreams().map(stream => {
    const host = db.findUserById(stream.user_id);

    return {
      ...stream,
      host: host?.email || 'Unknown',
      viewers: getViewerCount(stream.room)
    };
  });

  res.json(streams);
});

function adminStopStream(req, res) {
  const room = clean(req.body.room, 180);

  if (!room) {
    return res.status(400).json({ error: 'Room required.' });
  }

  const stopped = db.stopStream(room, req.user.id, true);

  if (!stopped) {
    return res.status(404).json({
      error: 'Live stream not found.'
    });
  }

  clearViewerTracking(room);

  res.json({ success: true });
}

app.post('/api/admin/stop', auth, ownerOnly, adminStopStream);
app.post('/api/admin/streams/stop', auth, ownerOnly, adminStopStream);

// START STREAM
app.post('/api/stream/start', auth, requireHost, asyncRoute(async (req, res) => {
  const existing = db.getLiveStreams().find(
    stream => String(stream.user_id) === String(req.user.id)
  );

  if (existing) {
    return res.status(409).json({
      error: 'You already have an active live stream.'
    });
  }

  const title = clean(req.body.title || 'Live Stream', 100);
  const room = `hillix-${req.user.id}-${Date.now()}`;

  try {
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
  } catch (error) {
    console.error('Stream start failed:', error);

    res.status(500).json({
      error: 'Could not start stream.'
    });
  }
}));

// STOP OWN STREAM
app.post('/api/stream/stop', auth, (req, res) => {
  const room = clean(req.body.room, 180);

  if (!room) {
    return res.status(400).json({ error: 'Room required.' });
  }

  const stream = liveStream(room);

  if (!stream) {
    clearViewerTracking(room);
    return res.json({ success: true });
  }

  if (
    String(stream.user_id) !== String(req.user.id) &&
    req.user.role !== 'owner'
  ) {
    return res.status(403).json({
      error: 'You cannot stop this stream.'
    });
  }

  db.stopStream(
    room,
    req.user.id,
    req.user.role === 'owner'
  );

  clearViewerTracking(room);

  res.json({ success: true });
});

// LIST LIVE STREAMS
app.get('/api/streams/live', (req, res) => {
  const streams = db.getLiveStreams().map(stream => {
    const host = db.findUserById(stream.user_id);

    return {
      room: stream.room,
      title: stream.title,
      host: host?.email || stream.host_email || 'Unknown',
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

// VIEWER HEARTBEAT
app.post('/api/viewer/heartbeat', auth, (req, res) => {
  const room = clean(req.body.room, 180);

  if (!room) {
    return res.status(400).json({ error: 'Room required.' });
  }

  if (!liveStream(room)) {
    clearViewerTracking(room);

    return res.status(404).json({
      error: 'Stream is no longer live.'
    });
  }

  recordViewer(room, req.user.id);

  res.json({
    success: true,
    viewers: getViewerCount(room)
  });
});

// VIEWER COUNT
app.get('/api/viewers/:room', (req, res) => {
  const room = clean(req.params.room, 180);

  if (!liveStream(room)) {
    clearViewerTracking(room);
    return res.json({ count: 0 });
  }

  res.json({
    count: getViewerCount(room)
  });
});

// JOIN LIVE STREAM
app.post('/api/stream/join', auth, asyncRoute(async (req, res) => {
  const room = clean(req.body.room, 180);
  const stream = liveStream(room);

  if (!stream) {
    return res.status(404).json({
      error: 'This stream is no longer live.'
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
}));

// CO-HOST REQUEST
app.post('/api/cohost/request', auth, (req, res) => {
  const room = clean(req.body.room, 180);
  const stream = liveStream(room);

  if (!stream) {
    return res.status(404).json({
      error: 'Stream is no longer live.'
    });
  }

  if (String(stream.user_id) === String(req.user.id)) {
    return res.status(400).json({
      error: 'You are already the host.'
    });
  }

  const request = db.requestCohost(room, req.user.id);

  res.json({ success: true, request });
});

// CO-HOST STATUS
app.get('/api/cohost/status/:room', auth, (req, res) => {
  const room = clean(req.params.room, 180);
  const stream = liveStream(room);

  if (!stream) {
    return res.json({ status: 'ended' });
  }

  const request = db.getCohostRequest(room, req.user.id);

  res.json({
    status: request?.status || 'none'
  });
});

// HOST: CO-HOST REQUESTS
app.get('/api/cohost/requests/:room', auth, (req, res) => {
  const room = clean(req.params.room, 180);
  const stream = liveStream(room);

  if (!stream) {
    return res.status(404).json({
      error: 'Stream is no longer live.'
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

  const requests = db.getCohostRequests(room).map(request => {
    const user = db.findUserById(request.user_id);

    return {
      ...request,
      email: user?.email || 'Unknown',
      avatar: user?.avatar || ''
    };
  });

  res.json(requests);
});

// APPROVE CO-HOST
app.post('/api/cohost/approve', auth, (req, res) => {
  const room = clean(req.body.room, 180);
  const userId = req.body.userId;
  const stream = liveStream(room);

  if (!stream) {
    return res.status(404).json({
      error: 'Stream is no longer live.'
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

  const request = db.setCohostStatus(room, userId, 'approved');

  if (!request) {
    return res.status(404).json({
      error: 'Co-host request not found.'
    });
  }

  res.json({ success: true });
});

// DECLINE CO-HOST
app.post('/api/cohost/decline', auth, (req, res) => {
  const room = clean(req.body.room, 180);
  const userId = req.body.userId;
  const stream = liveStream(room);

  if (!stream) {
    return res.status(404).json({
      error: 'Stream is no longer live.'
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

  const request = db.setCohostStatus(room, userId, 'declined');

  if (!request) {
    return res.status(404).json({
      error: 'Co-host request not found.'
    });
  }

  res.json({ success: true });
});

// CO-HOST JOIN
app.post('/api/cohost/join', auth, asyncRoute(async (req, res) => {
  const room = clean(req.body.room, 180);
  const stream = liveStream(room);

  if (!stream) {
    return res.status(404).json({
      error: 'Stream is no longer live.'
    });
  }

  const request = db.getCohostRequest(room, req.user.id);

  if (!request || request.status !== 'approved') {
    return res.status(403).json({
      error: 'Host has not approved you.'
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
}));

// CO-HOST LEAVE
app.post('/api/cohost/leave', auth, (req, res) => {
  const room = clean(req.body.room, 180);
  const request = db.getCohostRequest(room, req.user.id);

  if (request && request.status === 'approved') {
    db.setCohostStatus(room, req.user.id, 'ended');
  }

  res.json({ success: true });
});

// CHAT READ
app.get('/api/chat/:room', auth, (req, res) => {
  const room = clean(req.params.room, 180);

  if (!liveStream(room)) {
    return res.json([]);
  }

  res.json(db.getChat(room));
});

// CHAT SEND
app.post('/api/chat/:room', auth, (req, res) => {
  const room = clean(req.params.room, 180);
  const text = clean(req.body.text, 500);

  if (!liveStream(room)) {
    return res.status(404).json({
      error: 'Stream is no longer live.'
    });
  }

  if (!text) {
    return res.status(400).json({
      error: 'Message cannot be empty.'
    });
  }

  const message = db.addChat(room, req.user.email, text);

  res.json({ success: true, message });
});

// GIFTS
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
      error: 'Stream is no longer live.'
    });
  }

  const gift = giftTypes.find(g => g.id === giftId);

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
      error: error.message || 'Gift could not be sent.'
    });
  }
});

app.get('/api/gift/list/:room', auth, (req, res) => {
  const room = clean(req.params.room, 180);

  if (!liveStream(room)) {
    return res.json([]);
  }

  res.json(db.getGifts(room));
});

app.get('/api/gift/feed/:room', (req, res) => {
  const room = clean(req.params.room, 180);

  res.json(db.getGifts(room).slice(-50));
});

// FOLLOW
app.post('/api/follow', auth, (req, res) => {
  const targetId = req.body.userId;

  if (String(targetId) === String(req.user.id)) {
    return res.status(400).json({
      error: 'You cannot follow yourself.'
    });
  }

  const target = db.findUserById(targetId);

  if (!target) {
    return res.status(404).json({
      error: 'User not found.'
    });
  }

  const wasFollowing = db.isFollowing(req.user.id, targetId);

  db.follow(req.user.id, targetId);

  if (!wasFollowing) {
    const followerName =
      String(req.user.email || '').split('@')[0] || 'Someone';

    db.addNotification?.({
      user_id: target.id,
      type: 'follow',
      text: `You have a new follower: ${followerName}`,
      from_user_id: req.user.id
    });
  }

  res.json({
    success: true,
    following: true,
    followers: db.getFollowers(targetId).length
  });
});

app.post('/api/unfollow', auth, (req, res) => {
  const targetId = req.body.userId;
  const target = db.findUserById(targetId);

  if (!target) {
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
  const list = db.getFollowers(req.params.userId).map(f => {
    const user = db.findUserById(f.follower_id);

    return {
      id: user?.id,
      email: user?.email,
      avatar: user?.avatar || ''
    };
  });

  res.json(list);
});

// NOTIFICATIONS
app.get('/api/notifications', auth, (req, res) => {
  res.json(db.getNotifications?.(req.user.id) || []);
});

app.post('/api/notifications/read', auth, (req, res) => {
  db.markNotificationsRead?.(req.user.id);
  res.json({ success: true });
});

// LIKES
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

// TAP LIKE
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
    count: db.getLikeCount(clean(req.params.room, 180))
  });
});

// ERROR HANDLER
app.use((error, req, res, next) => {
  console.error('Server error:', error);

  if (res.headersSent) {
    return next(error);
  }

  res.status(500).json({
    error: 'An unexpected server error occurred.'
  });
});

// START SERVER
setupOwner()
  .then(() => {
    app.listen(PORT, () => {
      console.log(`HILLIX LIVE server listening on port ${PORT}`);
    });
  })
  .catch(error => {
    console.error('Failed to start HILLIX LIVE server.', error);
    process.exit(1);
  });
