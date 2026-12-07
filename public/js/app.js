/**
 * StudioRoom — Real-Time WebRTC, Screen Share, Collaborative Whiteboard & E2EE Client
 * Built with pure Vanilla HTML5, CSS3, WebRTC, Canvas 2D, and Web Crypto API (AES-256-GCM).
 * Zero external libraries or CDNs required.
 */

const TOKEN_KEY = 'studioroom_auth_token';

const ICE_CONFIG = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' }
  ]
};

const state = {
  token: localStorage.getItem(TOKEN_KEY) || null,
  currentUser: null,
  authMode: 'login',
  rooms: [],
  activeRoom: null,
  selfPeerId: null,
  ws: null,

  // Media streams & states
  localStream: null,
  screenStream: null,
  hasCameraHardware: false,
  mediaState: {
    audio: true,
    video: true,
    screen: false,
    handRaised: false
  },

  // peerId -> { pc, user, mediaState, stream }
  peers: new Map(),

  // Whiteboard state
  wb: {
    tool: 'pen',
    color: '#1E201D',
    size: 4,
    drawing: false,
    startX: 0,
    startY: 0,
    snapshot: null
  },

  // Files & Timer
  sharedFilesCount: 0,
  callStartedAt: null,
  timerInterval: null
};

/* ==========================================================================
   General Helpers & REST API
   ========================================================================== */

