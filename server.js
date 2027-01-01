import 'dotenv/config';
import express from 'express';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import nodemailer from 'nodemailer';
import { AccessToken, RoomServiceClient, WebhookReceiver } from 'livekit-server-sdk';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import db from './db.js';

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SECRET = process.env.JWT_SECRET;
const LIVEKIT_URL = process.env.LIVEKIT_URL;
const LIVEKIT_API_KEY = process.env.LIVEKIT_API_KEY;
const LIVEKIT_API_SECRET = process.env.LIVEKIT_API_SECRET;
const OWNER_EMAIL = String(process.env.OWNER_EMAIL || '').trim().toLowerCase();
const OWNER_PASSWORD = process.env.OWNER_PASSWORD;
const SMTP_HOST = process.env.SMTP_HOST || '';
const SMTP_PORT = Number(process.env.SMTP_PORT || 465);
const SMTP_USER = process.env.SMTP_USER || '';
const SMTP_PASS = process.env.SMTP_PASS || '';
const APP_URL = process.env.APP_URL || 'https://hillix-live-37vd.onrender.com';

if (!SECRET || SECRET.length < 32) throw Error('JWT_SECRET must contain at least 32 characters.');
if (!LIVEKIT_URL || !LIVEKIT_API_KEY || !LIVEKIT_API_SECRET) throw Error('Missing LiveKit environment variables.');
if (!OWNER_EMAIL || !OWNER_PASSWORD || OWNER_PASSWORD.length < 12) throw Error('Configure OWNER_EMAIL and OWNER_PASSWORD.');

let mailer = null;
if (SMTP_HOST && SMTP_USER && SMTP_PASS) {
  mailer = nodemailer.createTransport({ host: SMTP_HOST, port: SMTP_PORT, secure: SMTP_PORT === 465, auth: { user: SMTP_USER, pass: SMTP_PASS } });
}

const roomService = new RoomServiceClient(
  LIVEKIT_URL.replace(/^wss:/i, 'https:').replace(/^ws:/i, 'http:'),
  LIVEKIT_API_KEY, LIVEKIT_API_SECRET
);
const webhookReceiver = new WebhookReceiver(LIVEKIT_API_KEY, LIVEKIT_API_SECRET);
const asyncRoute = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const clean = (value, max = 200) => String(value ?? '').trim().slice(0, max);
const validEmail = email => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);

const publicUser = u => u ? {
  id: u.id, email: u.email,
  firstName: u.firstName || u.email.split('@')[0],
  lastName: u.lastName || '', age: Number(u.age || 0),
  gender: u.gender || '', description: u.description || '',
  role: u.role, approved: u.approved, avatar: u.avatar || '', coins: Number(u.coins || 0),
  emailVerified: Boolean(u.emailVerified), level: Number(u.level || 1)
} : null;

const liveStream = room => db.findLiveByRoom(clean(room, 180));
const liveViewers = new Map();

function getViewerList(room) {
  const viewers = liveViewers.get(room);
  if (!viewers) return [];
  const list = [];
  for (const [uid, t] of viewers) {
    if (t < Date.now() - 45000) { viewers.delete(uid); continue; }
    const u = db.findUserById(uid);
    if (u) list.push({ id: u.id, firstName: u.firstName || u.email.split('@')[0], avatar: u.avatar || '', level: Number(u.level || 1) });
  }
  if (!viewers.size) liveViewers.delete(room);
  return list;
}
function getViewerCount(room) { return getViewerList(room).length; }

async function endStream(room, userId, force = false) {
  if (!liveStream(room)) { liveViewers.delete(room); return false; }
  if (!db.stopStream(room, userId, force)) return false;
  liveViewers.delete(room);
  try { await roomService.deleteRoom(room); } catch (e) { console.error('LiveKit cleanup:', e.message); }
  return true;
}

async function issueLiveKitToken({ identity, name, room, canPublish, canSubscribe }) {
  const t = new AccessToken(LIVEKIT_API_KEY, LIVEKIT_API_SECRET, { identity: String(identity), name: clean(name, 120), ttl: '2h' });
  t.addGrant({ roomJoin: true, room: clean(room, 180), canPublish, canSubscribe });
  return t.toJwt();
}

