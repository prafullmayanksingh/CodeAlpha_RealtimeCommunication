# StudioRoom — Real-Time Communication & Collaboration App

A browser-based meeting room: video calls, screen sharing, a shared whiteboard, encrypted chat and encrypted file transfer — all running from a single `node server.js` with no external packages.

Built for the **CodeAlpha Full Stack Development Internship — Task 4 (Real-Time Communication App)**.

```text
Frontend     : HTML5 + CSS3 + Vanilla JavaScript (ES6+)
Media        : WebRTC (RTCPeerConnection mesh, getDisplayMedia)
Graphics     : Canvas 2D collaborative whiteboard
Encryption   : Web Crypto — PBKDF2 (60,000 iters) + AES-256-GCM
Backend      : Node.js built-in modules only (http, crypto, fs, path)
Signaling    : custom RFC 6455 WebSocket server (no socket.io)
Database     : data/store.json (auto-created, atomic writes)
Dependencies : none — zero `npm install`
```

---

## Table of Contents

1. [What's Inside](#whats-inside)
2. [Quick Start (60 seconds)](#quick-start-60-seconds)
3. [Demo Accounts & Rooms](#demo-accounts--rooms)
4. [Two-Window Test Plan (step by step)](#two-window-test-plan-step-by-step)
5. [Feature Details](#feature-details)
6. [Project Structure](#project-structure)
7. [REST API Reference](#rest-api-reference)
8. [WebSocket Signaling Protocol](#websocket-signaling-protocol)
9. [How the Encryption Works](#how-the-encryption-works)
10. [Browser Requirements & Limitations](#browser-requirements--limitations)
11. [Where Is the Data Stored?](#where-is-the-data-stored)
12. [Troubleshooting](#troubleshooting)
13. [CodeAlpha Submission Notes](#codealpha-submission-notes)

---

## What's Inside

| Area | What it does |
| :--- | :--- |
| **Video calls** | Full mesh WebRTC: every participant connects directly to every other participant. Offers, answers and trickled ICE candidates are relayed by our own WebSocket server. |
| **Camera & mic** | Mute/unmute, camera on/off, raise hand. If a device is missing or permission is denied, the tile falls back to a monogrammed avatar instead of breaking the call. |
| **Screen share** | `getDisplayMedia()` captures a screen, window or tab, and `RTCRtpSender.replaceTrack()` swaps it into the live call without re-negotiating the connection. |
| **Whiteboard** | Pen, line, rectangle, eraser, colour palette, stroke width, clear, and PNG export. The server keeps a stroke history per room, so anyone who joins late sees the existing drawing replayed. |
| **Encrypted chat** | Messages are encrypted in the sender's browser with AES-256-GCM before they are sent. The server only ever sees an IV + ciphertext blob. |
| **Encrypted files** | Share a file up to 2.5 MB; it is encrypted client-side, relayed as base64, and decrypted by every other participant for a one-click download. |
| **Auth** | Register/login with `crypto.scryptSync` salted hashing and `HMAC-SHA256` tokens. |
| **Room directory** | Public room list with names and topics, 6-character invite codes, and ad-hoc rooms created on first join. |

---

## Quick Start (60 seconds)

**Requirement:** Node.js 18 or newer (`node -v` should print `v18.x` or higher).

```bash
# 1. Open the project folder
cd CodeAlpha_RealtimeCommunication

# 2. Start the server — no npm install
node server.js
```

You will see:

```text
StudioRoom server running on http://0.0.0.0:3003
```

Open:

```text
http://localhost:3003
```

> **`0.0.0.0` is not a browser address.** It just means the server listens on all interfaces. Always open `localhost:3003`.
>
> Stop the server with `Ctrl + C`.

### ⚠️ Do NOT use VS Code "Live Server"

Live Server only serves static files. It cannot host the `/api/*` endpoints or the `/ws` WebSocket upgrade, so login and every real-time feature would fail. Use `node server.js` and open `localhost:3003`.

### Folder must be complete

`server.js` needs `src/` and `public/`. If Node reports `Cannot find module './src/lib/...'`, the ZIP was only partly extracted — re-extract the whole archive so that `server.js`, `package.json`, `src/` and `public/` sit together.

### Custom port

```bash
# Windows PowerShell
$env:PORT=4000; node server.js

# macOS / Linux
PORT=4000 node server.js
```

---

## Demo Accounts & Rooms

Three seeded members (password is the same for all):

| Username | Password | Shown as |
| :--- | :--- | :--- |
| `arjun_patel` | `password123` | Arjun Patel — backend engineer |
| `riya_deshmukh` | `password123` | Riya Deshmukh — product designer |
| `ishaan_verma` | `password123` | Ishaan Verma — frontend developer |

Two seeded rooms:

| Code | Name | Topic |
| :--- | :--- | :--- |
| `eng-sync-101` | Backend Architecture & API Sync | WebRTC signaling topology and release checklist |
| `ux-board-204` | Design Critique & Wireframe Sketching | Live whiteboard session for mobile layouts |

The demo buttons on the sign-in screen fill the form for you.

---

## Two-Window Test Plan (step by step)

You only need one laptop. Everything below was tested this way.

1. **Window 1** — `http://localhost:3003`, click **Arjun Patel**, join room `eng-sync-101`.
2. **Window 2 (incognito)** — `http://localhost:3003`, click **Riya Deshmukh**, join the same room.
   → Both tiles appear within a second or two. You should see Arjun's camera preview and Riya's monogram tile if she has no camera.
3. **Toggle mic / camera in one window** — the badge updates on the other participant's tile instantly.
4. **Click Raise Hand** — the ✋ chip appears on both sides.
5. **Share screen** from one window → the other window receives the screen track live. Stop sharing → the camera feed (or avatar) returns.
6. Switch the layout to **Video + Whiteboard**, draw a few strokes, then open a **third window** and join the room → the drawing you made is replayed from the server stroke history.
7. Type a chat message and send a file (< 2.5 MB) → both arrive and are decrypted on the receiving side.
8. Close one window → the remaining participant sees the peer disappear and their tile is removed.

For the LinkedIn video: steps 2, 5, 6 and 7 make the best 90-second demo.

---

## Feature Details

### Video grid layouts
- **Video Grid** — all participant tiles, equal size.
- **Video + Whiteboard** — tiles on the left, canvas on the right.
- **Full Whiteboard** — canvas only, for sketching sessions.

### Whiteboard tools
Pen, straight line, rectangle, eraser; 6-colour palette; 3 stroke widths; Clear (broadcast to everyone); Export PNG (saves the canvas locally).

Strokes are normalised to `0–1` coordinates before they travel, so participants with different window sizes see the same drawing in the same relative position. The server stores the last strokes per room and sends them as `boardHistory` when someone joins.

### Chat & files
- Chat and files are symmetric: both go through `encryptBytes()` / `decryptBytes()` in `public/js/app.js`.
- Files are capped at **2.5 MB** on the client, because each chunk is base64-encoded inside a single WebSocket frame; the server accepts frames up to 6 MB with fragment reassembly.
- If a participant has not entered the room passphrase, encrypted payloads display as locked (🔒) instead of garbage text.

### Presence & media state
Every join, leave, mic toggle, camera toggle and hand-raise is broadcast to the room. The roster panel and the tiles read from the same state, so the UI never drifts.

---

## Project Structure

```text
CodeAlpha_RealtimeCommunication/
├── public/
│   ├── css/
│   │   └── styles.css      # Warm sand lobby + matte olive-charcoal studio
│   ├── js/
│   │   └── app.js          # WebRTC mesh, screen share, canvas, Web Crypto E2EE
│   └── index.html          # auth, lobby, conference studio markup
├── src/
│   ├── lib/
│   │   ├── crypto.js       # scrypt hashing, HMAC tokens, room codes
│   │   ├── router.js       # REST router + static file server
│   │   ├── signaling.js    # RFC 6455 WebSocket hub + whiteboard history
│   │   └── store.js        # JSON store, atomic writes, seed users & rooms
│   └── routes/
│       └── api.js          # auth + room directory endpoints
├── data/
│   └── store.json          # created on first run (gitignored)
├── .gitignore
├── package.json            # metadata only — zero dependencies
├── README.md
└── server.js               # HTTP + WebSocket entry point
```

~3,850 lines of code across frontend and backend, no build step.

---

## REST API Reference

| Method | Endpoint | Auth | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/health` | — | Liveness check |
| `POST` | `/api/auth/register` | — | `{ username, displayName, email, password }` → `{ token, user }` |
| `POST` | `/api/auth/login` | — | `{ identifier, password }` → `{ token, user }` |
| `GET` | `/api/auth/me` | ✔ | Current user |
| `GET` | `/api/rooms` | — | Public room directory |
| `POST` | `/api/rooms` | ✔ | `{ name, topic }` → creates a room with a fresh invite code |
| `GET` | `/api/rooms/:code` | — | Room details; unknown codes are created on demand |

Quick check from a second terminal:

```bash
curl -s http://localhost:3003/api/health
curl -s http://localhost:3003/api/rooms
```

---

## WebSocket Signaling Protocol

Connect to `ws://localhost:3003/ws?token=<token>` (the frontend does this automatically once you sign in). All frames are JSON with a `type` field.

### Client → server

| Type | Payload | Purpose |
| :--- | :--- | :--- |
| `join_room` | `{ roomCode, mediaState }` | Enter a room; server replies with `room_joined` + `boardHistory` |
| `leave_room` | — | Leave the current room |
| `webrtc_signal` | `{ targetPeerId, signalData }` | Relay SDP offer/answer or ICE candidate to one peer |
| `media_state` | `{ audio, video, handRaised }` | Broadcast mic / camera / hand changes |
| `chat_message` | `{ iv, ciphertext }` | Encrypted chat relay |
| `file_share` | `{ fileName, mimeType, fileSize, iv, payload }` | Encrypted file relay (base64) |
| `whiteboard_draw` | `{ stroke }` | One stroke, appended to room history |
| `whiteboard_clear` | — | Wipe the room's stroke history |

### Server → client

| Type | When |
| :--- | :--- |
| `welcome` | On successful socket auth — carries your `peerId` |
| `room_joined` | After `join_room` — full roster + `boardHistory` |
| `peer_joined` | Another participant entered your room |
| `peer_left` | Someone left or disconnected |
| `webrtc_signal` | Relayed offer / answer / ICE candidate |
| `peer_media_state` | A peer muted, unmuted or raised a hand |
| `chat_message` / `file_share` | Relayed encrypted payloads |
| `whiteboard_draw` / `whiteboard_clear` | Relayed drawing events |

**Signaling flow (two peers, A and B):**
1. B joins → A receives `peer_joined`.
2. A creates an offer → `webrtc_signal` → B receives it → B creates an answer → `webrtc_signal` back to A.
3. Both trickle `icecandidate` events through `webrtc_signal`.
4. Media flows **directly** between browsers over the SRTP connection — the server never touches audio or video.

### STUN
Google's public STUN servers (`stun.l.google.com:19302`) are used for ICE discovery. That works for most home/college networks. Symmetric NATs would need a TURN server, which is out of scope for this assignment (and would require an external service).

---

## How the Encryption Works

All encryption runs in the browser with the **Web Crypto API**; the Node server only relays opaque blobs.

```text
passphrase + room code
        │
        ▼
  PBKDF2 (SHA-256, 60,000 iterations, salt = "studioroom-salt:" + roomCode)
        │
        ▼
  AES-256-GCM key (non-extractable, in-memory only)
        │
        ▼
  encrypt(plaintext) ──▶ { iv (12 bytes), ciphertext } ──▶ WebSocket ──▶ peers
```

- **Salt is per-room**, so the same passphrase produces different keys in different rooms.
- **A fresh random IV is generated for every message**, which is mandatory for GCM security.
- The key is created with `extractable = false`, so it cannot be read out of the CryptoKey object.
- The plaintext never leaves the client: the server's `chat_message` / `file_share` handlers store and forward only the IV and ciphertext.

What this does and does not protect:
- ✔ Protects message contents from anyone with access to the server or its logs.
- ✘ Does not hide metadata (who joined which room, message sizes, timestamps).
- ✘ The whiteboard is intentionally **not** encrypted — it is shared drawing state that the server must replay for late joiners.

---

## Browser Requirements & Limitations

| Requirement | Why |
| :--- | :--- |
| Chrome, Edge or Firefox (recent) | WebRTC + Web Crypto + `getDisplayMedia` support |
| `https://` or `localhost` | Camera/mic APIs are restricted to secure contexts. `localhost` counts as secure; a plain `http://` LAN IP does **not**. |
| 2+ browsers/tabs for a real call | One participant alone sees only their own preview |

Known limits, stated honestly:

- **Mesh topology** — each participant uploads to every other participant. That is fine for 3–4 people and is what the assignment asks for; scaling beyond that needs an SFU like mediasoup.
- **In-memory whiteboard history** — stroke history lives in server RAM and resets when the server restarts. It is intentionally not written to `store.json` (a long drawing session would bloat the database).
- **2.5 MB file cap** — a single-frame WebSocket payload; larger files would need chunked transfer.
- **No TURN server** — peers behind strict symmetric NATs may fail to connect. Most home and campus networks are fine with STUN alone.

---

## Where Is the Data Stored?

Only accounts and rooms are persisted, in **`data/store.json`**:

```json
{
  "users": [
    { "id": "usr_arjun01", "username": "arjun_patel", "displayName": "Arjun Patel", "...": "..." }
  ],
  "rooms": [
    { "id": "rm_standup01", "code": "eng-sync-101", "name": "Backend Architecture & API Sync" }
  ]
}
```

- Created and seeded on first run; writes are atomic (`.tmp` then rename).
- Gitignored. Delete it and restart for a clean reseed.
- Chat, files and whiteboard strokes are **never persisted** — they exist only in memory for the lifetime of the room.

---

## Troubleshooting

| Problem | Cause | Fix |
| :--- | :--- | :--- |
| Unstyled page / login does nothing | Opened with Live Server (port 5500) | Run `node server.js`, open `localhost:3003` |
| `StudioRoom server running on http://0.0.0.0:3003` | That is the success message | Open `http://localhost:3003` |
| `Cannot find module './src/lib/signaling'` | `src/` missing — partial extraction | Re-extract the full ZIP so `src/` and `public/` sit next to `server.js` |
| Camera prompt never appears | Site not secure, or device busy/in use | Use `localhost` or HTTPS; close other apps using the camera |
| Own tile black, peer never joins | Only one participant, or second window not joined yet | Open a second window and join the same room code |
| Peers stay "Connecting…" forever | Strict NAT, or ICE candidates blocked | Try both windows on the same machine; corporate Wi-Fi may block UDP |
| Chat shows 🔒 to everyone | No room passphrase entered | Both participants must type the same passphrase in the encryption panel |
| "File size must be under 2.5 MB" | Client cap on single-frame transfer | Compress the file, or split it |
| Screen share button can't be clicked | Browser doesn't support `getDisplayMedia` | Use Chrome/Edge on desktop (mobile browsers don't support it) |
| `EADDRINUSE` | Port 3003 already in use | Close the other server or run `PORT=4000 node server.js` |

---

## CodeAlpha Submission Notes

- **GitHub repository name must be:** `CodeAlpha_RealtimeCommunication`
- Recommended repo root: `server.js`, `package.json`, `README.md`, `public/`, `src/`, `.gitignore` (never commit `data/store.json`).
- Suggested 2-minute LinkedIn video: `node server.js` → join `eng-sync-101` in two windows → toggle mic/camera → share screen → draw on the whiteboard → send an encrypted message + file → briefly show `src/lib/signaling.js`.
- Tag `@CodeAlpha` and include the GitHub repo link.

---

## License

MIT — free to read, fork and learn from.