function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getInitials(name) {
  if (!name) return '?';
  const parts = String(name).trim().split(/\s+/);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function formatBytes(bytes) {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

let toastTimer = null;
function showToast(message) {
  const el = document.getElementById('toast');
  el.textContent = message;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 2800);
}

async function api(endpoint, options = {}) {
  const headers = {
    'Content-Type': 'application/json',
    ...(options.headers || {})
  };
  if (state.token) {
    headers.Authorization = `Bearer ${state.token}`;
  }
  const res = await fetch(endpoint, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Request failed.');
  return data;
}

/* ==========================================================================
   End-to-End Encryption (Web Crypto PBKDF2 + AES-256-GCM)
   ========================================================================== */

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToUint8Array(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function deriveRoomAesKey(passphrase, roomCode) {
  const enc = new TextEncoder();
  const baseKey = await window.crypto.subtle.importKey(
    'raw',
    enc.encode(passphrase),
    { name: 'PBKDF2' },
    false,
    ['deriveKey']
  );

  return window.crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: enc.encode(`studioroom-salt:${roomCode}`),
      iterations: 60000,
      hash: 'SHA-256'
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

async function encryptBytes(plainUint8, passphrase, roomCode) {
  if (!window.crypto || !window.crypto.subtle || !passphrase) {
    return { encrypted: false, payload: arrayBufferToBase64(plainUint8), iv: null };
  }
  const key = await deriveRoomAesKey(passphrase, roomCode);
  const iv = window.crypto.getRandomValues(new Uint8Array(12));
  const cipherBuf = await window.crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plainUint8);
  return {
    encrypted: true,
    iv: arrayBufferToBase64(iv),
    payload: arrayBufferToBase64(cipherBuf)
  };
}

async function decryptBytes(payloadBase64, ivBase64, passphrase, roomCode) {
  const cipherBytes = base64ToUint8Array(payloadBase64);
  if (!ivBase64) return cipherBytes;
  if (!window.crypto || !window.crypto.subtle || !passphrase) {
    throw new Error('Missing passphrase for encrypted payload');
  }
  const key = await deriveRoomAesKey(passphrase, roomCode);
  const iv = base64ToUint8Array(ivBase64);
  const plainBuf = await window.crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, cipherBytes);
  return new Uint8Array(plainBuf);
}

/* ==========================================================================
   Navigation: Auth -> Lobby -> Studio
   ========================================================================== */

async function bootstrap() {
  if (!state.token) {
    showAuthView();
    return;
  }
  try {
    const me = await api('/api/auth/me');
    state.currentUser = me.user;
    await showLobbyView();
  } catch (_err) {
    localStorage.removeItem(TOKEN_KEY);
    state.token = null;
    state.currentUser = null;
    showAuthView();
  }
}

function showAuthView() {
  document.getElementById('lobbyView').classList.add('hidden');
  document.getElementById('studioView').classList.add('hidden');
  document.getElementById('authView').classList.remove('hidden');
}

async function showLobbyView() {
  document.getElementById('authView').classList.add('hidden');
  document.getElementById('studioView').classList.add('hidden');
  document.getElementById('lobbyView').classList.remove('hidden');

  const u = state.currentUser;
  document.getElementById('lobbyUserBar').innerHTML = `
    <span>Signed in as <strong>${escapeHtml(u.displayName)}</strong> (@${escapeHtml(u.username)})</span>
    <button type="button" class="btn btn-quiet btn-sm" id="lobbyLogoutBtn">Sign out</button>
  `;
  document.getElementById('lobbyLogoutBtn').addEventListener('click', () => {
    localStorage.removeItem(TOKEN_KEY);
    state.token = null;
    state.currentUser = null;
    showAuthView();
  });

  await loadRoomsDirectory();
}

async function loadRoomsDirectory() {
  const listEl = document.getElementById('roomsList');
  try {
    const data = await api('/api/rooms');
    state.rooms = data.rooms || [];
    if (!state.rooms.length) {
      listEl.innerHTML = '<div class="surface-card"><p class="muted-text">No rooms scheduled yet. Create one on the left!</p></div>';
      return;
    }

    listEl.innerHTML = state.rooms
      .map(
        (r) => `
        <div class="room-card">
          <div class="room-card-meta">
            <h3>${escapeHtml(r.name)}</h3>
            ${r.topic ? `<p>${escapeHtml(r.topic)}</p>` : ''}
            <div class="room-tags">
              <span class="code-chip">${escapeHtml(r.code)}</span>
              <span>Host: ${escapeHtml(r.host ? r.host.displayName : 'Member')}</span>
              ${
                r.activeParticipants > 0
                  ? `<span class="live-dot">&#9679; ${r.activeParticipants} active now</span>`
                  : `<span>Idle</span>`
              }
            </div>
          </div>
          <button type="button" class="btn btn-primary btn-sm join-listed-btn" data-code="${escapeHtml(r.code)}">Join Room</button>
        </div>
      `
      )
      .join('');

    listEl.querySelectorAll('.join-listed-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const passphrase = document.getElementById('joinPassphraseInput').value;
        enterStudioRoom(btn.dataset.code, passphrase);
      });
    });
  } catch (err) {
    listEl.innerHTML = `<p class="muted-text">${escapeHtml(err.message)}</p>`;
  }
}

/* ==========================================================================
   Studio Room Entry, Local Camera/Mic & Graceful Fallback
   ========================================================================== */

async function enterStudioRoom(roomCode, passphrase = '') {
  try {
    const res = await api(`/api/rooms/${encodeURIComponent(roomCode)}`);
    state.activeRoom = res.room;
  } catch (err) {
    showToast(err.message);
    return;
  }

  document.getElementById('lobbyView').classList.add('hidden');
  document.getElementById('studioView').classList.remove('hidden');

  document.getElementById('studioRoomName').textContent = state.activeRoom.name;
  document.getElementById('studioRoomCode').textContent = state.activeRoom.code;
  document.getElementById('roomSecretInput').value = passphrase;
  updateEncryptionIndicator();

  // Reset collaboration panes
  document.getElementById('chatMessagesList').innerHTML = `
    <div class="system-note">
      Joined room <strong>${escapeHtml(state.activeRoom.code)}</strong>. End-to-end AES-256-GCM encryption is active whenever a Room AES Key is set above.
    </div>
  `;
  document.getElementById('sharedFilesList').innerHTML =
    '<p class="empty-pane-hint">No files shared in this session yet.</p>';
  state.sharedFilesCount = 0;
  document.getElementById('filesTabCount').textContent = '0';

  clearWhiteboardCanvasOnly();
  resizeWhiteboardCanvas();

  // Acquire local camera/microphone (gracefully handles headless browsers or denied permissions)
  await acquireLocalMedia();

  // Start call timer
  state.callStartedAt = Date.now();
  clearInterval(state.timerInterval);
  state.timerInterval = setInterval(updateCallTimer, 1000);
  updateCallTimer();

  // Connect signaling WebSocket & join room
  connectSignalingAndJoin(state.activeRoom.code);
}

async function acquireLocalMedia() {
  const videoEl = document.getElementById('localVideo');
  const fallbackEl = document.getElementById('localAvatarFallback');
  const u = state.currentUser;

  document.getElementById('localTileName').textContent = `${u.displayName} (You)`;
  fallbackEl.innerHTML = `
    <div class="avatar-monogram" style="background:${escapeHtml(u.avatarColor)}">${escapeHtml(getInitials(u.displayName))}</div>
    <span class="avatar-caption">Camera Off / Audio Mode</span>
  `;

  if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: true
      });
      state.localStream = stream;
      state.hasCameraHardware = true;
      state.mediaState.audio = true;
      state.mediaState.video = true;
      videoEl.srcObject = stream;
      fallbackEl.classList.add('hidden');
      syncLocalDockButtons();
      return;
    } catch (_camErr) {
      // Try audio-only fallback
      try {
        const audioOnly = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
        state.localStream = audioOnly;
        state.hasCameraHardware = false;
        state.mediaState.audio = true;
        state.mediaState.video = false;
        videoEl.srcObject = null;
        fallbackEl.classList.remove('hidden');
        syncLocalDockButtons();
        return;
      } catch (_audErr) {
        // Proceed in no-device / spectator collaboration mode
      }
    }
  }

  state.localStream = null;
  state.hasCameraHardware = false;
  state.mediaState.audio = false;
  state.mediaState.video = false;
  videoEl.srcObject = null;
  fallbackEl.classList.remove('hidden');
  syncLocalDockButtons();
}

function updateCallTimer() {
  if (!state.callStartedAt) return;
  const elapsed = Math.floor((Date.now() - state.callStartedAt) / 1000);
  const mins = String(Math.floor(elapsed / 60)).padStart(2, '0');
  const secs = String(elapsed % 60).padStart(2, '0');
  document.getElementById('callTimer').textContent = `${mins}:${secs}`;
}

function updateEncryptionIndicator() {
  const secret = document.getElementById('roomSecretInput').value.trim();
  const badge = document.getElementById('encryptionStatusBadge');
  if (secret && window.crypto && window.crypto.subtle) {
    badge.innerHTML = '&#128274; E2EE AES-256-GCM Active';
    badge.style.color = '#7CC8A2';
  } else {
    badge.innerHTML = '&#9888; Standard Transport (Set Room Key for E2EE)';
    badge.style.color = '#E2B467';
  }
}

/* ==========================================================================
   WebSocket Signaling & Multi-User WebRTC Mesh
   ========================================================================== */

function connectSignalingAndJoin(roomCode) {
  if (state.ws) {
    try { state.ws.close(); } catch (_e) {}
  }

  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const url = `${proto}//${window.location.host}/ws?token=${encodeURIComponent(state.token)}`;
  const ws = new WebSocket(url);
  state.ws = ws;

  ws.addEventListener('open', () => {
    wsSend({
      type: 'join_room',
      roomCode,
      mediaState: state.mediaState
    });
  });

  ws.addEventListener('message', async (ev) => {
    try {
      const msg = JSON.parse(ev.data);
      await handleSignalingMessage(msg);
    } catch (_err) {
      // Ignore malformed frames
    }
  });

  ws.addEventListener('close', () => {
    if (state.activeRoom) {
      showToast('Connection closed.');
    }
  });
}

function wsSend(payload) {
  if (state.ws && state.ws.readyState === WebSocket.OPEN) {
    state.ws.send(JSON.stringify(payload));
  }
}

async function handleSignalingMessage(msg) {
  switch (msg.type) {
    case 'room_joined': {
      state.selfPeerId = msg.selfPeerId;

      // Replay saved whiteboard strokes for late-joining participant
      clearWhiteboardCanvasOnly();
      (msg.boardHistory || []).forEach((stroke) => drawStrokeOnCanvas(stroke));

      // Register existing peers (they will send WebRTC offers to us upon receiving peer_joined)
      (msg.peers || []).forEach((p) => {
        ensurePeerEntry(p.peerId, p.user, p.mediaState);
      });
      renderParticipantsCountAndRoster();
      break;
    }

    case 'peer_joined': {
      const { peerId, user, mediaState } = msg.peer;
      const entry = ensurePeerEntry(peerId, user, mediaState);
      renderParticipantsCountAndRoster();
      showToast(`${user.displayName} joined the room`);

      // Existing participants initiate WebRTC SDP offer to the newly joined peer
      await initiateWebRtcOffer(peerId, entry);
      break;
    }

    case 'webrtc_signal': {
      await handleIncomingWebRtcSignal(msg.fromPeerId, msg.fromUser, msg.signalData);
      break;
    }

    case 'peer_media_state': {
      const entry = state.peers.get(msg.peerId);
      if (entry) {
        entry.mediaState = msg.mediaState;
        updateRemoteTileIndicators(msg.peerId, entry);
        renderParticipantsCountAndRoster();
      }
      break;
    }

    case 'peer_left': {
      removePeer(msg.peerId);
      renderParticipantsCountAndRoster();
      if (msg.user) showToast(`${msg.user.displayName} left the room`);
      break;
    }

    case 'chat_message': {
      await receiveChatMessage(msg);
      break;
    }

    case 'file_share': {
      await receiveSharedFile(msg);
      break;
    }

    case 'whiteboard_draw': {
      if (msg.stroke) drawStrokeOnCanvas(msg.stroke);
      break;
    }

    case 'whiteboard_clear': {
      clearWhiteboardCanvasOnly();
      if (msg.actorName) showToast(`Whiteboard cleared by ${msg.actorName}`);
      break;
    }

    default:
      break;
  }
}

function ensurePeerEntry(peerId, user, mediaState) {
  if (state.peers.has(peerId)) {
    const existing = state.peers.get(peerId);
    if (user) existing.user = user;
    if (mediaState) existing.mediaState = mediaState;
    return existing;
  }

  const pc = new RTCPeerConnection(ICE_CONFIG);
  const remoteStream = new MediaStream();

  const activeOutbound = state.screenStream || state.localStream;
  if (activeOutbound) {
    activeOutbound.getTracks().forEach((track) => {
      pc.addTrack(track, activeOutbound);
    });
  }

  pc.onicecandidate = (event) => {
    if (event.candidate) {
      wsSend({
        type: 'webrtc_signal',
        targetPeerId: peerId,
        signalData: { candidate: event.candidate }
      });
    }
  };

  pc.ontrack = (event) => {
    event.streams[0]?.getTracks().forEach((t) => remoteStream.addTrack(t));
    const videoEl = document.getElementById(`video-${peerId}`);
    if (videoEl && videoEl.srcObject !== remoteStream) {
      videoEl.srcObject = remoteStream;
    }
    updateRemoteTileIndicators(peerId, state.peers.get(peerId));
  };

  const entry = {
    peerId,
    pc,
    user: user || { displayName: 'Participant', avatarColor: '#35526E' },
    mediaState: mediaState || { audio: false, video: false, screen: false, handRaised: false },
    stream: remoteStream
  };

  state.peers.set(peerId, entry);
  mountRemoteVideoTile(peerId, entry);
  return entry;
}

async function initiateWebRtcOffer(peerId, entry) {
  try {
    const offer = await entry.pc.createOffer({
      offerToReceiveAudio: true,
      offerToReceiveVideo: true
    });
    await entry.pc.setLocalDescription(offer);
    wsSend({
      type: 'webrtc_signal',
      targetPeerId: peerId,
      signalData: { sdp: entry.pc.localDescription }
    });
  } catch (_err) {
    // Signaling negotiation error
  }
}

async function handleIncomingWebRtcSignal(fromPeerId, fromUser, signalData) {
  const entry = ensurePeerEntry(fromPeerId, fromUser, null);
  const pc = entry.pc;

  try {
    if (signalData.sdp) {
      await pc.setRemoteDescription(new RTCSessionDescription(signalData.sdp));
      if (signalData.sdp.type === 'offer') {
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        wsSend({
          type: 'webrtc_signal',
          targetPeerId: fromPeerId,
          signalData: { sdp: pc.localDescription }
        });
      }
    } else if (signalData.candidate) {
      await pc.addIceCandidate(new RTCIceCandidate(signalData.candidate));
    }
  } catch (_err) {
    // Ignore benign ICE race conditions
  }
}

function mountRemoteVideoTile(peerId, entry) {
  if (document.getElementById(`tile-${peerId}`)) return;
  const grid = document.getElementById('videoGrid');
  const tile = document.createElement('div');
  tile.className = 'video-tile';
  tile.id = `tile-${peerId}`;

  tile.innerHTML = `
    <video id="video-${escapeHtml(peerId)}" autoplay playsinline></video>
    <div class="avatar-fallback" id="fallback-${escapeHtml(peerId)}">
      <div class="avatar-monogram" style="background:${escapeHtml(entry.user.avatarColor || '#35526E')}">
        ${escapeHtml(getInitials(entry.user.displayName))}
      </div>
      <span class="avatar-caption">Camera Off</span>
    </div>
    <div class="tile-overlay">
      <span class="tile-name">${escapeHtml(entry.user.displayName)}</span>
      <div class="tile-badges">
        <span class="tile-badge hidden" id="screen-${escapeHtml(peerId)}">Screen</span>
        <span class="tile-badge muted-mic hidden" id="mic-${escapeHtml(peerId)}">Muted</span>
        <span class="tile-badge hand-up hidden" id="hand-${escapeHtml(peerId)}">&#9995;</span>
      </div>
    </div>
  `;

  grid.appendChild(tile);
  updateRemoteTileIndicators(peerId, entry);
}

function updateRemoteTileIndicators(peerId, entry) {
  if (!entry) return;
  const ms = entry.mediaState || {};
  const fallback = document.getElementById(`fallback-${peerId}`);
  const micBadge = document.getElementById(`mic-${peerId}`);
  const screenBadge = document.getElementById(`screen-${peerId}`);
  const handBadge = document.getElementById(`hand-${peerId}`);

  if (fallback) {
    const showVideo = Boolean(ms.video || ms.screen);
    fallback.classList.toggle('hidden', showVideo);
  }
  if (micBadge) micBadge.classList.toggle('hidden', Boolean(ms.audio));
  if (screenBadge) screenBadge.classList.toggle('hidden', !ms.screen);
  if (handBadge) handBadge.classList.toggle('hidden', !ms.handRaised);
}

function removePeer(peerId) {
  const entry = state.peers.get(peerId);
  if (entry) {
    try { entry.pc.close(); } catch (_e) {}
    state.peers.delete(peerId);
  }
  const tile = document.getElementById(`tile-${peerId}`);
  if (tile) tile.remove();
}

function renderParticipantsCountAndRoster() {
  const total = 1 + state.peers.size;
  document.getElementById('participantCounter').textContent =
    total === 1 ? '1 in room' : `${total} in room`;

  const roster = document.getElementById('peopleRosterList');
  const u = state.currentUser;
  if (!u) return;

  const items = [
    {
      name: `${u.displayName} (You)`,
      role: u.title || 'Host / Participant',
      color: u.avatarColor,
      ms: state.mediaState
    },
    ...Array.from(state.peers.values()).map((p) => ({
      name: p.user.displayName,
      role: p.user.title || 'Participant',
      color: p.user.avatarColor || '#35526E',
      ms: p.mediaState
    }))
  ];

  roster.innerHTML = items
    .map(
      (item) => `
      <div class="person-row">
        <div class="person-left">
          <span class="person-dot" style="background:${escapeHtml(item.color)}">${escapeHtml(getInitials(item.name))}</span>
          <div>
            <strong style="font-size:0.83rem;display:block;">${escapeHtml(item.name)}</strong>
            <span class="muted-small">${escapeHtml(item.role)}</span>
          </div>
        </div>
        <span class="muted-small">
          ${item.ms.handRaised ? '&#9995; ' : ''}
          ${item.ms.screen ? 'Screen ' : ''}
          ${item.ms.audio ? 'Mic On' : 'Muted'}
        </span>
      </div>
    `
    )
    .join('');
}

/* ==========================================================================
   Media Controls: Mic, Cam, Screen Sharing, Hand Raise & Leave
   ========================================================================== */

function syncLocalDockButtons() {
  const micBtn = document.getElementById('toggleMicBtn');
  const camBtn = document.getElementById('toggleCamBtn');
  const screenBtn = document.getElementById('toggleScreenBtn');
  const handBtn = document.getElementById('toggleHandBtn');

  document.getElementById('micBtnLabel').textContent = state.mediaState.audio ? 'Mic On' : 'Mic Muted';
  micBtn.classList.toggle('active', state.mediaState.audio);
  micBtn.classList.toggle('muted-state', !state.mediaState.audio);
  document.getElementById('localMicMutedBadge').classList.toggle('hidden', state.mediaState.audio);

  document.getElementById('camBtnLabel').textContent = state.mediaState.video ? 'Cam On' : 'Cam Off';
  camBtn.classList.toggle('active', state.mediaState.video);
  camBtn.classList.toggle('muted-state', !state.mediaState.video);

  document.getElementById('screenBtnLabel').textContent = state.mediaState.screen ? 'Stop Share' : 'Share Screen';
  screenBtn.classList.toggle('active', state.mediaState.screen);
  document.getElementById('localScreenBadge').classList.toggle('hidden', !state.mediaState.screen);

  document.getElementById('handBtnLabel').textContent = state.mediaState.handRaised ? 'Lower Hand' : 'Raise Hand';
  handBtn.classList.toggle('active', state.mediaState.handRaised);
  document.getElementById('localHandBadge').classList.toggle('hidden', !state.mediaState.handRaised);

  const showVideo = state.mediaState.video || state.mediaState.screen;
  document.getElementById('localAvatarFallback').classList.toggle('hidden', showVideo);

  renderParticipantsCountAndRoster();
}

function broadcastMediaState() {
  syncLocalDockButtons();
  wsSend({ type: 'media_state', mediaState: state.mediaState });
}

function replaceOutgoingVideoTrack(newVideoTrack) {
  for (const entry of state.peers.values()) {
    const sender = entry.pc.getSenders().find((s) => s.track && s.track.kind === 'video');
    if (sender && newVideoTrack) {
      sender.replaceTrack(newVideoTrack).catch(() => {});
    } else if (newVideoTrack && state.localStream) {
      entry.pc.addTrack(newVideoTrack, state.screenStream || state.localStream);
      initiateWebRtcOffer(entry.peerId, entry);
    }
  }
}

async function toggleScreenShare() {
  if (state.mediaState.screen) {
    stopScreenShare();
    return;
  }

  if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
    showToast('Screen sharing is not supported in this browser.');
    return;
  }

  try {
    const displayStream = await navigator.mediaDevices.getDisplayMedia({ video: true });
    state.screenStream = displayStream;
    state.mediaState.screen = true;

    const screenTrack = displayStream.getVideoTracks()[0];
    document.getElementById('localVideo').srcObject = displayStream;
    replaceOutgoingVideoTrack(screenTrack);

    screenTrack.onended = () => {
      stopScreenShare();
    };

    broadcastMediaState();
    showToast('Screen sharing started.');
  } catch (_err) {
    showToast('Screen share cancelled.');
  }
}

function stopScreenShare() {
  if (state.screenStream) {
    state.screenStream.getTracks().forEach((t) => t.stop());
    state.screenStream = null;
  }
  state.mediaState.screen = false;

  const localVid = document.getElementById('localVideo');
  if (state.localStream && state.hasCameraHardware) {
    localVid.srcObject = state.localStream;
    const camTrack = state.localStream.getVideoTracks()[0];
    if (camTrack) replaceOutgoingVideoTrack(camTrack);
  } else {
    localVid.srcObject = null;
  }

  broadcastMediaState();
}

function leaveStudioRoom() {
  wsSend({ type: 'leave_room' });
  if (state.ws) {
    try { state.ws.close(); } catch (_e) {}
    state.ws = null;
  }

  for (const peerId of Array.from(state.peers.keys())) {
    removePeer(peerId);
  }

  if (state.screenStream) {
    state.screenStream.getTracks().forEach((t) => t.stop());
    state.screenStream = null;
  }
  if (state.localStream) {
    state.localStream.getTracks().forEach((t) => t.stop());
    state.localStream = null;
  }

  clearInterval(state.timerInterval);
  state.activeRoom = null;
  state.mediaState.screen = false;
  state.mediaState.handRaised = false;

  showLobbyView();
}

/* ==========================================================================
   Collaborative Live HTML5 Whiteboard
   ========================================================================== */

function resizeWhiteboardCanvas() {
  // Keep internal 1280x760 coordinate space so normalized coordinates match across screen sizes
}

function getNormalizedPoint(canvas, clientX, clientY) {
  const rect = canvas.getBoundingClientRect();
  return {
    x: Number(((clientX - rect.left) / rect.width).toFixed(4)),
    y: Number(((clientY - rect.top) / rect.height).toFixed(4))
  };
}

function drawStrokeOnCanvas(stroke) {
  const canvas = document.getElementById('whiteboardCanvas');
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = stroke.tool === 'eraser' ? '#FAF8F3' : stroke.color;
  ctx.lineWidth = stroke.tool === 'eraser' ? stroke.size * 4 : stroke.size;

  const x0 = stroke.x0 * w;
  const y0 = stroke.y0 * h;
  const x1 = stroke.x1 * w;
  const y1 = stroke.y1 * h;

  ctx.beginPath();
  if (stroke.tool === 'rect') {
    ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
  } else {
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();
  }
  ctx.restore();
}

function clearWhiteboardCanvasOnly() {
  const canvas = document.getElementById('whiteboardCanvas');
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
}

function bindWhiteboardEvents() {
  const canvas = document.getElementById('whiteboardCanvas');
  const ctx = canvas.getContext('2d');

  const startDraw = (clientX, clientY) => {
    const pt = getNormalizedPoint(canvas, clientX, clientY);
    state.wb.drawing = true;
    state.wb.startX = pt.x;
    state.wb.startY = pt.y;
    if (state.wb.tool === 'line' || state.wb.tool === 'rect') {
      state.wb.snapshot = ctx.getImageData(0, 0, canvas.width, canvas.height);
    }
  };

  const moveDraw = (clientX, clientY) => {
    if (!state.wb.drawing) return;
    const pt = getNormalizedPoint(canvas, clientX, clientY);

    if (state.wb.tool === 'pen' || state.wb.tool === 'eraser') {
      const stroke = {
        tool: state.wb.tool,
        color: state.wb.color,
        size: state.wb.size,
        x0: state.wb.startX,
        y0: state.wb.startY,
        x1: pt.x,
        y1: pt.y
      };
      drawStrokeOnCanvas(stroke);
      wsSend({ type: 'whiteboard_draw', stroke });
      state.wb.startX = pt.x;
      state.wb.startY = pt.y;
    } else if (state.wb.snapshot) {
      ctx.putImageData(state.wb.snapshot, 0, 0);
      drawStrokeOnCanvas({
        tool: state.wb.tool,
        color: state.wb.color,
        size: state.wb.size,
        x0: state.wb.startX,
        y0: state.wb.startY,
        x1: pt.x,
        y1: pt.y
      });
    }
  };

  const endDraw = (clientX, clientY) => {
    if (!state.wb.drawing) return;
    state.wb.drawing = false;

    if ((state.wb.tool === 'line' || state.wb.tool === 'rect') && clientX !== undefined) {
      const pt = getNormalizedPoint(canvas, clientX, clientY);
      if (state.wb.snapshot) ctx.putImageData(state.wb.snapshot, 0, 0);
      const stroke = {
        tool: state.wb.tool,
        color: state.wb.color,
        size: state.wb.size,
        x0: state.wb.startX,
        y0: state.wb.startY,
        x1: pt.x,
        y1: pt.y
      };
      drawStrokeOnCanvas(stroke);
      wsSend({ type: 'whiteboard_draw', stroke });
      state.wb.snapshot = null;
    }
  };

  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    startDraw(e.clientX, e.clientY);
  });

  canvas.addEventListener('pointermove', (e) => {
    moveDraw(e.clientX, e.clientY);
  });

  canvas.addEventListener('pointerup', (e) => {
    endDraw(e.clientX, e.clientY);
  });

  // Toolbar controls
  document.querySelectorAll('.wb-tool').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.wb.tool = btn.dataset.tool;
      document.querySelectorAll('.wb-tool').forEach((b) => b.classList.toggle('active', b === btn));
    });
  });

  document.querySelectorAll('.wb-swatch').forEach((swatch) => {
    swatch.addEventListener('click', () => {
      state.wb.color = swatch.dataset.color;
      document.querySelectorAll('.wb-swatch').forEach((s) => s.classList.toggle('active', s === swatch));
      if (state.wb.tool === 'eraser') {
        state.wb.tool = 'pen';
        document.querySelectorAll('.wb-tool').forEach((b) =>
          b.classList.toggle('active', b.dataset.tool === 'pen')
        );
      }
    });
  });

  document.getElementById('wbSizeSelect').addEventListener('change', (e) => {
    state.wb.size = Number(e.target.value) || 4;
  });

  document.getElementById('wbClearBtn').addEventListener('click', () => {
    clearWhiteboardCanvasOnly();
    wsSend({ type: 'whiteboard_clear' });
  });

  document.getElementById('wbDownloadBtn').addEventListener('click', () => {
    const exportCanvas = document.createElement('canvas');
    exportCanvas.width = canvas.width;
    exportCanvas.height = canvas.height;
    const ectx = exportCanvas.getContext('2d');
    ectx.fillStyle = '#FAF8F3';
    ectx.fillRect(0, 0, exportCanvas.width, exportCanvas.height);
    ectx.drawImage(canvas, 0, 0);

    const a = document.createElement('a');
    a.href = exportCanvas.toDataURL('image/png');
    a.download = `whiteboard-${state.activeRoom ? state.activeRoom.code : 'notes'}.png`;
    a.click();
  });
}

