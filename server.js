import 'dotenv/config';
import express from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { AccessToken } from 'livekit-server-sdk';
import db from './db.js';

const app = express();
app.use(express.json());
app.use(express.static('.'));

const SECRET = process.env.JWT_SECRET;

if (!db.findUserByEmail(process.env.OWNER_EMAIL)) {
  db.addUser({
    email: process.env.OWNER_EMAIL,
    password: bcrypt.hashSync(process.env.OWNER_PASSWORD, 10),
    role: 'owner',
    approved: 1,
    coins: 100000
  });
  console.log('Owner account created:', process.env.OWNER_EMAIL);
}

const auth = (req, res, next) => {
  const t = req.headers.authorization?.split(' ')[1];
  if (!t) return res.status(401).json({ error: 'no token' });
  let claims;
  try { claims = jwt.verify(t, SECRET); }
  catch { return res.status(401).json({ error: 'bad token' }); }
  const user = db.findUserById(claims.id);
  if (!user) return res.status(401).json({ error: 'account no longer exists' });
  req.user = { id: user.id, email: user.email, role: user.role };
  next();
};
const ownerOnly = (req, res, next) =>
  req.user.role === 'owner' ? next() : res.status(403).json({ error: 'owner only' });

app.post('/api/register', (req, res) => {
  const { email, password, wantHost } = req.body;
  if (!email || !password) return res.status(400).json({ error: 'missing' });
  if (db.findUserByEmail(email)) return res.status(400).json({ error: 'email exists' });
  const u = db.addUser({
    email,
    password: bcrypt.hashSync(password, 10),
    role: wantHost ? 'host' : 'viewer',
    approved: 0,
    coins: 1000
  });
  res.json({ id: u.id, status: wantHost ? 'pending approval' : 'ok' });
});

app.post('/api/login', (req, res) => {
  const { email, password } = req.body;
  const u = db.findUserByEmail(email);
  if (!u || !bcrypt.compareSync(password, u.password)) return res.status(401).json({ error: 'invalid' });
  const token = jwt.sign({ id: u.id, email: u.email, role: u.role }, SECRET, { expiresIn: '7d' });
  res.json({ token, role: u.role, approved: !!u.approved, avatar: u.avatar || '', coins: u.coins || 0 });
});

app.post('/api/avatar', auth, (req, res) => {
  const avatar = (req.body.avatar || '').slice(0, 5000);
  db.updateUser(req.user.id, { avatar });
  res.json({ ok: true });
});

app.get('/api/me', auth, (req, res) => {
  const u = db.findUserById(req.user.id);
  res.json({ email: u.email, role: u.role, avatar: u.avatar || '', coins: u.coins || 0 });
});

app.get('/api/admin/users', auth, ownerOnly, (req, res) => {
  res.json(db.getUsers().map(u => ({
    id: u.id, email: u.email, role: u.role, approved: u.approved, avatar: u.avatar || '', coins: u.coins || 0
  })));
});
app.post('/api/admin/approve/:id', auth, ownerOnly, (req, res) => {
  db.updateUser(Number(req.params.id), { approved: 1 });
  res.json({ ok: true });
});
app.post('/api/admin/revoke/:id', auth, ownerOnly, (req, res) => {
  db.updateUser(Number(req.params.id), { approved: 0 });
  res.json({ ok: true });
});
app.delete('/api/admin/user/:id', auth, ownerOnly, (req, res) => {
  db.deleteUser(Number(req.params.id));
  res.json({ ok: true });
});
app.get('/api/admin/streams', auth, ownerOnly, (req, res) => {
  const streams = db.getAllStreams().map(s => {
    const host = db.findUserById(s.user_id);
    return { ...s, email: host ? host.email : 'unknown', viewers: s.is_live ? getViewerCount(s.room) : 0 };
  });
  res.json(streams);
});
app.post('/api/admin/force-stop/:room', auth, ownerOnly, (req, res) => {
  db.stopStream(req.params.room, null, true);
  res.json({ ok: true });
});

app.post('/api/stream/start', auth, async (req, res) => {
  const u = db.findUserById(req.user.id);
  if (u.role !== 'host' && u.role !== 'owner') return res.status(403).json({ error: 'not a host' });
  if (!u.approved) return res.status(403).json({ error: 'awaiting owner approval' });

  const room = `hillix-${u.id}-${Date.now()}`;
  db.addStream({ user_id: u.id, title: req.body.title || 'Untitled', room });

  const at = new AccessToken(process.env.LIVEKIT_API_KEY, process.env.LIVEKIT_API_SECRET, {
    identity: u.email, name: u.email,
  });
  at.addGrant({ roomJoin: true, room, canPublish: true, canSubscribe: true });
  res.json({ room, token: await at.toJwt(), url: process.env.LIVEKIT_URL });
});

