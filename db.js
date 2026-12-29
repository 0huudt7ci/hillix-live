import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const FILE = path.resolve(process.env.DATA_FILE || './hillix-data.json');

const DEFAULT = {
  users: [],
  streams: [],
  chats: {},
  gifts: [],
  cohostRequests: [],
  follows: [],
  likes: {},
  tapLikes: {},
  notifications: [],
  videos: []
};

function write(data) {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  const temp = FILE + '.' + crypto.randomUUID() + '.tmp';
  fs.writeFileSync(temp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(temp, FILE);
}

function read() {
  if (!fs.existsSync(FILE)) write(DEFAULT);
  const data = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  for (const [key, value] of Object.entries(DEFAULT)) {
    if (data[key] == null) data[key] = Array.isArray(value) ? [] : {};
  }
  return data;
}

const same = (a, b) => String(a) === String(b);
const id = () => crypto.randomUUID();

function update(fn) {
  const data = read();
  const result = fn(data);
  write(data);
  return result;
}

const db = {
  findUserByEmail(email) {
    return read().users.find(u =>
      u.email.toLowerCase() === String(email).toLowerCase()
    );
  },

  findUserById(userId) {
    return read().users.find(u => same(u.id, userId));
  },

  getUsers() {
    return read().users;
  },

  addUser(user) {
    return update(d => {
      const email = String(user.email).trim().toLowerCase();
      if (d.users.some(u => u.email === email))
        throw Error('Email already registered.');

      const item = {
        id: id(),
        email,
        password: user.password,
        role: user.role || 'viewer',
        approved: Number(user.approved || 0),
        avatar: '',
        coins: Number(user.coins ?? 1000)
      };

      d.users.push(item);
      return item;
    });
  },

  updateUser(userId, changes) {
    return update(d => {
      const user = d.users.find(u => same(u.id, userId));
      if (!user) return null;

      for (const key of ['email', 'password', 'role', 'approved', 'avatar', 'coins']) {
        if (Object.hasOwn(changes, key)) user[key] = changes[key];
      }
      return user;
    });
  },

  deleteUser(userId) {
    return update(d => {
      const user = d.users.find(u => same(u.id, userId));
      if (!user || user.role === 'owner') return false;

      d.users = d.users.filter(u => !same(u.id, userId));
      d.follows = d.follows.filter(f =>
        !same(f.follower_id, userId) && !same(f.followee_id, userId)
      );
      d.cohostRequests = d.cohostRequests.filter(r => !same(r.user_id, userId));
      d.notifications = d.notifications.filter(n =>
        !same(n.user_id, userId) && !same(n.from_user_id, userId)
      );
      d.streams.forEach(s => {
        if (same(s.user_id, userId)) s.is_live = 0;
      });
      return true;
    });
  },

  addStream(stream) {
    return update(d => {
      if (d.streams.some(s => s.is_live && same(s.user_id, stream.user_id)))
        throw Error('Host already has an active stream.');

      const item = {
        id: id(),
        ...stream,
        is_live: 1,
        started_at: Date.now()
      };
      d.streams.push(item);
      return item;
    });
  },

  getLiveStreams() {
    return read().streams.filter(s => s.is_live === 1);
  },

  getAllStreams() {
    return read().streams;
  },

  findLiveByRoom(room) {
    return read().streams.find(s => s.room === room && s.is_live === 1);
  },

  stopStream(room, userId, force = false) {
    return update(d => {
      let stopped = false;
      for (const s of d.streams) {
        if (s.room === room && s.is_live === 1 &&
            (force || same(s.user_id, userId))) {
          s.is_live = 0;
          s.stopped_at = Date.now();
          stopped = true;
        }
      }

      if (stopped) {
        d.cohostRequests.forEach(r => {
          if (r.room === room) r.status = 'ended';
        });
      }
      return stopped;
    });
  },

  requestCohost(room, userId) {
    return update(d => {
      let r = d.cohostRequests.find(x =>
        x.room === room && same(x.user_id, userId)
      );
      if (!r) {
        r = { room, user_id: userId, status: 'pending' };
        d.cohostRequests.push(r);
      } else if (!['pending', 'approved'].includes(r.status)) {
        r.status = 'pending';
      }
      r.updated_at = Date.now();
      return r;
    });
  },

  getCohostRequest(room, userId) {
    return read().cohostRequests.find(r =>
      r.room === room && same(r.user_id, userId)
    );
  },

  getCohostRequests(room) {
    return read().cohostRequests.filter(r =>
      r.room === room && r.status === 'pending'
    );
  },

  setCohostStatus(room, userId, status) {
    return update(d => {
      const r = d.cohostRequests.find(x =>
        x.room === room && same(x.user_id, userId)
      );
      if (!r) return null;
      r.status = status;
      r.updated_at = Date.now();
      return r;
    });
  },

  getChat(room) {
    return read().chats[room] || [];
  },

  addChat(room, email, text) {
    return update(d => {
      d.chats[room] ||= [];
      const item = { id: id(), email, text, time: Date.now() };
      d.chats[room].push(item);
      d.chats[room] = d.chats[room].slice(-200);
      return item;
    });
  },

  getGifts(room) {
    return read().gifts.filter(g => g.room === room);
  },

  getAllGifts() {
    return read().gifts;
  },

  sendGift(senderId, hostId, gift) {
    return update(d => {
      const sender = d.users.find(u => same(u.id, senderId));
      const host = d.users.find(u => same(u.id, hostId));
      const price = Number(gift.price);

      if (!sender || !host || same(senderId, hostId))
        throw Error('Invalid gift recipient.');
      if (!Number.isSafeInteger(price) || price <= 0)
        throw Error('Invalid gift price.');
      if (!Number.isSafeInteger(sender.coins) ||
          !Number.isSafeInteger(host.coins) ||
          sender.coins < price ||
          !Number.isSafeInteger(host.coins + price))
        throw Error('Insufficient or invalid coin balance.');

      sender.coins -= price;
      host.coins += price;

      const item = { id: id(), time: Date.now(), ...gift };
      d.gifts.push(item);
      d.gifts = d.gifts.slice(-10000);
      return { gift: item, coinsLeft: sender.coins };
    });
  },

  follow(followerId, followeeId) {
    return update(d => {
      if (same(followerId, followeeId)) throw Error('Cannot follow yourself.');
      if (!d.follows.some(f =>
        same(f.follower_id, followerId) && same(f.followee_id, followeeId)
      )) {
        d.follows.push({
          follower_id: followerId,
          followee_id: followeeId,
          created_at: Date.now()
        });
      }
      return true;
    });
  },

  unfollow(followerId, followeeId) {
    return update(d => {
      d.follows = d.follows.filter(f =>
        !(same(f.follower_id, followerId) && same(f.followee_id, followeeId))
      );
      return true;
    });
  },

  isFollowing(a, b) {
    return read().follows.some(f =>
      same(f.follower_id, a) && same(f.followee_id, b)
    );
  },

  getFollowers(userId) {
    return read().follows.filter(f => same(f.followee_id, userId));
  },

  getFollowing(userId) {
    return read().follows.filter(f => same(f.follower_id, userId));
  },

  tapLike(room, userId) {
    return update(d => {
      d.tapLikes[room] ||= { total: 0, byUser: {} };
      d.tapLikes[room].total++;
      const key = String(userId);
      d.tapLikes[room].byUser[key] =
        (d.tapLikes[room].byUser[key] || 0) + 1;
      return (d.likes[room] || []).length + d.tapLikes[room].total;
    });
  },

  likeRoom(room, userId) {
    return update(d => {
      d.likes[room] ||= [];
      if (!d.likes[room].some(x => same(x, userId)))
        d.likes[room].push(userId);
      return d.likes[room].length + (d.tapLikes[room]?.total || 0);
    });
  },

  unlikeRoom(room, userId) {
    return update(d => {
      d.likes[room] = (d.likes[room] || []).filter(x => !same(x, userId));
      return d.likes[room].length + (d.tapLikes[room]?.total || 0);
    });
  },

  getLikeCount(room) {
    const d = read();
    return (d.likes[room] || []).length + (d.tapLikes[room]?.total || 0);
  },

  getTapCount(room) {
    return read().tapLikes[room]?.total || 0;
  },

  addNotification(notification) {
    return update(d => {
      const item = {
        id: id(),
        ...notification,
        read: false,
        time: Date.now()
      };
      d.notifications.push(item);
      d.notifications = d.notifications.slice(-10000);
      return item;
    });
  },

  getNotifications(userId) {
    return read().notifications
      .filter(n => same(n.user_id, userId))
      .sort((a, b) => b.time - a.time)
      .slice(0, 100);
  },

  markNotificationsRead(userId) {
    return update(d => {
      d.notifications.forEach(n => {
        if (same(n.user_id, userId)) n.read = true;
      });
      return true;
    });
  },

  addVideo(video) {
    return update(d => {
      const item = {
        id: id(),
        ...video,
        created_at: Date.now(),
        published: true
      };
      d.videos.push(item);
      return item;
    });
  },

  getVideos(category = '') {
    return read().videos
      .filter(v => v.published && (!category || v.category === category))
      .sort((a, b) => b.created_at - a.created_at);
  },

  getMyVideos(userId) {
    return read().videos
      .filter(v => same(v.user_id, userId))
      .sort((a, b) => b.created_at - a.created_at);
  },

  findVideo(videoId) {
    return read().videos.find(v => same(v.id, videoId));
  }
};

export default db;
