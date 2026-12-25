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
  try { req.user = jwt.verify(t, SECRET); next(); }
  catch { res.status(401).json({ error: 'bad token' }); }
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
    return { ...s, email: host ? host.email : 'unknown' };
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
    return { id: s.id, title: s.title, room: s.room, host: host ? host.email : 'unknown', avatar: host ? (host.avatar || '') : '' };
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
app.post('/api/viewer/heartbeat', auth, (req, res) => {
  const room = req.body.room;
  if (!room) return res.json({ ok: false });
  if (!viewers[room]) viewers[room] = {};
  viewers[room][req.user.id] = Date.now();
  res.json({ ok: true });
});
app.get('/api/viewers/:room', (req, res) => {
  const room = req.params.room;
  const list = viewers[room] || {};
  const now = Date.now();
  const active = Object.values(list).filter(t => now - t < 15000).length;
  res.json({ count: active });
});

app.listen(process.env.PORT || 3000, () => console.log('HILLIX LIVE running on http://localhost:3000'));