function auth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!token) return res.status(401).json({ error: 'Please login first.' });
  try {
    const payload = jwt.verify(token, SECRET, { algorithms: ['HS256'] });
    const user = db.findUserById(payload.id);
    if (!user) return res.status(401).json({ error: 'Account not found.' });
    req.user = user; next();
  } catch { res.status(401).json({ error: 'Session expired. Please login again.' }); }
}

function ownerOnly(req, res, next) {
  if (req.user?.role !== 'owner') return res.status(403).json({ error: 'Owner access required.' });
  next();
}

function requireHost(req, res, next) {
  if (!['host', 'owner'].includes(req.user.role)) return res.status(403).json({ error: 'Host account required.' });
  if (req.user.role !== 'owner' && Number(req.user.approved) !== 1) return res.status(403).json({ error: 'Host account awaiting approval.' });
  next();
}

function videoPublic(v) {
  const u = db.findUserById(v.user_id);
  return {
    id: v.id, title: v.title, description: v.description || '', category: v.category || 'general',
    user_id: v.user_id, creator: u?.firstName || u?.email || 'Creator', avatar: u?.avatar || '',
    created_at: v.created_at, published: v.published, mediaType: v.mediaType || 'video',
    mimeType: v.mimeType || 'video/mp4',
    likes: Number(v.likes || 0), favorites: Number(v.favorites || 0),
    comments: Number(v.comments || 0), shares: Number(v.shares || 0), saves: Number(v.saves || 0),
    url: v.cloudinaryUrl || `/api/videos/${encodeURIComponent(v.id)}/media`
  };
}

async function sendMail(to, subject, html) {
  if (!mailer) { console.log(`[MAIL DISABLED] To: ${to} | Subject: ${subject}\n${html}`); return { sent: false }; }
  await mailer.sendMail({ from: `"HILLIX LIVE" <${SMTP_USER}>`, to, subject, html });
  return { sent: true };
}

app.disable('x-powered-by');
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

app.post('/api/livekit/webhook', express.raw({ type: 'application/webhook+json', limit: '1mb' }), async (req, res) => {
  try {
    const event = await webhookReceiver.receive(req.body.toString('utf8'), req.headers.authorization);
    if (event.event === 'participant_left') {
      const s = db.findLiveByRoom(event.room?.name || '');
      if (s && String(s.user_id) === String(event.participant?.identity)) await endStream(s.room, s.user_id, true);
    }
    res.json({ success: true });
  } catch (e) { console.error('Webhook:', e); res.status(400).json({ error: 'Invalid webhook.' }); }
});

app.use(express.json({ limit: '140mb' }));
app.use(express.static(path.join(__dirname, 'public')));
for (const [route, file] of [['/', 'index.html'], ['/host', 'host.html'], ['/admin', 'admin.html'], ['/reset', 'reset.html']]) {
  app.get(route, (req, res) => res.sendFile(path.join(__dirname, 'public', file)));
}
app.get('/api/health', (req, res) => res.json({ ok: true, app: 'HILLIX LIVE', time: Date.now() }));

/* AUTH */
app.post('/api/auth/send-code', asyncRoute(async (req, res) => {
  const email = clean(req.body?.email, 120).toLowerCase();
  if (!validEmail(email)) return res.status(400).json({ error: 'Enter a valid email.' });
  const code = String(Math.floor(100000 + Math.random() * 900000));
  db.setVerifyCode(email, code);
  const mail = await sendMail(email, 'HILLIX LIVE Verification Code', `<h2>HILLIX LIVE</h2><p>Your code:</p><h1 style="font-size:32px;letter-spacing:6px">${code}</h1>`);
  res.json({ success: true, mailSent: mail.sent });
}));

