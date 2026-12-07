/**
 * StudioRoom — Real-Time Video Conferencing, Screen Share, Whiteboard & Encrypted Collaboration
 * Built with 100% built-in Node.js standard libraries (Zero `npm install` needed).
 */

const http = require('http');
const path = require('path');
const { Router, serveStatic } = require('./src/lib/router');
const { registerApiRoutes } = require('./src/routes/api');
const { signalingHub } = require('./src/lib/signaling');

const PORT = Number(process.env.PORT) || 3003;
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');

const router = new Router();
registerApiRoutes(router);

const server = http.createServer(async (req, res) => {
  const handled = await router.handle(req, res);
  if (!handled) {
    serveStatic(PUBLIC_DIR, req, res);
  }
});

signalingHub.attach(server);

server.listen(PORT, HOST, () => {
  console.log(`StudioRoom server running on http://${HOST}:${PORT}`);
});
