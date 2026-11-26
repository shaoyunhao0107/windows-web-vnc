'use strict';
// End-to-end check of a web VNC install, through the same path a browser uses:
//   1. the web pages are served and path traversal is refused
//   2. a real VNC login succeeds through the WebSocket bridge
//   3. the captured screen is not black
//
// Usage: node verify.js --password <vnc password> [--host 127.0.0.1] [--port 6080]
//                       [--install-dir "C:\Program Files\noVNC-web"]
// Exit code 0 = everything passed.

const http = require('http');
const path = require('path');
const { pathToFileURL } = require('url');

function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : def;
}
const HOST = arg('host', '127.0.0.1');
const PORT = Number(arg('port', 6080));
const PASSWORD = arg('password', '');
const INSTALL_DIR = arg('install-dir', 'C:\\Program Files\\noVNC-web');

// Both come from the install itself, so this script has no dependencies of its own.
const WebSocket = require(path.join(INSTALL_DIR, 'node_modules', 'ws'));
const DES_URL = pathToFileURL(path.join(INSTALL_DIR, 'novnc', 'core', 'crypto', 'des.js')).href;

let failed = 0;
function report(ok, label, detail) {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? '  ' + detail : ''}`);
}

function get(p) {
  return new Promise((resolve) => {
    const req = http.get({ host: HOST, port: PORT, path: p, timeout: 8000 }, (res) => {
      let n = 0;
      res.on('data', (d) => { n += d.length; });
      res.on('end', () => resolve({ status: res.statusCode, size: n }));
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', (e) => resolve({ status: 0, size: 0, error: e.message }));
  });
}

// Logs in over the bridge and reads frames until one has visible content.
function vncSession(DESECBCipher) {
  return new Promise((resolve) => {
    const result = { auth: null, desktop: null, frames: [], error: null };
    const ws = new WebSocket(`ws://${HOST}:${PORT}/websockify`, { headers: { Origin: `http://${HOST}:${PORT}` } });
    let buf = Buffer.alloc(0), step = 0, bpp = 4, width = 0, height = 0;
    let rectsLeft = 0, rect = null, nonBlack = 0, total = 0, rounds = 0;
    const done = (err) => { if (err) result.error = err; clearTimeout(timer); try { ws.terminate(); } catch { /* closing */ } resolve(result); };
    const timer = setTimeout(() => done(`timeout at step ${step}`), 30000);

    const requestFrame = () => {
      const req = Buffer.alloc(10);
      req[0] = 3; req[1] = 0; // non-incremental = whole screen
      req.writeUInt16BE(width, 6); req.writeUInt16BE(height, 8);
      ws.send(req);
    };

    ws.on('unexpected-response', (_r, res) => done(`WebSocket handshake rejected: HTTP ${res.statusCode}`));
    ws.on('error', (e) => done(`WebSocket error: ${e.message}`));
    ws.on('close', () => done(result.error || (step < 8 ? `connection closed at step ${step}` : null)));
    ws.on('message', (d) => {
      buf = Buffer.concat([buf, d]);
      for (;;) {
        if (step === 0 && buf.length >= 12) {                       // server version
          buf = buf.subarray(12); ws.send(Buffer.from('RFB 003.008\n')); step = 1;
        } else if (step === 1 && buf.length >= 1 && buf.length >= 1 + buf[0]) {   // security types
          const types = [...buf.subarray(1, 1 + buf[0])];
          buf = buf.subarray(1 + types.length);
          if (!types.includes(2)) return done(`server does not offer VNC password auth (types: ${types})`);
          ws.send(Buffer.from([2])); step = 2;
        } else if (step === 2 && buf.length >= 16) {                // challenge
          const key = PASSWORD.split('').map((c) => c.charCodeAt(0));
          ws.send(Buffer.from(DESECBCipher.importKey(key).encrypt({ name: 'DES-ECB' }, buf.subarray(0, 16))));
          buf = buf.subarray(16); step = 3;
        } else if (step === 3 && buf.length >= 4) {                 // auth result
          result.auth = buf.readUInt32BE(0) === 0;
          buf = buf.subarray(4);
          if (!result.auth) return done();
          ws.send(Buffer.from([1])); step = 4;                      // ClientInit, shared
        } else if (step === 4 && buf.length >= 24 && buf.length >= 24 + buf.readUInt32BE(20)) {   // ServerInit
          width = buf.readUInt16BE(0); height = buf.readUInt16BE(2); bpp = buf[4] / 8;
          const n = buf.readUInt32BE(20);
          result.desktop = `${width}x${height} "${buf.subarray(24, 24 + n).toString()}"`;
          buf = buf.subarray(24 + n);
          ws.send(Buffer.from([2, 0, 0, 1, 0, 0, 0, 0]));           // SetEncodings: raw only
          requestFrame(); step = 5;
        } else if (step === 5 && buf.length >= 1) {                 // next server message
          if (buf[0] === 2) { buf = buf.subarray(1); continue; }    // bell
          if (buf[0] === 3) {                                       // clipboard text
            if (buf.length < 8 || buf.length < 8 + buf.readUInt32BE(4)) break;
            buf = buf.subarray(8 + buf.readUInt32BE(4)); continue;
          }
          if (buf[0] !== 0) return done(`unexpected server message type ${buf[0]}`);
          if (buf.length < 4) break;
          rectsLeft = buf.readUInt16BE(2); buf = buf.subarray(4);
          nonBlack = 0; total = 0; step = 6;
        } else if (step === 6) {                                    // rectangle header
          if (rectsLeft === 0) {
            rounds++;
            result.frames.push({ nonBlack, total });
            // The first reply is often a blank buffer sent before the first screen grab.
            if (nonBlack > 0 || rounds >= 5) { step = 8; return done(); }
            step = 7; setTimeout(() => { step = 5; requestFrame(); }, 2000);
            break;
          }
          if (buf.length < 12) break;
          const enc = buf.readInt32BE(8);
          if (enc !== 0) return done(`unexpected encoding ${enc}`);
          rect = { want: buf.readUInt16BE(4) * buf.readUInt16BE(6) * bpp };
          buf = buf.subarray(12); step = 6.5;
        } else if (step === 6.5 && buf.length >= rect.want) {       // raw pixels
          const px = buf.subarray(0, rect.want);
          for (let i = 0; i + bpp <= px.length; i += bpp) {
            total++;
            if (px[i] | px[i + 1] | px[i + 2]) nonBlack++;
          }
          buf = buf.subarray(rect.want); rectsLeft--; step = 6;
        } else break;
      }
    });
  });
}