app.post('/api/register', asyncRoute(async (req, res) => {
  const firstName = clean(req.body?.firstName, 40), lastName = clean(req.body?.lastName, 40);
  const age = Number(req.body?.age || 0), gender = clean(req.body?.gender, 20);
  const description = clean(req.body?.description, 300), avatar = String(req.body?.avatar || '');
  const email = clean(req.body?.email, 120).toLowerCase(), password = String(req.body?.password || ''), code = clean(req.body?.code, 10);
  if (!firstName || !lastName || !Number.isFinite(age) || age < 13 || age > 120 || !gender || !description) return res.status(400).json({ error: 'Fill all required registration fields.' });
  if (!validEmail(email)) return res.status(400).json({ error: 'Enter a valid email.' });
  if (password.length < 8 || password.length > 100) return res.status(400).json({ error: 'Password must be 8-100 characters.' });
  if (db.findUserByEmail(email)) return res.status(409).json({ error: 'Email already registered.' });
  if (!code) return res.status(400).json({ error: 'Enter the verification code sent to your email.' });
  const check = db.checkVerifyCode(email, code);
  if (!check.ok) return res.status(400).json({ error: check.reason });
  const wantHost = req.body?.wantHost === true;
  const user = db.addUser({ firstName, lastName, age, gender, description, avatar, email, password: await bcrypt.hash(password, 12), role: wantHost ? 'host' : 'viewer', approved: wantHost ? 1 : 0, coins: 1000, emailVerified: true });
  db.clearVerifyCode(email);
  res.status(201).json({ success: true, user: publicUser(user) });
}));

app.post('/api/login', asyncRoute(async (req, res) => {
  const email = clean(req.body?.email, 120).toLowerCase(), user = db.findUserByEmail(email);
  if (!user || !(await bcrypt.compare(String(req.body?.password || ''), user.password))) return res.status(401).json({ error: 'Incorrect email or password.' });
  const token = jwt.sign({ id: user.id }, SECRET, { algorithm: 'HS256', expiresIn: '7d' });
  res.json({ token, ...publicUser(user) });
}));

app.post('/api/auth/forgot-password', asyncRoute(async (req, res) => {
  const email = clean(req.body?.email, 120).toLowerCase();
  const user = db.findUserByEmail(email);
  if (!validEmail(email) || !user) return res.status(404).json({ error: 'No account found with that email.' });
  const code = String(Math.floor(100000 + Math.random() * 900000));
  db.setVerifyCode(email, code);
  const token = crypto.randomBytes(24).toString('hex');
  db.setResetToken(email, token);
  const link = `${APP_URL}/reset?email=${encodeURIComponent(email)}&token=${token}`;
  const mail = await sendMail(email, 'HILLIX LIVE Password Reset', `<h2>Reset Password</h2><p>Code: <b>${code}</b></p><p><a href="${link}">Reset Link</a></p>`);
  res.json({ success: true, mailSent: mail.sent });
}));

app.post('/api/auth/reset-password', asyncRoute(async (req, res) => {
  const email = clean(req.body?.email, 120).toLowerCase(), code = clean(req.body?.code, 10), token = clean(req.body?.token, 120), newPassword = String(req.body?.newPassword || '');
  if (newPassword.length < 8) return res.status(400).json({ error: 'Password must be 8+ characters.' });
  const user = db.findUserByEmail(email);
  if (!user) return res.status(404).json({ error: 'Account not found.' });
  let ok = false;
  if (token) { const t = db.checkResetToken(token); if (t.ok && t.email === email) ok = true; }
  else if (code) { const c = db.checkVerifyCode(email, code); if (c.ok) ok = true; }
  if (!ok) return res.status(400).json({ error: 'Invalid or expired reset code/link.' });
  db.updateUser(user.id, { password: await bcrypt.hash(newPassword, 12) });
  db.clearVerifyCode(email); db.clearResetToken(email);
  res.json({ success: true });
}));

app.get('/api/me', auth, (req, res) => res.json(publicUser(req.user)));
app.post('/api/avatar', auth, (req, res) => { const avatar = String(req.body?.avatar || ''); if (!/^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(avatar)) return res.status(400).json({ error: 'Invalid image format.' }); db.updateUser(req.user.id, { avatar }); res.json({ success: true }); });

