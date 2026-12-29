import 'dotenv/config';

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const FILE = path.resolve(
  process.env.DATA_FILE || './hillix-data.json'
);

const DEFAULT_DATA = {
  users: [],
  streams: [],
  chats: {},
  gifts: [],
  cohostRequests: [],
  follows: [],
  likes: {},
  tapLikes: {},
  notifications: []
};

/*
  DATABASE STORAGE
*/

function ensureDatabase() {
  const dir = path.dirname(FILE);

  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  if (!fs.existsSync(FILE)) {
    write(DEFAULT_DATA);
  }
}

function read() {
  ensureDatabase();

  const raw = fs.readFileSync(FILE, 'utf8');

  const data = JSON.parse(raw);

  for (const [key, value] of Object.entries(DEFAULT_DATA)) {
    if (data[key] === undefined || data[key] === null) {
      data[key] = Array.isArray(value) ? [] : {};
    }
  }

  return data;
}

function write(data) {
  const dir = path.dirname(FILE);

  fs.mkdirSync(dir, { recursive: true });

  const tempFile = `${FILE}.${crypto.randomUUID()}.tmp`;

  try {
    fs.writeFileSync(
      tempFile,
      JSON.stringify(data, null, 2),
      {
        encoding: 'utf8',
        flag: 'wx'
      }
    );

    fs.renameSync(tempFile, FILE);
  } catch (error) {
    try {
      fs.unlinkSync(tempFile);
    } catch {}

    throw error;
  }
}

function nextId(items) {
  const max = items.reduce((highest, item) => {
    const id = Number(item.id);

    return Number.isSafeInteger(id)
      ? Math.max(highest, id)
      : highest;
  }, Date.now());

  return max + 1;
}

function sameId(a, b) {
  return String(a) === String(b);
}

/*
  USERS
*/

