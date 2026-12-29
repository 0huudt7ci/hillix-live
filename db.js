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