/* ADMIN */
app.get('/api/admin/users', auth, ownerOnly, (req, res) => res.json(db.getUsers().map(publicUser)));
function approveUser(req, res) { const id = req.body?.id ?? req.body?.userId, u = db.findUserById(id); if (!u) return res.status(404).json({ error: 'User not found.' }); db.updateUser(id, { role: 'host', approved: 1 }); res.json({ success: true }); }
async function revokeUser(req, res) { const id = req.body?.id ?? req.body?.userId, u = db.findUserById(id); if (!u) return res.status(404).json({ error: 'User not found.' }); for (const s of db.getLiveStreams().filter(s => String(s.user_id) === String(id))) await endStream(s.room, id, true); db.updateUser(id, { role: 'viewer', approved: 0 }); res.json({ success: true }); }
async function deleteUser(req, res) { const id = req.body?.id ?? req.body?.userId, u = db.findUserById(id); if (!u) return res.status(404).json({ error: 'User not found.' }); db.deleteUser(id); res.json({ success: true }); }
for (const prefix of ['/api/admin', '/api/admin/users']) { app.post(`${prefix}/approve`, auth, ownerOnly, asyncRoute(approveUser)); app.post(`${prefix}/revoke`, auth, ownerOnly, asyncRoute(revokeUser)); app.post(`${prefix}/delete`, auth, ownerOnly, asyncRoute(deleteUser)); }
app.get('/api/admin/streams', auth, ownerOnly, (req, res) => res.json(db.getAllStreams().map(s => ({ ...s, host: db.findUserById(s.user_id)?.email || 'Unknown', viewers: getViewerCount(s.room) }))));
async function adminStopStream(req, res) { const room = clean(req.body?.room, 180); if (!(await endStream(room, req.user.id, true))) return res.status(404).json({ error: 'Stream not found.' }); res.json({ success: true }); }
app.post('/api/admin/stop', auth, ownerOnly, asyncRoute(adminStopStream));
app.post('/api/admin/streams/stop', auth, ownerOnly, asyncRoute(adminStopStream));

/* STREAMS */
app.post('/api/stream/start', auth, requireHost, asyncRoute(async (req, res) => {
  if (db.getLiveStreams().some(s => String(s.user_id) === String(req.user.id))) return res.status(409).json({ error: 'You already have an active stream.' });
  const title = clean(req.body?.title || 'HILLIX LIVE Stream', 100), room = `hillix-${req.user.id}-${crypto.randomUUID()}`;
  const token = await issueLiveKitToken({ identity: req.user.id, name: req.user.firstName || req.user.email, room, canPublish: true, canSubscribe: true });
  db.addStream({ room, title, user_id: req.user.id, host_email: req.user.email, started_at: Date.now() });
  res.json({ success: true, room, url: LIVEKIT_URL, token });
}));
app.post('/api/stream/stop', auth, asyncRoute(async (req, res) => { const room = clean(req.body?.room, 180); const s = liveStream(room); if (!s) return res.json({ success: true }); if (String(s.user_id) !== String(req.user.id) && req.user.role !== 'owner') return res.status(403).json({ error: 'Cannot stop this stream.' }); await endStream(room, req.user.id, req.user.role === 'owner'); res.json({ success: true }); }));
app.get('/api/streams/live', (req, res) => res.json(db.getLiveStreams().map(s => { const h = db.findUserById(s.user_id); return { room: s.room, title: s.title, host: h?.firstName || h?.email || s.host_email, hostId: s.user_id, avatar: h?.avatar || '', followers: db.getFollowers(s.user_id).length, likes: db.getLikeCount(s.room), coins: Number(h?.coins || 0), viewers: getViewerCount(s.room), viewerList: getViewerList(s.room) }; })));
app.post('/api/stream/join', auth, asyncRoute(async (req, res) => { const room = clean(req.body?.room, 180); if (!liveStream(room)) return res.status(404).json({ error: 'Stream is no longer live.' }); const token = await issueLiveKitToken({ identity: req.user.id, name: req.user.firstName || req.user.email, room, canPublish: false, canSubscribe: true }); res.json({ success: true, url: LIVEKIT_URL, token }); }));
app.post('/api/viewer/heartbeat', auth, (req, res) => { const room = clean(req.body?.room, 180); if (!liveStream(room)) { liveViewers.delete(room); return res.status(404).json({ error: 'Stream ended.' }); } if (!liveViewers.has(room)) liveViewers.set(room, new Map()); liveViewers.get(room).set(String(req.user.id), Date.now()); res.json({ success: true, viewers: getViewerCount(room), viewerList: getViewerList(room) }); });
app.get('/api/viewers/:room', (req, res) => { const room = clean(req.params.room, 180); res.json({ count: liveStream(room) ? getViewerCount(room) : 0, viewerList: liveStream(room) ? getViewerList(room) : [] }); });

