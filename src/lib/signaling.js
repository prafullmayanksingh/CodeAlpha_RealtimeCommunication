/**
 * Native RFC 6455 WebSocket Signaling & Collaboration Hub (Zero npm dependencies)
 * Supports:
 *  - Multi-peer WebRTC mesh signaling (SDP offer/answer + ICE candidates)
 *  - Media state updates (mic muted, cam off, screen sharing, hand raised)
 *  - Real-time collaborative whiteboard strokes + replay history for late joiners
 *  - Encrypted (AES-GCM ciphertext) & plain room chat + chunked/direct file sharing
 */

const crypto = require('crypto');
const { verifyToken, generateId } = require('./crypto');
const { store } = require('./store');

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_BOARD_HISTORY = 1200;

class SignalingHub {
  constructor() {
    // peerId -> client object
    this.peers = new Map();
    // roomCode -> Array of whiteboard stroke commands
    this.boardHistory = new Map();
  }

  attach(httpServer) {
    httpServer.on('upgrade', (req, socket) => {
      const urlObj = new URL(req.url, 'http://localhost');
      if (urlObj.pathname !== '/ws') {
        socket.destroy();
        return;
      }

      const wsKey = req.headers['sec-websocket-key'];
      if (!wsKey) {
        socket.destroy();
        return;
      }

      const token = urlObj.searchParams.get('token') || '';
      const userId = verifyToken(token);
      const userRecord = userId ? store.state.users.find((u) => u.id === userId) : null;

      if (!userRecord) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }

      const accept = crypto
        .createHash('sha1')
        .update(wsKey + WS_GUID)
        .digest('base64');

      socket.write(
        [
          'HTTP/1.1 101 Switching Protocols',
          'Upgrade: websocket',
          'Connection: Upgrade',
          `Sec-WebSocket-Accept: ${accept}`,
          '\r\n'
        ].join('\r\n')
      );

      const peerId = generateId('peer');
      const client = {
        peerId,
        socket,
        user: store.publicUser(userRecord),
        roomCode: null,
        mediaState: {
          audio: true,
          video: true,
          screen: false,
          handRaised: false
        },
        buffer: Buffer.alloc(0)
      };

      this.peers.set(peerId, client);

      socket.on('data', (chunk) => this._onData(client, chunk));
      socket.on('close', () => this._handleDisconnect(client));
      socket.on('error', () => this._handleDisconnect(client));

      this._send(client, {
        type: 'welcome',
        peerId,
        user: client.user
      });
    });
  }

  _onData(client, chunk) {
    client.buffer = Buffer.concat([client.buffer, chunk]);

    while (client.buffer.length >= 2) {
      const b0 = client.buffer[0];
      const b1 = client.buffer[1];
      const fin = Boolean(b0 & 0x80);
      const opcode = b0 & 0x0f;
      const masked = Boolean(b1 & 0x80);
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (client.buffer.length < 4) return;
        payloadLen = client.buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (client.buffer.length < 10) return;
        payloadLen = Number(client.buffer.readBigUInt64BE(2));
        offset = 10;
      }

      // Guard against oversized frames (> 6 MB)
      if (payloadLen > 6 * 1024 * 1024) {
        client.socket.destroy();
        this._handleDisconnect(client);
        return;
      }

      const maskLen = masked ? 4 : 0;
      const frameLen = offset + maskLen + payloadLen;
      if (client.buffer.length < frameLen) return;

      let payload = client.buffer.subarray(offset + maskLen, frameLen);
      if (masked) {
        const mask = client.buffer.subarray(offset, offset + 4);
        const out = Buffer.allocUnsafe(payloadLen);
        for (let i = 0; i < payloadLen; i++) {
          out[i] = payload[i] ^ mask[i & 3];
        }
        payload = out;
      }

      client.buffer = client.buffer.subarray(frameLen);

      if (opcode === 0x8) {
        client.socket.end();
        this._handleDisconnect(client);
        return;
      }

      if (opcode === 0x9) {
        this._writeFrame(client.socket, 0x0a, payload);
        continue;
      }

      // Handle text frames (and continuation accumulation if fragmented)
      if (opcode === 0x1 || opcode === 0x0) {
        if (!client.fragments) client.fragments = [];
        client.fragments.push(payload);
        if (fin) {
          const fullBuf = Buffer.concat(client.fragments);
          client.fragments = [];
          try {
            const msg = JSON.parse(fullBuf.toString('utf8'));
            this._onMessage(client, msg);
          } catch (_err) {
            // Ignore malformed JSON
          }
        }
      }
    }
  }

  _onMessage(client, msg) {
    if (!msg || typeof msg !== 'object') return;

    switch (msg.type) {
      case 'join_room': {
        const roomCode = String(msg.roomCode || '').trim().toLowerCase();
        if (!roomCode) return;

        if (client.roomCode && client.roomCode !== roomCode) {
          this._leaveCurrentRoom(client);
        }

        client.roomCode = roomCode;
        if (msg.mediaState && typeof msg.mediaState === 'object') {
          client.mediaState = {
            audio: Boolean(msg.mediaState.audio),
            video: Boolean(msg.mediaState.video),
            screen: Boolean(msg.mediaState.screen),
            handRaised: Boolean(msg.mediaState.handRaised)
          };
        }

        const existingPeers = [];
        for (const other of this.peers.values()) {
          if (other.roomCode === roomCode && other.peerId !== client.peerId) {
            existingPeers.push({
              peerId: other.peerId,
              user: other.user,
              mediaState: other.mediaState
            });
          }
        }

        // Send room snapshot + existing peers + whiteboard history to newcomer
        this._send(client, {
          type: 'room_joined',
          roomCode,
          selfPeerId: client.peerId,
          peers: existingPeers,
          boardHistory: this.boardHistory.get(roomCode) || []
        });

        // Notify everyone else in the room so they initiate WebRTC offers
        this._broadcastRoom(roomCode, client.peerId, {
          type: 'peer_joined',
          peer: {
            peerId: client.peerId,
            user: client.user,
            mediaState: client.mediaState
          }
        });
        break;
      }

      case 'leave_room': {
        this._leaveCurrentRoom(client);
        break;
      }

      case 'webrtc_signal': {
        // Relay SDP offer/answer or ICE candidate directly to target peer
        const target = this.peers.get(msg.targetPeerId);
        if (target && target.roomCode && target.roomCode === client.roomCode) {
          this._send(target, {
            type: 'webrtc_signal',
            fromPeerId: client.peerId,
            fromUser: client.user,
            signalData: msg.signalData
          });
        }
        break;
      }

      case 'media_state': {
        if (!client.roomCode) return;
        client.mediaState = {
          audio: Boolean(msg.mediaState?.audio),
          video: Boolean(msg.mediaState?.video),
          screen: Boolean(msg.mediaState?.screen),
          handRaised: Boolean(msg.mediaState?.handRaised)
        };
        this._broadcastRoom(client.roomCode, client.peerId, {
          type: 'peer_media_state',
          peerId: client.peerId,
          mediaState: client.mediaState
        });
        break;
      }

      case 'chat_message': {
        if (!client.roomCode) return;
        // Supports both E2EE AES-GCM encrypted envelopes and plain fallback messages
        const chatPayload = {
          type: 'chat_message',
          id: generateId('msg'),
          senderPeerId: client.peerId,
          sender: client.user,
          encrypted: Boolean(msg.encrypted),
          iv: msg.iv || null,
          ciphertext: msg.ciphertext || null,
          text: msg.encrypted ? null : String(msg.text || '').slice(0, 1200),
          createdAt: new Date().toISOString()
        };
        this._broadcastRoom(client.roomCode, null, chatPayload);
        break;
      }

      case 'file_share': {
        if (!client.roomCode) return;
        // Relay shared file (encrypted AES-GCM payload or base64 data) to all room participants
        const filePayload = {
          type: 'file_share',
          id: generateId('fil'),
          senderPeerId: client.peerId,
          sender: client.user,
          fileName: String(msg.fileName || 'shared-file').slice(0, 140),
          mimeType: String(msg.mimeType || 'application/octet-stream').slice(0, 80),
          fileSize: Number(msg.fileSize) || 0,
          encrypted: Boolean(msg.encrypted),
          iv: msg.iv || null,
          payload: String(msg.payload || ''),
          createdAt: new Date().toISOString()
        };
        this._broadcastRoom(client.roomCode, null, filePayload);
        break;
      }

      case 'whiteboard_draw': {
        if (!client.roomCode || !msg.stroke) return;
        const list = this.boardHistory.get(client.roomCode) || [];
        list.push(msg.stroke);
        if (list.length > MAX_BOARD_HISTORY) {
          list.splice(0, list.length - MAX_BOARD_HISTORY);
        }
        this.boardHistory.set(client.roomCode, list);

        this._broadcastRoom(client.roomCode, client.peerId, {
          type: 'whiteboard_draw',
          peerId: client.peerId,
          stroke: msg.stroke
        });
        break;
      }

      case 'whiteboard_clear': {
        if (!client.roomCode) return;
        this.boardHistory.set(client.roomCode, []);
        this._broadcastRoom(client.roomCode, null, {
          type: 'whiteboard_clear',
          actorName: client.user.displayName
        });
        break;
      }

      default:
        break;
    }
  }

  _leaveCurrentRoom(client) {
    const prevRoom = client.roomCode;
    if (!prevRoom) return;
    client.roomCode = null;
    this._broadcastRoom(prevRoom, client.peerId, {
      type: 'peer_left',
      peerId: client.peerId,
      user: client.user
    });
  }

  _handleDisconnect(client) {
    if (!this.peers.has(client.peerId)) return;
    this._leaveCurrentRoom(client);
    this.peers.delete(client.peerId);
  }

  _broadcastRoom(roomCode, excludePeerId, payload) {
    for (const peer of this.peers.values()) {
      if (peer.roomCode === roomCode && peer.peerId !== excludePeerId) {
        this._send(peer, payload);
      }
    }
  }

  _send(client, obj) {
    const buf = Buffer.from(JSON.stringify(obj), 'utf8');
    this._writeFrame(client.socket, 0x01, buf);
  }

  _writeFrame(socket, opcode, payloadBuffer) {
    if (socket.destroyed) return;
    const len = payloadBuffer.length;
    let header;
    if (len < 126) {
      header = Buffer.from([0x80 | opcode, len]);
    } else if (len < 65536) {
      header = Buffer.alloc(4);
      header[0] = 0x80 | opcode;
      header[1] = 126;
      header.writeUInt16BE(len, 2);
    } else {
      header = Buffer.alloc(10);
      header[0] = 0x80 | opcode;
      header[1] = 127;
      header.writeBigUInt64BE(BigInt(len), 2);
    }
    try {
      socket.write(Buffer.concat([header, payloadBuffer]));
    } catch (_e) {}
  }

  getRoomLiveCount(roomCode) {
    let count = 0;
    for (const p of this.peers.values()) {
      if (p.roomCode === roomCode) count++;
    }
    return count;
  }
}

const signalingHub = new SignalingHub();
module.exports = { signalingHub };