app.post('/api/stream/stop', auth, (req, res) => {
  db.stopStream(req.body.room, req.user.id);
  res.json({ ok: true });
});

app.get('/api/streams/live', (req, res) => {
  const live = db.getLiveStreams().map(s => {
    const host = db.findUserById(s.user_id);
    return {
      id: s.id,
      title: s.title,
      room: s.room,
      host: host ? host.email : 'unknown',
      avatar: host ? (host.avatar || '') : '',
      viewers: getViewerCount(s.room)
    };
  });
  res.json(live);
});

app.post('/api/stream/join', auth, async (req, res) => {
  const s = db.findLiveByRoom(req.body.room);
  if (!s) return res.status(404).json({ error: 'not live' });
  const at = new AccessToken(process.env.LIVEKIT_API_KEY, process.env.LIVEKIT_API_SECRET, {
    identity: req.user.email + '-' + Math.random().toString(36).slice(2),
  });
  at.addGrant({ roomJoin: true, room: s.room, canPublish: false, canSubscribe: true });
  res.json({ token: await at.toJwt(), url: process.env.LIVEKIT_URL });
});

app.post('/api/stream/cohost/request', auth, (req, res) => {
  const { room } = req.body;
  const stream = db.findLiveByRoom(room);
  if (!stream) return res.status(404).json({ error: 'stream not live' });
  if (stream.user_id === req.user.id) return res.status(400).json({ error: 'you are already hosting this stream' });
  const request = db.requestCohost(room, req.user.id);
  res.json({ status: request.status });
});

app.get('/api/stream/cohost/status/:room', auth, (req, res) => {
  const request = db.getCohostRequest(req.params.room, req.user.id);
  if (!db.findLiveByRoom(req.params.room)) return res.json({ status: 'ended' });
  res.json({ status: request?.status || 'none' });
});

app.get('/api/stream/cohost/requests/:room', auth, (req, res) => {
  const stream = db.findLiveByRoom(req.params.room);
  if (!stream) return res.status(404).json({ error: 'stream not live' });
  if (stream.user_id !== req.user.id && req.user.role !== 'owner') {
    return res.status(403).json({ error: 'stream host only' });
  }
  const requests = db.getCohostRequests(stream.room).map(request => {
    const user = db.findUserById(request.user_id);
    return {
      userId: request.user_id,
      email: user ? user.email : 'Unknown viewer',
      avatar: user ? (user.avatar || '') : '',
      requestedAt: request.requested_at
    };
  });
  res.json(requests);
});

app.post('/api/stream/cohost/approve', auth, (req, res) => {
  const { room, userId } = req.body;
  const stream = db.findLiveByRoom(room);
  if (!stream) return res.status(404).json({ error: 'stream not live' });
  if (stream.user_id !== req.user.id && req.user.role !== 'owner') {
    return res.status(403).json({ error: 'stream host only' });
  }
  const id = Number(userId);
  const request = db.getCohostRequest(stream.room, id);
  if (!Number.isSafeInteger(id) || !request || request.status !== 'pending') {
    return res.status(404).json({ error: 'co-host request not found' });
  }
  db.setCohostStatus(stream.room, id, 'approved');
  res.json({ ok: true });
});

app.post('/api/stream/cohost/decline', auth, (req, res) => {
  const { room, userId } = req.body;
  const stream = db.findLiveByRoom(room);
  if (!stream) return res.status(404).json({ error: 'stream not live' });
  if (stream.user_id !== req.user.id && req.user.role !== 'owner') {
    return res.status(403).json({ error: 'stream host only' });
  }
  const id = Number(userId);
  const request = db.getCohostRequest(stream.room, id);
  if (!Number.isSafeInteger(id) || !request || request.status !== 'pending') {
    return res.status(404).json({ error: 'co-host request not found' });
  }
  db.setCohostStatus(stream.room, id, 'declined');
  res.json({ ok: true });
});

app.post('/api/stream/cohost/join', auth, async (req, res) => {
  const { room } = req.body;
  const stream = db.findLiveByRoom(room);
  if (!stream) return res.status(404).json({ error: 'stream not live' });
  const request = db.getCohostRequest(stream.room, req.user.id);
  if (!request || request.status !== 'approved') {
    return res.status(403).json({ error: 'your co-host request has not been approved' });
  }
  const identity = `hillix-cohost-${req.user.id}`;
  const at = new AccessToken(process.env.LIVEKIT_API_KEY, process.env.LIVEKIT_API_SECRET, {
    identity,
    name: req.user.email
  });
  at.addGrant({ roomJoin: true, room: stream.room, canPublish: true, canSubscribe: false });
  res.json({ token: await at.toJwt(), url: process.env.LIVEKIT_URL, identity });
});