/* COHOST */
app.post('/api/cohost/request', auth, (req, res) => { const room = clean(req.body?.room, 180), s = liveStream(room); if (!s) return res.status(404).json({ error: 'Stream ended.' }); res.json({ success: true, request: db.requestCohost(room, req.user.id) }); });
app.get('/api/cohost/status/:room', auth, (req, res) => { const room = clean(req.params.room, 180); if (!liveStream(room)) return res.json({ status: 'ended' }); res.json({ status: db.getCohostRequest(room, req.user.id)?.status || 'none' }); });
app.get('/api/cohost/requests/:room', auth, (req, res) => { const room = clean(req.params.room, 180), s = liveStream(room); if (!s) return res.status(404).json({ error: 'Stream ended.' }); res.json(db.getCohostRequests(room).map(r => ({ ...r, email: db.findUserById(r.user_id)?.email || 'Unknown', avatar: db.findUserById(r.user_id)?.avatar || '' }))); });
function changeCohostStatus(status) { return (req, res) => { const room = clean(req.body?.room, 180), s = liveStream(room); if (!s) return res.status(404).json({ error: 'Stream ended.' }); if (!db.setCohostStatus(room, req.body?.userId, status)) return res.status(404).json({ error: 'Request not found.' }); res.json({ success: true }); }; }
app.post('/api/cohost/approve', auth, changeCohostStatus('approved'));
app.post('/api/cohost/decline', auth, changeCohostStatus('declined'));
app.post('/api/cohost/join', auth, asyncRoute(async (req, res) => { const room = clean(req.body?.room, 180); if (!liveStream(room)) return res.status(404).json({ error: 'Stream ended.' }); if (db.getCohostRequest(room, req.user.id)?.status !== 'approved') return res.status(403).json({ error: 'Co-host request not approved.' }); const token = await issueLiveKitToken({ identity: req.user.id, name: req.user.firstName || req.user.email, room, canPublish: true, canSubscribe: true }); res.json({ success: true, url: LIVEKIT_URL, token }); }));

/* CHAT + GIFTS */
app.get('/api/chat/:room', auth, (req, res) => {
  const room = clean(req.params.room, 180);
  if (!liveStream(room)) return res.json([]);
  const chats = db.getChat(room).map(m => {
    const u = db.getUsers().find(x => x.email === m.email);
    return { ...m, firstName: u?.firstName || m.email?.split('@')[0] || 'Viewer', avatar: u?.avatar || '', level: Number(u?.level || 1) };
  });
  res.json(chats);
});
app.post('/api/chat/:room', auth, (req, res) => { const room = clean(req.params.room, 180), text = clean(req.body?.text, 500); if (!liveStream(room)) return res.status(404).json({ error: 'Stream ended.' }); res.json({ success: true, message: db.addChat(room, req.user.email, text) }); });

const giftTypes = [{ id:'rose',name:'Rose',icon:'🌹',price:10 },{ id:'heart',name:'Heart',icon:'❤️',price:20 },{ id:'star',name:'Star',icon:'⭐',price:50 },{ id:'diamond',name:'Diamond',icon:'💎',price:100 },{ id:'crown',name:'Crown',icon:'👑',price:250 },{ id:'rocket',name:'Rocket',icon:'🚀',price:500 }];
app.get('/api/gift/types', (req, res) => res.json(giftTypes));
app.post('/api/gift/send', auth, (req, res) => {
  const room = clean(req.body?.room, 180), s = liveStream(room); if (!s) return res.status(404).json({ error: 'Stream ended.' });
  const gift = giftTypes.find(g => g.id === clean(req.body?.giftId, 50)); if (!gift) return res.status(400).json({ error: 'Invalid gift.' });
  const sender = db.findUserById(req.user.id), host = db.findUserById(s.user_id);
  try { const result = db.sendGift(sender.id, host.id, { room, fromEmail: sender.firstName || sender.email, toEmail: host.email, icon: gift.icon, name: gift.name, price: gift.price }); res.json({ success: true, coinsLeft: result.coinsLeft }); } catch (e) { res.status(400).json({ error: e.message }); }
});
app.get('/api/gift/list/:room', auth, (req, res) => { const room = clean(req.params.room, 180); res.json(liveStream(room) ? db.getGifts(room) : []); });