/* ==========================================================================
   Encrypted Room Chat & Encrypted File Sharing
   ========================================================================== */

async function sendEncryptedChatMessage(plainText) {
  if (!state.activeRoom) return;
  const passphrase = document.getElementById('roomSecretInput').value.trim();
  const bytes = new TextEncoder().encode(plainText);
  const encResult = await encryptBytes(bytes, passphrase, state.activeRoom.code);

  if (encResult.encrypted) {
    wsSend({
      type: 'chat_message',
      encrypted: true,
      iv: encResult.iv,
      ciphertext: encResult.payload
    });
  } else {
    wsSend({
      type: 'chat_message',
      encrypted: false,
      text: plainText
    });
  }
}

async function receiveChatMessage(msg) {
  const list = document.getElementById('chatMessagesList');
  const isSelf = msg.senderPeerId === state.selfPeerId;
  let renderedText = '';
  let lockTag = '';

  if (msg.encrypted && msg.ciphertext) {
    const passphrase = document.getElementById('roomSecretInput').value.trim();
    try {
      const plainBytes = await decryptBytes(
        msg.ciphertext,
        msg.iv,
        passphrase,
        state.activeRoom ? state.activeRoom.code : ''
      );
      renderedText = new TextDecoder().decode(plainBytes);
      lockTag = '&#128274; AES-256';
    } catch (_err) {
      renderedText = '[Encrypted message — enter matching Room AES Key above to decrypt]';
      lockTag = '&#128272; Locked';
    }
  } else {
    renderedText = msg.text || '';
  }

  const timeStr = new Date(msg.createdAt || Date.now()).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit'
  });

  const div = document.createElement('div');
  div.className = `chat-bubble ${isSelf ? 'self' : ''}`;
  div.innerHTML = `
    <div class="chat-meta">
      <strong>${escapeHtml(msg.sender ? msg.sender.displayName : 'Participant')}${isSelf ? ' (You)' : ''}</strong>
      <span>${lockTag} &middot; ${escapeHtml(timeStr)}</span>
    </div>
    <p class="chat-text">${escapeHtml(renderedText)}</p>
  `;
  list.appendChild(div);
  list.scrollTop = list.scrollHeight;
}

