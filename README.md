# StudioRoom — Real-Time Communication & Collaboration App (`CodeAlpha_RealtimeCommunication`)

A multi-user video conferencing, screen sharing, collaborative whiteboard, and end-to-end encrypted (`AES-256-GCM`) file & chat platform built for the **CodeAlpha Full Stack Development Internship (Task 4: Real-Time Communication App)**.

### Zero `npm install` Required (100% Campus Wi-Fi & Offline Ready)
Built completely with **Vanilla HTML5, CSS3, ES6+ JavaScript** (`RTCPeerConnection`, `getDisplayMedia`, `Canvas 2D`, `Web Crypto API`) on the client and **native Node.js standard modules** (`http`, `crypto`, `fs`, `path`) on the server—including a custom **RFC 6455 WebSocket Signaling & Whiteboard Relay Server**.

Run `node server.js` immediately after unzipping—no `npm install` or internet registry access needed.

---

## Core Features Implemented

1. **Multi-User Video & Audio Calling (WebRTC Mesh):**
   - Peer-to-peer `RTCPeerConnection` mesh negotiated over WebSockets (SDP Offer/Answer + trickled ICE candidates).
   - Graceful fallback to monogrammed audio/spectator tiles when a participant has no webcam or denies camera access.
   - Live Mute/Unmute, Camera On/Off, and Raise Hand status badges across all participants.

2. **Live Screen Sharing:**
   - One-click screen/window/tab capture via `navigator.mediaDevices.getDisplayMedia()`, dynamically hot-swapping outgoing WebRTC video tracks (`RTCRtpSender.replaceTrack`) without dropping the call.

3. **Collaborative Live Whiteboard:**
   - Synchronized HTML5 Canvas (`Pen`, `Straight Line`, `Rectangle Box`, `Eraser`, color palette, stroke thickness, `Clear`, and `Export PNG`).
   - Server-side stroke buffer automatically replays the existing whiteboard state when a late participant joins the room.
   - Switch seamlessly between **Video Grid**, **Video + Whiteboard Split**, and **Full Whiteboard** layouts.

4. **End-to-End Data Encryption (`AES-256-GCM`):**
   - Client-side **PBKDF2** (`60,000` SHA-256 iterations) derives a 256-bit `AES-GCM` room key from a shared passphrase using the browser's native `window.crypto.subtle` API.
   - Both **chat messages** and **shared files** are encrypted in the sender's browser before transmission; the server relays only opaque IV + ciphertext envelopes.

5. **Encrypted File Sharing:**
   - Share documents, images, or code archives directly inside the room with instant client-side decryption and one-click download.

6. **Secure User Authentication:**
   - Registration and login backed by `crypto.scryptSync` salted password hashing and `HMAC-SHA256` signed tokens.

---

## Project Structure

```text
CodeAlpha_RealtimeCommunication/
├── public/
│   ├── css/
│   │   └── styles.css        # Handcrafted warm lobby + dark matte studio CSS
│   ├── js/
│   │   └── app.js            # WebRTC mesh, screen share, whiteboard & Web Crypto E2EE
│   └── index.html            # Auth, room lobby & conference studio UI
├── src/
│   ├── lib/
│   │   ├── crypto.js         # Salted scrypt hashing, HMAC tokens & room code generator
│   │   ├── router.js         # Lightweight REST router & static file server
│   │   ├── signaling.js      # RFC 6455 WebSocket signaling, whiteboard & file relay
│   │   └── store.js          # Atomic JSON persistence & seeded demo accounts/rooms
│   └── routes/
│       └── api.js            # Auth & room directory REST endpoints
├── .gitignore
├── package.json
└── server.js                 # Zero-dependency HTTP + WebSocket entry point
```

---

## How to Run Locally (No `npm install` Needed!)

1. Verify **Node.js v18+** is installed:
   ```bash
   node -v
   ```
2. Start the server directly:
   ```bash
   cd CodeAlpha_RealtimeCommunication
   node server.js
   ```
3. Open your browser at:
   ```text
   http://localhost:3003
   ```

### Multi-User Testing on One Laptop
1. Open **Tab 1** (`http://localhost:3003`) -> Click demo user **Arjun Patel** -> Join room `eng-sync-101`.
2. Open **Tab 2 (Incognito Window)** (`http://localhost:3003`) -> Click demo user **Riya Deshmukh** -> Join room `eng-sync-101`.
3. Test **Video/Audio**, switch to **Video + Whiteboard** to draw live across both windows, send **AES-256 encrypted chat messages**, and transfer **encrypted files**!

---

## License

MIT License — Built for the **CodeAlpha Full Stack Development Internship**.