(async () => {
  console.log(`Checking http://${HOST}:${PORT}/`);

  const page = await get('/vnc.html');
  report(page.status === 200 && page.size > 1000, 'web page is served', `(HTTP ${page.status}${page.error ? ', ' + page.error : ''})`);
  const core = await get('/core/rfb.js');
  report(core.status === 200, 'noVNC client code is served', `(HTTP ${core.status})`);
  const trav = await get('/..%2f..%2fserver.js');
  report(trav.status === 403 || trav.status === 404, 'path traversal is refused', `(HTTP ${trav.status})`);

  if (page.status !== 200) {
    console.log('\nThe web server is not reachable, skipping the VNC login test.');
    process.exit(1);
  }
  if (!PASSWORD) {
    console.log('\nNo --password given, skipping the VNC login and screen tests.');
    process.exit(failed ? 1 : 0);
  }

  const { DESECBCipher } = await import(DES_URL);
  const s = await vncSession(DESECBCipher);
  report(s.auth === true, 'VNC login through the bridge', s.auth === false ? '(wrong password)' : s.error ? `(${s.error})` : `(desktop ${s.desktop})`);
  if (s.auth) {
    const last = s.frames[s.frames.length - 1];
    const pct = last && last.total ? (100 * last.nonBlack / last.total).toFixed(1) : '0';
    report(Boolean(last && last.nonBlack > 0), 'screen is not black',
      last ? `(${pct}% visible after ${s.frames.length} frame(s))` : `(${s.error || 'no frame received'})`);
    if (!last || last.nonBlack === 0) {
      console.log('      Black screen: the desktop session has no display. Run to-console.ps1, or log in');
      console.log('      to Windows from the browser page. See "Black screen" in SKILL.md.');
    }
  }
  console.log(failed ? `\n${failed} check(s) FAILED` : '\nAll checks passed');
  process.exit(failed ? 1 : 0);
})();