async function handleFileSelection(file) {
  if (!file || !state.activeRoom) return;
  if (file.size > 2.5 * 1024 * 1024) {
    showToast('File size must be under 2.5 MB for real-time transfer.');
    return;
  }

  try {
    const arrayBuffer = await file.arrayBuffer();
    const passphrase = document.getElementById('roomSecretInput').value.trim();
    const encResult = await encryptBytes(
      new Uint8Array(arrayBuffer),
      passphrase,
      state.activeRoom.code
    );

    wsSend({
      type: 'file_share',
      fileName: file.name,
      mimeType: file.type || 'application/octet-stream',
      fileSize: file.size,
      encrypted: encResult.encrypted,
      iv: encResult.iv,
      payload: encResult.payload
    });

    showToast(`Shared "${file.name}" (${encResult.encrypted ? 'AES-256 encrypted' : 'standard'})`);
  } catch (_err) {
    showToast('Could not read or encrypt file.');
  }
}

async function receiveSharedFile(msg) {
  const container = document.getElementById('sharedFilesList');
  const hint = container.querySelector('.empty-pane-hint');
  if (hint) hint.remove();

  state.sharedFilesCount += 1;
  document.getElementById('filesTabCount').textContent = String(state.sharedFilesCount);

  const row = document.createElement('div');
  row.className = 'file-item';
  row.innerHTML = `
    <div class="file-info">
      <strong title="${escapeHtml(msg.fileName)}">${escapeHtml(msg.fileName)}</strong>
      <span>${escapeHtml(formatBytes(msg.fileSize))} &middot; by ${escapeHtml(msg.sender ? msg.sender.displayName : 'Member')} ${msg.encrypted ? '&#128274;' : ''}</span>
    </div>
    <button type="button" class="btn btn-primary btn-sm">Download</button>
  `;

  row.querySelector('button').addEventListener('click', async () => {
    try {
      const passphrase = document.getElementById('roomSecretInput').value.trim();
      const bytes = msg.encrypted
        ? await decryptBytes(
            msg.payload,
            msg.iv,
            passphrase,
            state.activeRoom ? state.activeRoom.code : ''
          )
        : base64ToUint8Array(msg.payload);

      const blob = new Blob([bytes], { type: msg.mimeType || 'application/octet-stream' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = msg.fileName || 'shared-file';
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (_err) {
      showToast('Decryption failed: check Room AES Key in the Chat tab!');
    }
  });

  container.prepend(row);
}

/* ==========================================================================
   Stage Mode & UI Event Wiring
   ========================================================================== */

function setStageMode(mode) {
  const stage = document.getElementById('stageArea');
  const board = document.getElementById('whiteboardPanel');

  stage.className = `stage-area mode-${mode}`;
  board.classList.toggle('hidden', mode === 'grid');

  document.querySelectorAll('.stage-mode-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.stage === mode);
  });

  document.getElementById('toggleBoardQuickBtn').classList.toggle('active', mode !== 'grid');
}

function bindEvents() {
  bindWhiteboardEvents();

  // Auth Tabs
  document.querySelectorAll('[data-auth-tab]').forEach((tab) => {
    tab.addEventListener('click', () => {
      state.authMode = tab.dataset.authTab;
      document.querySelectorAll('[data-auth-tab]').forEach((t) => t.classList.toggle('active', t === tab));
      const isReg = state.authMode === 'register';
      document.getElementById('regNameGroup').classList.toggle('hidden', !isReg);
      document.getElementById('regMetaGroup').classList.toggle('hidden', !isReg);
      document.getElementById('authIdLabel').textContent = isReg ? 'Email Address' : 'Username or Email';
      document.getElementById('authIdentifier').placeholder = isReg
        ? 'pranav@example.com'
        : 'arjun_patel or arjun@example.com';
      document.getElementById('authSubmitBtn').textContent = isReg
        ? 'Create Account & Continue'
        : 'Continue to Lobby';
      document.getElementById('authError').classList.add('hidden');
    });
  });

  // Auth Form Submit
  document.getElementById('authForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('authError');
    errEl.classList.add('hidden');

    const identifier = document.getElementById('authIdentifier').value.trim();
    const password = document.getElementById('authPassword').value;

    try {
      let data;
      if (state.authMode === 'register') {
        data = await api('/api/auth/register', {
          method: 'POST',
          body: JSON.stringify({
            displayName: document.getElementById('regDisplayName').value.trim(),
            username: document.getElementById('regUsername').value.trim(),
            title: document.getElementById('regTitle').value.trim(),
            email: identifier,
            password
          })
        });
      } else {
        data = await api('/api/auth/login', {
          method: 'POST',
          body: JSON.stringify({ identifier, password })
        });
      }

      state.token = data.token;
      state.currentUser = data.user;
      localStorage.setItem(TOKEN_KEY, data.token);
      document.getElementById('authForm').reset();
      await showLobbyView();
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('hidden');
    }
  });

  // Demo quick sign-in
  document.querySelectorAll('.demo-card').forEach((card) => {
    card.addEventListener('click', async () => {
      try {
        const data = await api('/api/auth/login', {
          method: 'POST',
          body: JSON.stringify({ identifier: card.dataset.demo, password: 'password123' })
        });
        state.token = data.token;
        state.currentUser = data.user;
        localStorage.setItem(TOKEN_KEY, data.token);
        await showLobbyView();
        showToast(`Signed in as ${data.user.displayName}`);
      } catch (err) {
        showToast(err.message);
      }
    });
  });

  // Lobby: Quick Join & Create Room
  document.getElementById('quickJoinForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const code = document.getElementById('joinRoomCodeInput').value.trim();
    const passphrase = document.getElementById('joinPassphraseInput').value;
    if (code) enterStudioRoom(code, passphrase);
  });

  document.getElementById('createRoomForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const data = await api('/api/rooms', {
        method: 'POST',
        body: JSON.stringify({
          name: document.getElementById('newRoomName').value.trim(),
          topic: document.getElementById('newRoomTopic').value.trim()
        })
      });
      document.getElementById('createRoomForm').reset();
      const passphrase = document.getElementById('joinPassphraseInput').value;
      await enterStudioRoom(data.room.code, passphrase);
    } catch (err) {
      showToast(err.message);
    }
  });

  document.getElementById('refreshRoomsBtn').addEventListener('click', loadRoomsDirectory);

  // Studio Topbar: Stage Mode Switcher & Copy Code
  document.querySelectorAll('.stage-mode-btn').forEach((btn) => {
    btn.addEventListener('click', () => setStageMode(btn.dataset.stage));
  });

  document.getElementById('copyRoomCodeBtn').addEventListener('click', () => {
    if (!state.activeRoom) return;
    navigator.clipboard?.writeText(state.activeRoom.code).catch(() => {});
    showToast(`Copied room code: ${state.activeRoom.code}`);
  });

  // Right Collaboration Sidebar Tabs
  document.querySelectorAll('.collab-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      const target = tab.dataset.sideTab;
      document.querySelectorAll('.collab-tab').forEach((t) => t.classList.toggle('active', t === tab));
      ['chat', 'files', 'people'].forEach((name) => {
        document.getElementById(`pane-${name}`).classList.toggle('hidden', name !== target);
      });
    });
  });

  document.getElementById('roomSecretInput').addEventListener('input', updateEncryptionIndicator);

  // Chat Form
  document.getElementById('chatForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = document.getElementById('chatInput');
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    await sendEncryptedChatMessage(text);
  });

  // File Share Input
  document.getElementById('fileShareInput').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (file) await handleFileSelection(file);
  });

  // Bottom Studio Dock Controls
  document.getElementById('toggleMicBtn').addEventListener('click', () => {
    state.mediaState.audio = !state.mediaState.audio;
    if (state.localStream) {
      state.localStream.getAudioTracks().forEach((t) => {
        t.enabled = state.mediaState.audio;
      });
    }
    broadcastMediaState();
  });

  document.getElementById('toggleCamBtn').addEventListener('click', () => {
    if (!state.hasCameraHardware && !state.mediaState.video) {
      showToast('No camera detected — sharing audio/whiteboard mode.');
      return;
    }
    state.mediaState.video = !state.mediaState.video;
    if (state.localStream) {
      state.localStream.getVideoTracks().forEach((t) => {
        t.enabled = state.mediaState.video;
      });
    }
    broadcastMediaState();
  });

  document.getElementById('toggleScreenBtn').addEventListener('click', toggleScreenShare);

  document.getElementById('toggleBoardQuickBtn').addEventListener('click', () => {
    const isGrid = document.getElementById('stageArea').classList.contains('mode-grid');
    setStageMode(isGrid ? 'split' : 'grid');
  });

  document.getElementById('toggleHandBtn').addEventListener('click', () => {
    state.mediaState.handRaised = !state.mediaState.handRaised;
    broadcastMediaState();
  });

  document.getElementById('toggleSidebarBtn').addEventListener('click', () => {
    document.getElementById('collabSidebar').classList.toggle('hidden');
  });

  document.getElementById('leaveRoomBtn').addEventListener('click', leaveStudioRoom);
}

document.addEventListener('DOMContentLoaded', () => {
  bindEvents();
  bootstrap();
});
