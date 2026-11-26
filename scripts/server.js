'use strict';
// Serves the noVNC web client and bridges its WebSocket to the local TightVNC
// server, so the desktop can be controlled from a browser with nothing to install.

const http = require('http');
const net = require('net');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

// Usage: node server.js [listenPort] [vncPort]
const LISTEN_HOST = process.env.NOVNC_HOST || '0.0.0.0';
const LISTEN_PORT = Number(process.argv[2] || process.env.NOVNC_PORT || 6080);
const VNC_HOST = '127.0.0.1';
const VNC_PORT = Number(process.argv[3] || process.env.VNC_PORT || 5900);
const WEB_ROOT = path.join(__dirname, 'novnc');

// Every connection attempt is one password guess against VNC, so cap them.
const MAX_NEW_CONN_PER_MIN = 12; // per client IP
const MAX_CLIENTS = 10;          // simultaneous viewers
const HIGH_WATER = 4 * 1024 * 1024;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.oga': 'audio/ogg',
  '.mp3': 'audio/mpeg',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
};

function log(msg) {
  console.log(`${new Date().toISOString()} ${msg}`);
}

function clientIp(req) {
  return (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
}

const server = http.createServer((req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' });
    return res.end();
  }
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  } catch {
    res.writeHead(400);
    return res.end();
  }
  if (pathname === '/') {
    res.writeHead(302, { Location: '/vnc.html' });
    return res.end();
  }
  const file = path.normalize(path.join(WEB_ROOT, pathname));
  if (!file.startsWith(WEB_ROOT + path.sep)) {
    res.writeHead(403);
    return res.end();
  }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Not found');
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
  });
});

const wss = new WebSocketServer({ noServer: true, perMessageDeflate: false });
const attempts = new Map(); // ip -> timestamps of recent connection attempts

function allowAttempt(ip) {
  const now = Date.now();
  const recent = (attempts.get(ip) || []).filter((t) => now - t < 60000);
  if (recent.length >= MAX_NEW_CONN_PER_MIN) {
    attempts.set(ip, recent);
    return false;
  }
  recent.push(now);
  attempts.set(ip, recent);
  return true;
}

setInterval(() => {
  const now = Date.now();
  for (const [ip, list] of attempts) {
    if (!list.some((t) => now - t < 60000)) attempts.delete(ip);
  }
}, 60000).unref();

function reject(socket, code, text) {
  socket.end(`HTTP/1.1 ${code} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

server.on('upgrade', (req, socket, head) => {
  const ip = clientIp(req);
  let pathname = '';
  try {
    pathname = new URL(req.url, 'http://localhost').pathname;
  } catch { /* handled below */ }
  if (pathname !== '/websockify') return reject(socket, 404, 'Not Found');

  // Only pages served by this server may open the tunnel.
  const origin = req.headers.origin;
  if (origin) {
    let originHost = null;
    try { originHost = new URL(origin).host; } catch { /* stays null */ }
    if (originHost !== req.headers.host) return reject(socket, 403, 'Forbidden');
  }
  if (wss.clients.size >= MAX_CLIENTS) return reject(socket, 503, 'Service Unavailable');
  if (!allowAttempt(ip)) {
    log(`rate-limited ${ip}`);
    return reject(socket, 429, 'Too Many Requests');
  }
  wss.handleUpgrade(req, socket, head, (ws) => bridge(ws, ip));
});

function bridge(ws, ip) {
  const vnc = net.connect({ host: VNC_HOST, port: VNC_PORT });
  vnc.setNoDelay(true);
  let closed = false;
  log(`connect ${ip} (viewers: ${wss.clients.size})`);

  const close = (why) => {
    if (closed) return;
    closed = true;
    vnc.destroy();
    if (ws.readyState === ws.OPEN || ws.readyState === ws.CONNECTING) ws.close();
    log(`disconnect ${ip}${why ? ` (${why})` : ''}`);
  };

  vnc.on('data', (chunk) => {
    if (ws.readyState !== ws.OPEN) return;
    ws.send(chunk, { binary: true }, () => {
      if (vnc.isPaused() && ws.bufferedAmount < HIGH_WATER / 2) vnc.resume();
    });
    if (ws.bufferedAmount > HIGH_WATER) vnc.pause();
  });
  vnc.on('error', (e) => close(`vnc ${e.code || e.message}`));
  vnc.on('close', () => close());

  ws.on('message', (data) => {
    if (!vnc.destroyed) vnc.write(data);
  });
  ws.on('error', (e) => close(`ws ${e.message}`));
  ws.on('close', () => close());
}

server.on('error', (e) => {
  log(`server error: ${e.message}`);
  process.exit(1);
});

server.listen(LISTEN_PORT, LISTEN_HOST, () => {
  log(`noVNC web on http://${LISTEN_HOST}:${LISTEN_PORT} -> ${VNC_HOST}:${VNC_PORT}`);
});