/* FOLLOWS + VIDEOS + DM + NOTIFS */
const targetIdFrom = req => req.body?.userId ?? req.body?.targetId;
app.post('/api/follow', auth, (req, res) => { const id = targetIdFrom(req); if (!db.findUserById(id)) return res.status(404).json({ error: 'User not found.' }); db.follow(req.user.id, id); res.json({ success: true, following: true }); });
app.post('/api/unfollow', auth, (req, res) => { const id = targetIdFrom(req); db.unfollow(req.user.id, id); res.json({ success: true, following: false }); });
app.get('/api/follow/status/:userId', auth, (req, res) => res.json({ following: db.isFollowing(req.user.id, req.params.userId), followers: db.getFollowers(req.params.userId).length }));

app.post('/api/favorite', auth, (req, res) => { const videoId = clean(req.body?.videoId, 100); if (!db.findVideo(videoId)) return res.status(404).json({ error: 'Video not found.' }); res.json({ success: true, ...db.toggleFavorite(req.user.id, videoId) }); });
app.post('/api/save', auth, (req, res) => { const videoId = clean(req.body?.videoId, 100); if (!db.findVideo(videoId)) return res.status(404).json({ error: 'Video not found.' }); res.json({ success: true, ...db.toggleSave(req.user.id, videoId) }); });
app.post('/api/share', (req, res) => { const videoId = clean(req.body?.videoId, 100); if (!db.findVideo(videoId)) return res.status(404).json({ error: 'Video not found.' }); res.json({ success: true, ...db.addShare(videoId, req.body?.userId || '') }); });

app.get('/api/profile/:userId', auth, (req, res) => { const id = clean(req.params.userId, 100); const u = db.findUserById(id); if (!u) return res.status(404).json({ error: 'User not found.' }); res.json({ ...publicUser(u), followers: db.getFollowers(id).length, following: db.getFollowing(id).length, totalLikes: db.getTotalLikesForUser(id), favorites: db.getFavoriteCountForUser(id), videos: db.getMyVideos(id).map(videoPublic) }); });

app.get('/api/dm/inbox', auth, (req, res) => res.json(db.getInboxList(req.user.id)));
app.get('/api/dm/users', auth, (req, res) => res.json(db.getUsers().filter(u => String(u.id) !== String(req.user.id)).map(u => ({ id: u.id, email: u.email, firstName: u.firstName, avatar: u.avatar || '' }))));
app.get('/api/dm/:userId', auth, (req, res) => { db.markDMRead(req.user.id, req.params.userId); res.json({ other: publicUser(db.findUserById(req.params.userId)), messages: db.getDMHistory(req.user.id, req.params.userId) }); });
app.post('/api/dm/:userId', auth, (req, res) => { const text = clean(req.body?.text, 1000); if (!text) return res.status(400).json({ error: 'Message cannot be empty.' }); try { res.json({ success: true, message: db.sendDM(req.user.id, req.params.userId, text) }); } catch (e) { res.status(400).json({ error: e.message }); } });

app.get('/api/notifications', auth, (req, res) => res.json(db.getNotifications(req.user.id)));
app.post('/api/notifications/read', auth, (req, res) => { db.markNotificationsRead(req.user.id); res.json({ success: true }); });

for (const [route, action] of [['/api/like', 'likeRoom'], ['/api/like/tap', 'tapLike'], ['/api/unlike', 'unlikeRoom']]) {
  app.post(route, auth, (req, res) => {
    const room = clean(req.body?.room, 180);
    if (room.startsWith('video-')) { const video = db.findVideo(room.slice(6)); if (video) { video.likes = action === 'unlikeRoom' ? Math.max(0, (video.likes||0)-1) : (video.likes||0)+1; return res.json({ success: true, liked: action !== 'unlikeRoom', count: video.likes }); } }
    if (!liveStream(room)) return res.status(404).json({ error: 'Stream ended.' });
    res.json({ success: true, liked: action !== 'unlikeRoom', count: db[action](room, req.user.id) });
  });
}

