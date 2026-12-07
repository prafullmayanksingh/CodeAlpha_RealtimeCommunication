const fs = require('fs');
const path = require('path');
const { hashPassword } = require('./crypto');

const dataDir = path.join(__dirname, '..', '..', 'data');
if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}

const storePath = path.join(dataDir, 'store.json');

function buildInitialSeed() {
  const now = new Date();
  const hoursAgo = (h) => new Date(now.getTime() - h * 3600 * 1000).toISOString();
  const pwHash = hashPassword('password123');

  const users = [
    {
      id: 'usr_arjun01',
      username: 'arjun_patel',
      displayName: 'Arjun Patel',
      email: 'arjun@example.com',
      title: 'Systems Architect',
      avatarColor: '#2E5A44',
      passwordHash: pwHash,
      createdAt: hoursAgo(60)
    },
    {
      id: 'usr_riya02',
      username: 'riya_deshmukh',
      displayName: 'Riya Deshmukh',
      email: 'riya@example.com',
      title: 'Frontend Lead',
      avatarColor: '#8F4731',
      passwordHash: pwHash,
      createdAt: hoursAgo(54)
    },
    {
      id: 'usr_ishaan03',
      username: 'ishaan_verma',
      displayName: 'Ishaan Verma',
      email: 'ishaan@example.com',
      title: 'Security Engineer',
      avatarColor: '#35526E',
      passwordHash: pwHash,
      createdAt: hoursAgo(42)
    }
  ];

  const rooms = [
    {
      id: 'rm_standup01',
      code: 'eng-sync-101',
      name: 'Backend Architecture & API Sync',
      topic: 'Reviewing WebRTC signaling topology, TURN fallback, and release checklist.',
      hostId: 'usr_arjun01',
      encryptedDefault: true,
      createdAt: hoursAgo(24)
    },
    {
      id: 'rm_design02',
      code: 'ux-board-204',
      name: 'Design Critique & Wireframe Sketching',
      topic: 'Live whiteboard flow session for mobile responsive layouts.',
      hostId: 'usr_riya02',
      encryptedDefault: true,
      createdAt: hoursAgo(12)
    }
  ];

  return { users, rooms };
}

class Store {
  constructor() {
    this.state = null;
    this._load();
  }

  _load() {
    if (fs.existsSync(storePath)) {
      try {
        this.state = JSON.parse(fs.readFileSync(storePath, 'utf8'));
        return;
      } catch (_err) {
        // Recreate if corrupted
      }
    }
    this.state = buildInitialSeed();
    this.save();
  }

  save() {
    const tmp = `${storePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), 'utf8');
    fs.renameSync(tmp, storePath);
  }

  publicUser(u) {
    if (!u) return null;
    return {
      id: u.id,
      username: u.username,
      displayName: u.displayName,
      email: u.email,
      title: u.title || 'Participant',
      avatarColor: u.avatarColor,
      createdAt: u.createdAt
    };
  }
}

const store = new Store();
module.exports = { store };