const db = {

  findUserByEmail(email) {
    const normalized = String(
      email || ''
    ).trim().toLowerCase();

    return read().users.find(
      user =>
        String(user.email || '').toLowerCase() === normalized
    );
  },

  findUserById(id) {
    return read().users.find(
      user => sameId(user.id, id)
    );
  },

  addUser(user) {
    const data = read();

    const email = String(
      user.email || ''
    ).trim().toLowerCase();

    if (!email) {
      throw new Error('Email is required.');
    }

    if (
      data.users.some(
        u => String(u.email).toLowerCase() === email
      )
    ) {
      throw new Error('Email already registered.');
    }

    const newUser = {
      id: nextId(data.users),
      email,
      password: user.password,
      role: user.role || 'viewer',
      approved: Number(user.approved || 0),
      avatar: '',
      coins: Number(user.coins ?? 1000)
    };

    data.users.push(newUser);

    write(data);

    return newUser;
  },

  updateUser(id, changes) {
    const data = read();

    const user = data.users.find(
      u => sameId(u.id, id)
    );

    if (!user) return null;

    const allowed = [
      'email',
      'password',
      'role',
      'approved',
      'avatar',
      'coins'
    ];

    for (const key of allowed) {
      if (
        Object.prototype.hasOwnProperty.call(
          changes,
          key
        )
      ) {
        user[key] = changes[key];
      }
    }

    write(data);

    return user;
  },

  deleteUser(id) {
    const data = read();

    const user = data.users.find(
      u => sameId(u.id, id)
    );

    if (!user) return false;

    if (user.role === 'owner') {
      throw new Error(
        'Owner account cannot be deleted.'
      );
    }

    data.users = data.users.filter(
      u => !sameId(u.id, id)
    );

    data.follows = data.follows.filter(
      f =>
        !sameId(f.follower_id, id) &&
        !sameId(f.followee_id, id)
    );

    data.cohostRequests =
      data.cohostRequests.filter(
        r => !sameId(r.user_id, id)
      );

    data.notifications =
      data.notifications.filter(
        n =>
          !sameId(n.user_id, id) &&
          !sameId(n.from_user_id, id)
      );

    for (const stream of data.streams) {
      if (
        sameId(stream.user_id, id) &&
        stream.is_live === 1
      ) {
        stream.is_live = 0;
        stream.stopped_at = Date.now();
      }
    }

    write(data);

    return true;
  },

  getUsers() {
    return read().users;
  },

  /*
    LIVE STREAMS
  */

  addStream(stream) {
    const data = read();

    const existing = data.streams.find(
      s =>
        s.room === stream.room &&
        s.is_live === 1
    );

    if (existing) {
      throw new Error(
        'Stream room already active.'
      );
    }

    const activeHost = data.streams.find(
      s =>
        sameId(s.user_id, stream.user_id) &&
        s.is_live === 1
    );

    if (activeHost) {
      throw new Error(
        'Host already has an active stream.'
      );
    }

    const newStream = {
      id: nextId(data.streams),
      room: stream.room,
      title: stream.title || 'HILLIX LIVE Stream',
      user_id: stream.user_id,
      host_email: stream.host_email || '',
      is_live: 1,
      started_at: stream.started_at || Date.now()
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
        (
          force ||
          sameId(stream.user_id, userId)
        )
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
          ['pending', 'approved'].includes(
            request.status
          )
        ) {
          request.status = 'ended';
          request.updated_at = Date.now();
        }
      }
    }

    if (stopped) {
      write(data);
    }

    return stopped;
  },

  getLiveStreams() {
    return read().streams.filter(
      s => s.is_live === 1
    );
  },

  getAllStreams() {
    return read().streams;
  },

  findLiveByRoom(room) {
    return read().streams.find(
      s =>
        s.room === room &&
        s.is_live === 1
    );
  },

  /*
    CO-HOST REQUESTS
  */

  getCohostRequest(room, userId) {
    return read().cohostRequests.find(
      r =>
        r.room === room &&
        sameId(r.user_id, userId)
    );
  },

  getCohostRequests(room) {
    return read().cohostRequests.filter(
      r =>
        r.room === room &&
        r.status === 'pending'
    );
  },

  requestCohost(room, userId) {
    const data = read();

    let request = data.cohostRequests.find(
      r =>
        r.room === room &&
        sameId(r.user_id, userId)
    );

    if (
      request &&
      ['pending', 'approved'].includes(
        request.status
      )
    ) {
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
    const valid = [
      'pending',
      'approved',
      'declined',
      'ended'
    ];

    if (!valid.includes(status)) {
      throw new Error(
        'Invalid co-host status.'
      );
    }

    const data = read();

    const request = data.cohostRequests.find(
      r =>
        r.room === room &&
        sameId(r.user_id, userId)
    );

    if (!request) return null;

    request.status = status;
    request.updated_at = Date.now();

    write(data);

    return request;
  },

  /*
    LIVE CHAT
  */

  getChat(room) {
    return read().chats[room] || [];
  },

  addChat(room, email, text) {
    const data = read();

    if (!data.chats[room]) {
      data.chats[room] = [];
    }

    const message = {
      id: crypto.randomUUID(),
      email: String(email || '').slice(0, 120),
      text: String(text || '').slice(0, 500),
      time: Date.now()
    };

    data.chats[room].push(message);

    if (data.chats[room].length > 200) {
      data.chats[room] =
        data.chats[room].slice(-200);
    }

    write(data);

    return message;
  },

  /*
    GIFTS AND COINS
  */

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
    return read().gifts.filter(
      gift => gift.room === room
    );
  },

  getAllGifts() {
    return read().gifts;
  },

  sendGift(senderId, hostId, gift) {
    const data = read();

    const sender = data.users.find(
      u => sameId(u.id, senderId)
    );

    const host = data.users.find(
      u => sameId(u.id, hostId)
    );

    if (!sender || !host) {
      throw new Error('User not found.');
    }

    if (sameId(senderId, hostId)) {
      throw new Error(
        'You cannot gift yourself.'
      );
    }

    const price = Number(gift.price);

    if (
      !Number.isSafeInteger(price) ||
      price <= 0
    ) {
      throw new Error(
        'Invalid gift price.'
      );
    }

    const senderCoins = Number(
      sender.coins || 0
    );

    const hostCoins = Number(
      host.coins || 0
    );

    if (
      !Number.isSafeInteger(senderCoins) ||
      !Number.isSafeInteger(hostCoins) ||
      senderCoins < 0 ||
      hostCoins < 0
    ) {
      throw new Error(
        'Invalid coin balance.'
      );
    }

    if (senderCoins < price) {
      throw new Error(
        'Not enough coins.'
      );
    }

    if (
      !Number.isSafeInteger(hostCoins + price)
    ) {
      throw new Error(
        'Coin balance limit exceeded.'
      );
    }

    sender.coins = senderCoins - price;
    host.coins = hostCoins + price;

    const newGift = {
      id: nextId(data.gifts),
      time: Date.now(),
      ...gift,
      price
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

  /*
    FOLLOWERS
  */

  follow(followerId, followeeId) {
    const data = read();

    if (sameId(followerId, followeeId)) {
      throw new Error(
        'Cannot follow yourself.'
      );
    }

    const exists = data.follows.some(
      f =>
        sameId(f.follower_id, followerId) &&
        sameId(f.followee_id, followeeId)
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
          sameId(f.follower_id, followerId) &&
          sameId(f.followee_id, followeeId)
        )
    );

    write(data);

    return true;
  },

  isFollowing(followerId, followeeId) {
    return read().follows.some(
      f =>
        sameId(f.follower_id, followerId) &&
        sameId(f.followee_id, followeeId)
    );
  },

  getFollowers(userId) {
    return read().follows.filter(
      f => sameId(f.followee_id, userId)
    );
  },

  getFollowing(userId) {
    return read().follows.filter(
      f => sameId(f.follower_id, userId)
    );
  },

  /*
    LIKES
  */

  likeRoom(room, userId) {
    const data = read();

    data.likes[room] ??= [];

    const exists = data.likes[room].some(
      id => sameId(id, userId)
    );

    if (!exists) {
      data.likes[room].push(userId);
      write(data);
    }

    return (
      data.likes[room].length +
      Number(data.tapLikes[room]?.total || 0)
    );
  },

  unlikeRoom(room, userId) {
    const data = read();

    data.likes[room] ??= [];

    data.likes[room] =
      data.likes[room].filter(
        id => !sameId(id, userId)
      );

    write(data);

    return (
      data.likes[room].length +
      Number(data.tapLikes[room]?.total || 0)
    );
  },

  tapLike(room, userId) {
    const data = read();

    data.tapLikes[room] ??= {
      total: 0,
      byUser: {}
    };

    const entry = data.tapLikes[room];

    entry.total =
      Number(entry.total || 0) + 1;

    const key = String(userId);

    entry.byUser[key] =
      Number(entry.byUser[key] || 0) + 1;

    write(data);

    return (
      (data.likes[room] || []).length +
      entry.total
    );
  },

  getTapCount(room) {
    return Number(
      read().tapLikes[room]?.total || 0
    );
  },

  getLikeCount(room) {
    const data = read();

    const unique =
      (data.likes[room] || []).length;

    const taps = Number(
      data.tapLikes[room]?.total || 0
    );

    return unique + taps;
  },

  hasLiked(room, userId) {
    return (
      read().likes[room] || []
    ).some(
      id => sameId(id, userId)
    );
  },

  /*
    NOTIFICATIONS
  */

  addNotification(notification) {
    const data = read();

    const item = {
      id: crypto.randomUUID(),
      user_id: notification.user_id,
      from_user_id:
        notification.from_user_id ?? null,
      type: notification.type || 'general',
      text: String(
        notification.text || ''
      ).slice(0, 500),
      read: false,
      time: Date.now()
    };

    data.notifications.push(item);

    if (data.notifications.length > 10000) {
      data.notifications =
        data.notifications.slice(-10000);
    }

    write(data);

    return item;
  },

  getNotifications(userId) {
    return read().notifications
      .filter(
        n => sameId(n.user_id, userId)
      )
      .sort(
        (a, b) => b.time - a.time
      )
      .slice(0, 100);
  },

  markNotificationsRead(userId) {
    const data = read();

    for (const notification of data.notifications) {
      if (
        sameId(notification.user_id, userId)
      ) {
        notification.read = true;
      }
    }

    write(data);

    return true;
  }
};

ensureDatabase();

export default db;
