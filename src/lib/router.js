const fs = require('fs');
const path = require('path');
const { verifyToken } = require('./crypto');
const { store } = require('./store');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS'
  });
  res.end(body);
}

function parseBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 4_000_000) {
        reject(new Error('Payload too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (_e) {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function resolveUser(req) {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) return null;
  const userId = verifyToken(header.slice(7).trim());
  if (!userId) return null;
  return store.state.users.find((u) => u.id === userId) || null;
}

class Router {
  constructor() {
    this.routes = [];
  }

  add(method, pattern, handler, { auth = false } = {}) {
    const paramNames = [];
    const regexStr = pattern
      .replace(/\/:([A-Za-z0-9_]+)/g, (_m, p) => {
        paramNames.push(p);
        return '/([^/]+)';
      })
      .replace(/\//g, '\\/');

    this.routes.push({
      method: method.toUpperCase(),
      regex: new RegExp(`^${regexStr}$`),
      paramNames,
      handler,
      auth
    });
  }

  get(p, h, o) { this.add('GET', p, h, o); }
  post(p, h, o) { this.add('POST', p, h, o); }
  delete(p, h, o) { this.add('DELETE', p, h, o); }

  async handle(req, res) {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
        'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS'
      });
      res.end();
      return true;
    }

    const urlObj = new URL(req.url, 'http://localhost');
    const pathname = urlObj.pathname;

    for (const r of this.routes) {
      if (r.method !== req.method) continue;
      const m = pathname.match(r.regex);
      if (!m) continue;

      req.params = {};
      r.paramNames.forEach((name, idx) => {
        req.params[name] = decodeURIComponent(m[idx + 1]);
      });
      req.query = Object.fromEntries(urlObj.searchParams.entries());
      req.user = resolveUser(req);

      if (r.auth && !req.user) {
        sendJson(res, 401, { error: 'Authentication required.' });
        return true;
      }

      try {
        req.body = ['POST', 'PUT'].includes(req.method) ? await parseBody(req) : {};
        await r.handler(req, res);
      } catch (err) {
        sendJson(res, 400, { error: err.message || 'Bad request.' });
      }
      return true;
    }

    if (pathname.startsWith('/api/')) {
      sendJson(res, 404, { error: 'Endpoint not found.' });
      return true;
    }
    return false;
  }
}

function serveStatic(publicDir, req, res) {
  const urlObj = new URL(req.url, 'http://localhost');
  let safePath = path.normalize(decodeURIComponent(urlObj.pathname)).replace(/^(\.\.[/\\])+/, '');
  if (safePath === '/' || safePath === '') safePath = '/index.html';

  let filePath = path.join(publicDir, safePath);
  if (!filePath.startsWith(publicDir)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(publicDir, 'index.html');
  }

  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
  fs.createReadStream(filePath).pipe(res);
}

module.exports = { Router, sendJson, serveStatic };