app.get('/api/videos/:id/comments', (req, res) => { const video = db.findVideo(req.params.id); if (!video) return res.status(404).json({ error: 'Video not found.' }); const comments = db.getVideoComments(req.params.id); res.json({ count: comments.length, comments }); });
app.post('/api/videos/:id/comments', auth, (req, res) => { const video = db.findVideo(req.params.id); if (!video) return res.status(404).json({ error: 'Video not found.' }); const comment = db.addVideoComment(req.params.id, req.user, clean(req.body?.text, 500)); res.status(201).json({ success: true, comment, count: Number(video.comments || 0) }); });

/* CLOUDINARY + VIDEOS */
const CLOUD_NAME = process.env.CLOUDINARY_CLOUD_NAME, CLOUD_KEY = process.env.CLOUDINARY_API_KEY, CLOUD_SECRET = process.env.CLOUDINARY_API_SECRET;
const MAX_MEDIA_BYTES = 100 * 1024 * 1024;
async function uploadToCloudinary(bytes, mimeType) {
  const resourceType = mimeType.startsWith('image/') ? 'image' : 'video';
  const timestamp = Math.floor(Date.now() / 1000), folder = 'hillix-live/uploads';
  const signature = crypto.createHash('sha1').update(`folder=${folder}&timestamp=${timestamp}${CLOUD_SECRET}`).digest('hex');
  const form = new FormData();
  form.append('file', new Blob([bytes], { type: mimeType }), `upload.${mimeType.split('/')[1]}`);
  form.append('api_key', CLOUD_KEY); form.append('timestamp', String(timestamp)); form.append('folder', folder); form.append('signature', signature);
  const response = await fetch(`https://api.cloudinary.com/v1_1/${encodeURIComponent(CLOUD_NAME)}/${resourceType}/upload`, { method: 'POST', body: form, signal: AbortSignal.timeout(300000) });
  const result = await response.json();
  if (!response.ok || !result.secure_url) throw Error(result?.error?.message || 'Cloudinary could not save the media.');
  return { url: result.secure_url, publicId: result.public_id };
}
app.get('/api/videos', (req, res) => res.json(db.getVideos(clean(req.query.category, 40)).map(videoPublic)));
app.get('/api/videos/mine', auth, (req, res) => res.json(db.getMyVideos(req.user.id).map(videoPublic)));
app.post('/api/videos', auth, requireHost, asyncRoute(async (req, res) => {
  const title = clean(req.body?.title, 100), description = clean(req.body?.description, 500), category = clean(req.body?.category || 'general', 40);
  const match = /^data:(video\/(?:mp4|webm)|audio\/webm|image\/(?:jpeg|png|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/.exec(req.body?.data || '');
  if (!match) return res.status(400).json({ error: 'Use MP4, WebM, audio WebM, JPG, PNG, WebP, or GIF.' });
  const mimeType = match[1], bytes = Buffer.from(match[2], 'base64');
  if (bytes.length > MAX_MEDIA_BYTES) return res.status(413).json({ error: 'Media must be under 100 MB.' });
  const uploaded = await uploadToCloudinary(bytes, mimeType);
  const mediaType = mimeType.startsWith('image/') ? 'image' : (mimeType.startsWith('audio/') ? 'audio' : 'video');
  const video = db.addVideo({ title, description, category, user_id: req.user.id, mediaType, mimeType, cloudinaryUrl: uploaded.url, cloudinaryPublicId: uploaded.publicId });
  res.status(201).json({ success: true, video: videoPublic(video) });
}));
app.get('/api/videos/:id/media', (req, res) => { const video = db.findVideo(req.params.id); if (!video) return res.status(404).json({ error: 'Media not found.' }); if (video.cloudinaryUrl) return res.redirect(302, video.cloudinaryUrl); res.status(404).json({ error: 'Media file not found.' }); });

app.use((error, req, res, next) => { console.error('Server error:', error); if (res.headersSent) return next(error); res.status(500).json({ error: error.message || 'An unexpected server error occurred.' }); });

async function setupOwner() { const owner = db.findUserByEmail(OWNER_EMAIL); if (!owner) db.addUser({ email: OWNER_EMAIL, password: await bcrypt.hash(OWNER_PASSWORD, 12), role: 'owner', approved: 1, coins: 0, firstName: 'Owner', emailVerified: true }); }
setupOwner().then(() => app.listen(PORT, () => console.log(`HILLIX LIVE running on port ${PORT}`))).catch(e => { console.error(e); process.exit(1); });
