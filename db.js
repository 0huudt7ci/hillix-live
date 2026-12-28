
import fs from 'node:fs';
import path from 'node:path';

const FILE = path.resolve(process.env.DATA_FILE || './hillix-data.json');
const TEMP_FILE = `${FILE}.tmp`;

function write(data) {
  const dir = path.dirname(FILE);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

  fs.writeFileSync(TEMP_FILE, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(TEMP_FILE, FILE);
}

function ensureDatabase() {
  if (!fs.existsSync(FILE)) {
    write({
      users: [],
      streams: [],
      chats: {},
      gifts: [],
      cohostRequests: [],
      follows: [],
      likes: {},
      tapLikes: {}
    });
  }
}

function read() {
  ensureDatabase();

  const data = JSON.parse(fs.readFileSync(FILE, 'utf8'));

  data.users ??= [];
  data.streams ??= [];
  data.chats ??= {};
  data.gifts ??= [];
  data.cohostRequests ??= [];
  data.follows ??= [];
  data.likes ??= {};
  data.tapLikes ??= {};

  return data;
}

function nextId(items) {
  return items.reduce((max, item) => {
    const id = Number(item.id);
    return Number.isFinite(id) ? Math.max(max, id) : max;
  }, Date.now()) + 1;
}

const db = {
  findUserByEmail(email) {
    const normalized = String(email || '').trim().toLowerCase();
    return read().users.find(
      user => String(user.email || '').toLowerCase() === normalized
    );
  },

  findUserById(id) {
    return read().users.find(user => String(user.id) === String(id));
  },

  addUser(user) {
    const data = read();
    const email = String(user.email || '').trim().toLowerCase();

    if (!email) throw new Error('Email is required.');

    if (data.users.some(u => String(u.email).toLowerCase() === email)) {
      throw new Error('Email already registered.');
    }

    const newUser = {
      id: nextId(data.users),
      email,
      password: user.password,
      role: 'viewer',
      approved: 0,
      avatar: '',
      coins: 1000,
      ...user,
      email
    };

    data.users.push(newUser);
    write(data);
    return newUser;
  },

  updateUser(id, changes) {
    const data = read();
    const user = data.users.find(u => String(u.id) === String(id));

    if (!user) return null;

    Object.assign(user, changes);
    write(data);
    return user;
  },

  deleteUser(id) {
    const data = read();

    data.users = data.users.filter(u => String(u.id) !== String(id));

    data.cohostRequests = data.cohostRequests.filter(
      r => String(r.user_id) !== String(id)
    );

    data.follows = data.follows.filter(
      f =>
        String(f.follower_id) !== String(id) &&
        String(f.followee_id) !== String(id)
    );

    write(data);
  },

  getUsers() {
    return read().users;
  },

  addStream(stream) {
    const data = read();

    if (data.streams.some(s => s.room === stream.room && s.is_live === 1)) {
      throw new Error('This stream room is already active.');
    }

    const newStream = {
      id: nextId(data.streams),
      is_live: 1,
      started_at: Date.now(),
      ...stream
    };

    data.streams.push(newStream);
    write(data);
    return newStream;
  },

  stopStream(room, userId, force = false) {
    const data = read();
    let stopped = false;

    for (const stream of data.streams) {
      if (
        stream.room === room &&
        stream.is_live === 1 &&
        (force || String(stream.user_id) === String(userId))
      ) {
        stream.is_live = 0;
        stream.stopped_at = Date.now();
        stopped = true;
      }
    }

    if (stopped) {
      for (const request of data.cohostRequests) {
        if (
          request.room === room &&
          ['pending', 'approved'].includes(request.status)
        ) {
          request.status = 'ended';
          request.updated_at = Date.now();
        }
      }
    }

    write(data);
    return stopped;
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

  getCohostRequest(room, userId) {
    return read().cohostRequests.find(
      r => r.room === room && String(r.user_id) === String(userId)
    );
  },

  getCohostRequests(room) {
    return read().cohostRequests.filter(
      r => r.room === room && r.status === 'pending'
    );
  },

  requestCohost(room, userId) {
    const data = read();

    let request = data.cohostRequests.find(
      r => r.room === room && String(r.user_id) === String(userId)
    );

    if (request && ['pending', 'approved'].includes(request.status)) {
      return request;
    }

    if (request) {
      request.status = 'pending';
      request.requested_at = Date.now();
      request.updated_at = Date.now();
    } else {
      request = {
        room,
        user_id: userId,
        status: 'pending',
        requested_at: Date.now()
      };

      data.cohostRequests.push(request);
    }

    write(data);
    return request;
  },

  setCohostStatus(room, userId, status) {
    if (!['pending', 'approved', 'declined', 'ended'].includes(status)) {
      throw new Error('Invalid co-host status.');
    }

    const data = read();

    const request = data.cohostRequests.find(
      r => r.room === room && String(r.user_id) === String(userId)
    );

    if (!request) return null;

    request.status = status;
    request.updated_at = Date.now();

    write(data);
    return request;
  },

  getChat(room) {
    return read().chats[room] || [];
  },

  addChat(room, email, text) {
    const data = read();

    if (!data.chats[room]) data.chats[room] = [];

    const message = {
      email: String(email || '').slice(0, 120),
      text: String(text || '').slice(0, 500),
      time: Date.now()
    };

    data.chats[room].push(message);

    if (data.chats[room].length > 200) {
      data.chats[room] = data.chats[room].slice(-200);
    }

    write(data);
    return message;
  },

  addGift(gift) {
    const data = read();

    const newGift = {
      id: nextId(data.gifts),
      time: Date.now(),
      ...gift
    };

    data.gifts.push(newGift);

    if (data.gifts.length > 10000) {
      data.gifts = data.gifts.slice(-10000);
    }

    write(data);
    return newGift;
  },

  getGifts(room) {
    return read().gifts.filter(g => g.room === room);
  },

  getAllGifts() {
    return read().gifts;
  },

  // Atomic gift transfer: both coin balances and gift history save together.
  sendGift(senderId, hostId, gift) {
    const data = read();

    const sender = data.users.find(u => String(u.id) === String(senderId));
    const host = data.users.find(u => String(u.id) === String(hostId));

    if (!sender || !host) throw new Error('User not found.');

    const price = Number(gift.price);

    if (!Number.isFinite(price) || price <= 0) {
      throw new Error('Invalid gift price.');
    }

    if (Number(sender.coins || 0) < price) {
      throw new Error('Not enough coins.');
    }

    sender.coins = Number(sender.coins || 0) - price;
    host.coins = Number(host.coins || 0) + price;

    const newGift = {
      id: nextId(data.gifts),
      time: Date.now(),
      ...gift
    };

    data.gifts.push(newGift);

    if (data.gifts.length > 10000) {
      data.gifts = data.gifts.slice(-10000);
    }

    write(data);

    return {
      gift: newGift,
      coinsLeft: sender.coins
    };
  },

  // FOLLOW
  follow(followerId, followeeId) {
    const data = read();

    const exists = data.follows.some(
      f =>
        String(f.follower_id) === String(followerId) &&
        String(f.followee_id) === String(followeeId)
    );

    if (!exists) {
      data.follows.push({
        follower_id: followerId,
        followee_id: followeeId,
        created_at: Date.now()
      });

      write(data);
    }

    return true;
  },

  unfollow(followerId, followeeId) {
    const data = read();

    data.follows = data.follows.filter(
      f =>
        !(
          String(f.follower_id) === String(followerId) &&
          String(f.followee_id) === String(followeeId)
        )
    );

    write(data);
    return true;
  },

  isFollowing(followerId, followeeId) {
    return read().follows.some(
      f =>
        String(f.follower_id) === String(followerId) &&
        String(f.followee_id) === String(followeeId)
    );
  },

  getFollowers(userId) {
    return read().follows.filter(
      f => String(f.followee_id) === String(userId)
    );
  },

  getFollowing(userId) {
    return read().follows.filter(
      f => String(f.follower_id) === String(userId)
    );
  },

  // LIKES
  likeRoom(room, userId) {
    const data = read();

    if (!data.likes[room]) data.likes[room] = [];

    if (!data.likes[room].map(String).includes(String(userId))) {
      data.likes[room].push(userId);
      write(data);
    }

    return this.getLikeCount(room);
  },

  unlikeRoom(room, userId) {
    const data = read();

    if (!data.likes[room]) return this.getLikeCount(room);

    data.likes[room] = data.likes[room].filter(
      id => String(id) !== String(userId)
    );

    write(data);
    return this.getLikeCount(room);
  },

  tapLike(room, userId) {
    const data = read();

    if (!data.tapLikes[room]) {
      data.tapLikes[room] = { total: 0, byUser: {} };
    }

    data.tapLikes[room].total =
      Number(data.tapLikes[room].total || 0) + 1;

    const key = String(userId);

    data.tapLikes[room].byUser[key] =
      Number(data.tapLikes[room].byUser[key] || 0) + 1;

    write(data);

    return this.getLikeCount(room);
  },

  getTapCount(room) {
    const entry = read().tapLikes[room];
    return Number(entry?.total || 0);
  },

  getLikeCount(room) {
    const data = read();

    const unique = (data.likes[room] || []).length;
    const taps = Number(data.tapLikes[room]?.total || 0);

    return unique + taps;
  },

  hasLiked(room, userId) {
    return (read().likes[room] || []).map(String).includes(String(userId));
  }
};

ensureDatabase();

export default db;
