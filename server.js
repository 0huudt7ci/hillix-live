// ================= FOLLOW =================
app.post('/api/follow', auth, (req, res) => {
  const targetId = req.body.userId;
  if (String(targetId) === String(req.user.id))
    return res.status(400).json({ error: 'You cannot follow yourself.' });
  const target = db.findUserById(targetId);
  if (!target) return res.status(404).json({ error: 'User not found.' });
  db.follow(req.user.id, targetId);
  res.json({
    success: true,
    following: true,
    followers: db.getFollowers(targetId).length
  });
});

app.post('/api/unfollow', auth, (req, res) => {
  const targetId = req.body.userId;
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
    const u = db.findUserById(f.follower_id);
    return { id: u?.id, email: u?.email, avatar: u?.avatar || '' };
  });
  res.json(list);
});

// ================= LIKES =================
app.post('/api/like', auth, (req, res) => {
  const room = clean(req.body.room, 180);
  if (!liveStream(room)) return res.status(404).json({ error: 'Stream ended.' });
  const count = db.likeRoom(room, req.user.id);
  res.json({ success: true, liked: true, count });
});

app.post('/api/unlike', auth, (req, res) => {
  const room = clean(req.body.room, 180);
  const count = db.unlikeRoom(room, req.user.id);
  res.json({ success: true, liked: false, count });
});

app.get('/api/likes/:room', (req, res) => {
  res.json({ count: db.getLikeCount(clean(req.params.room, 180)) });
});

// ================= GIFT FEED =================
app.get('/api/gift/feed/:room', (req, res) => {
  const room = clean(req.params.room, 180);
  res.json(db.getGifts(room).slice(-50));
});
