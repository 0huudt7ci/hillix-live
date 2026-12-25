import fs from 'fs';

const FILE = 'hillix-data.json';
if (!fs.existsSync(FILE)) {
  fs.writeFileSync(FILE, JSON.stringify({ users: [], streams: [], chats: {}, gifts: [], cohostRequests: [] }, null, 2));
}

function read() {
  const data = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  if (!data.chats) data.chats = {};
  if (!data.gifts) data.gifts = [];
  if (!data.cohostRequests) data.cohostRequests = [];
  return data;
}
function write(data) {
  fs.writeFileSync(FILE, JSON.stringify(data, null, 2));
}

const db = {
  findUserByEmail: (email) => read().users.find(u => u.email === email),
  findUserById: (id) => read().users.find(u => u.id === id),
  addUser: (user) => {
    const data = read();
    const newUser = { id: Date.now(), approved: 0, role: 'viewer', avatar: '', coins: 1000, ...user };
    data.users.push(newUser);
    write(data);
    return newUser;
  },
  updateUser: (id, changes) => {
    const data = read();
    const u = data.users.find(x => x.id === id);
    if (u) Object.assign(u, changes);
    write(data);
  },
  deleteUser: (id) => {
    const data = read();
    data.users = data.users.filter(u => u.id !== id);
    data.cohostRequests = data.cohostRequests.filter(request => request.user_id !== id);
    write(data);
  },
  getUsers: () => read().users,

  addStream: (stream) => {
    const data = read();
    data.streams.push({ id: Date.now(), is_live: 1, ...stream });
    write(data);
  },
  stopStream: (room, userId, force = false) => {
    const data = read();
    let stopped = false;
    data.streams.forEach(s => {
      if (s.room === room && (force || s.user_id === userId)) {
        s.is_live = 0;
        stopped = true;
      }
    });
    if (stopped) {
      data.cohostRequests.forEach(request => {
        if (request.room === room && ['pending', 'approved'].includes(request.status)) request.status = 'ended';
      });
    }
    write(data);
  },
  getLiveStreams: () => read().streams.filter(s => s.is_live === 1),
  getAllStreams: () => read().streams,
  findLiveByRoom: (room) => read().streams.find(s => s.room === room && s.is_live === 1),
  getCohostRequest: (room, userId) =>
    read().cohostRequests.find(request => request.room === room && request.user_id === userId),
  getCohostRequests: (room) =>
    read().cohostRequests.filter(request => request.room === room && request.status === 'pending'),
  requestCohost: (room, userId) => {
    const data = read();
    let request = data.cohostRequests.find(item => item.room === room && item.user_id === userId);
    if (request && ['pending', 'approved'].includes(request.status)) return request;
    if (request) {
      request.status = 'pending';
      request.requested_at = Date.now();
    } else {
      request = { room, user_id: userId, status: 'pending', requested_at: Date.now() };
      data.cohostRequests.push(request);
    }
    write(data);
    return request;
  },
  setCohostStatus: (room, userId, status) => {
    const data = read();
    const request = data.cohostRequests.find(item => item.room === room && item.user_id === userId);
    if (!request) return null;
    request.status = status;
    request.updated_at = Date.now();
    write(data);
    return request;
  },

  getChat: (room) => {
    const data = read();
    return data.chats[room] || [];
  },
  addChat: (room, email, text) => {
    const data = read();
    if (!data.chats[room]) data.chats[room] = [];
    const msg = { email, text, time: Date.now() };
    data.chats[room].push(msg);
    if (data.chats[room].length > 200) data.chats[room].shift();
    write(data);
    return msg;
  },

  addGift: (gift) => {
    const data = read();
    data.gifts.push({ id: Date.now(), time: Date.now(), ...gift });
    write(data);
  },
  getGifts: (room) => {
    const data = read();
    return data.gifts.filter(g => g.room === room);
  },
  getAllGifts: () => read().gifts
};

export default db;
