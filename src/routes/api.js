const { sendJson } = require('../lib/router');
const { store } = require('../lib/store');
const {
  hashPassword,
  verifyPassword,
  signToken,
  generateId,
  generateRoomCode
} = require('../lib/crypto');
const { signalingHub } = require('../lib/signaling');

const AVATAR_COLORS = ['#2E5A44', '#8F4731', '#35526E', '#6C4F3D', '#4E5B31', '#7A3E48'];

function enrichRoom(room) {
  const host = store.state.users.find((u) => u.id === room.hostId);
  return {
    ...room,
    host: store.publicUser(host),
    activeParticipants: signalingHub.getRoomLiveCount(room.code)
  };
}

function registerApiRoutes(router) {
  router.get('/api/health', (_req, res) => {
    sendJson(res, 200, { status: 'ok', service: 'StudioRoom Realtime Collaboration Server' });
  });

  /* ------------------------------------------------------------------------
     Authentication
     ------------------------------------------------------------------------ */
  router.post('/api/auth/register', (req, res) => {
    const { username, displayName, email, title, password } = req.body;
    if (!username || !displayName || !email || !password) {
      return sendJson(res, 400, { error: 'All required fields must be filled.' });
    }

    const cleanUser = String(username).trim().toLowerCase();
    const cleanName = String(displayName).trim();
    const cleanEmail = String(email).trim().toLowerCase();
    const cleanTitle = title ? String(title).trim().slice(0, 40) : 'Participant';

    if (!/^[a-z0-9_]{3,24}$/.test(cleanUser)) {
      return sendJson(res, 400, { error: 'Username must be 3–24 characters (letters, digits, _).' });
    }
    if (String(password).length < 6) {
      return sendJson(res, 400, { error: 'Password must be at least 6 characters.' });
    }

    const exists = store.state.users.some(
      (u) => u.username.toLowerCase() === cleanUser || u.email.toLowerCase() === cleanEmail
    );
    if (exists) {
      return sendJson(res, 409, { error: 'Username or email is already registered.' });
    }

    const user = {
      id: generateId('usr'),
      username: cleanUser,
      displayName: cleanName,
      email: cleanEmail,
      title: cleanTitle,
      avatarColor: AVATAR_COLORS[store.state.users.length % AVATAR_COLORS.length],
      passwordHash: hashPassword(password),
      createdAt: new Date().toISOString()
    };

    store.state.users.push(user);
    store.save();

    return sendJson(res, 201, {
      token: signToken(user.id),
      user: store.publicUser(user)
    });
  });

  router.post('/api/auth/login', (req, res) => {
    const { identifier, password } = req.body;
    if (!identifier || !password) {
      return sendJson(res, 400, { error: 'Username/email and password are required.' });
    }

    const clean = String(identifier).trim().toLowerCase();
    const user = store.state.users.find(
      (u) => u.username.toLowerCase() === clean || u.email.toLowerCase() === clean
    );

    if (!user || !verifyPassword(password, user.passwordHash)) {
      return sendJson(res, 401, { error: 'Invalid credentials.' });
    }

    return sendJson(res, 200, {
      token: signToken(user.id),
      user: store.publicUser(user)
    });
  });

  router.get('/api/auth/me', (req, res) => {
    sendJson(res, 200, { user: store.publicUser(req.user) });
  }, { auth: true });

  /* ------------------------------------------------------------------------
     Meeting Rooms Directory
     ------------------------------------------------------------------------ */
  router.get('/api/rooms', (_req, res) => {
    const rooms = store.state.rooms
      .slice()
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map(enrichRoom);
    sendJson(res, 200, { rooms });
  }, { auth: true });

  router.post('/api/rooms', (req, res) => {
    const { name, topic, customCode } = req.body;
    const cleanName = name ? String(name).trim() : '';
    if (cleanName.length < 2 || cleanName.length > 80) {
      return sendJson(res, 400, { error: 'Room title must be between 2 and 80 characters.' });
    }

    let code = customCode
      ? String(customCode)
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9-]/g, '-')
          .replace(/-+/g, '-')
          .replace(/^-|-$/g, '')
      : generateRoomCode();

    if (code.length < 3) code = generateRoomCode();

    if (store.state.rooms.some((r) => r.code === code)) {
      code = `${code}-${Math.floor(100 + Math.random() * 900)}`;
    }

    const room = {
      id: generateId('rm'),
      code,
      name: cleanName,
      topic: topic ? String(topic).trim().slice(0, 200) : '',
      hostId: req.user.id,
      encryptedDefault: true,
      createdAt: new Date().toISOString()
    };

    store.state.rooms.unshift(room);
    store.save();

    return sendJson(res, 201, { room: enrichRoom(room) });
  }, { auth: true });

  router.get('/api/rooms/:code', (req, res) => {
    const code = String(req.params.code).trim().toLowerCase();
    let room = store.state.rooms.find((r) => r.code === code);

    // Allow ad-hoc room codes typed directly by user
    if (!room) {
      room = {
        id: generateId('rm'),
        code,
        name: `Session ${code.toUpperCase()}`,
        topic: 'Instant collaborative room',
        hostId: req.user.id,
        encryptedDefault: true,
        createdAt: new Date().toISOString()
      };
      store.state.rooms.unshift(room);
      store.save();
    }

    return sendJson(res, 200, { room: enrichRoom(room) });
  }, { auth: true });
}

module.exports = { registerApiRoutes };