app.post('/api/stream/cohost/leave', auth, (req, res) => {
  const request = db.getCohostRequest(req.body.room, req.user.id);
  if (!request || !['pending', 'approved'].includes(request.status)) {
    return res.status(404).json({ error: 'you have no active co-host request' });
  }
  db.setCohostStatus(req.body.room, req.user.id, 'left');
  res.json({ ok: true });
});

app.get('/api/chat/:room', auth, (req, res) => {
  const data = db.getChat(req.params.room);
  const users = db.getUsers();
  const map = {};
  users.forEach(u => { map[u.email] = u.avatar || ''; });
  res.json(data.map(m => ({ ...m, avatar: map[m.email] || '' })));
});
app.post('/api/chat/:room', auth, (req, res) => {
  const text = (req.body.text || '').trim();
  if (!text) return res.status(400).json({ error: 'empty' });
  res.json(db.addChat(req.params.room, req.user.email, text));
});

// --- GIFTS ---
const GIFT_TYPES = [
  { id: 'rose',   name: 'Rose',   icon: '🌹', price: 10 },
  { id: 'heart',  name: 'Heart',  icon: '❤️', price: 20 },
  { id: 'clap',   name: 'Clap',   icon: '👏', price: 30 },
  { id: 'coffee', name: 'Coffee', icon: '☕', price: 50 },
  { id: 'fire',   name: 'Fire',   icon: '🔥', price: 50 },
  { id: 'star',   name: 'Star',   icon: '⭐', price: 75 },
  { id: 'rocket', name: 'Rocket', icon: '🚀', price: 100 },
  { id: 'party',  name: 'Party',  icon: '🎉', price: 150 },
  { id: 'diamond',name: 'Diamond',icon: '💎', price: 250 },
  { id: 'crown',  name: 'Crown',  icon: '👑', price: 500 }
];

app.get('/api/gift/types', (req, res) => res.json(GIFT_TYPES));

app.post('/api/gift/send', auth, (req, res) => {
  const { room, giftId } = req.body;
  const gift = GIFT_TYPES.find(g => g.id === giftId);
  if (!gift) return res.status(400).json({ error: 'unknown gift' });
  const s = db.findLiveByRoom(room);
  if (!s) return res.status(404).json({ error: 'stream not live' });

  const sender = db.findUserById(req.user.id);
  const host = db.findUserById(s.user_id);
  if (!sender) return res.status(400).json({ error: 'no user' });
  if ((sender.coins || 0) < gift.price) return res.status(400).json({ error: 'not enough coins' });

  db.updateUser(sender.id, { coins: (sender.coins || 0) - gift.price });
  if (host && host.id !== sender.id) {
    db.updateUser(host.id, { coins: (host.coins || 0) + gift.price });
  }

  db.addGift({
    room,
    fromEmail: sender.email,
    toEmail: host ? host.email : 'unknown',
    gift: gift.id,
    icon: gift.icon,
    name: gift.name,
    price: gift.price
  });

  res.json({ ok: true, coinsLeft: (sender.coins || 0) - gift.price });
});

app.get('/api/gift/list/:room', auth, (req, res) => {
  res.json(db.getGifts(req.params.room));
});

app.get('/api/admin/gifts', auth, ownerOnly, (req, res) => {
  res.json(db.getAllGifts());
});

const viewers = {};
const VIEWER_HEARTBEAT_TTL_MS = 15000;

function getViewerCount(room) {
  const list = viewers[room];
  if (!list) return 0;
  const now = Date.now();
  for (const [userId, lastSeen] of Object.entries(list)) {
    if (now - lastSeen >= VIEWER_HEARTBEAT_TTL_MS) delete list[userId];
  }
  const count = Object.keys(list).length;
  if (count === 0) delete viewers[room];
  return count;
}

app.post('/api/viewer/heartbeat', auth, (req, res) => {
  const room = req.body.room;
  if (typeof room !== 'string' || !db.findLiveByRoom(room)) {
    return res.status(404).json({ error: 'stream not live' });
  }
  if (!viewers[room]) viewers[room] = {};
  viewers[room][req.user.id] = Date.now();
  res.json({ ok: true });
});
app.get('/api/viewers/:room', (req, res) => {
  const room = req.params.room;
  if (!db.findLiveByRoom(room)) return res.status(404).json({ error: 'stream not live' });
  res.json({ count: getViewerCount(room) });
});

app.listen(process.env.PORT || 3000, () => console.log('HILLIX LIVE running on http://localhost:3000'));
