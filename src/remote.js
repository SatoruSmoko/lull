'use strict';

const crypto = require('node:crypto');
const dgram = require('node:dgram');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const QRCode = require('qrcode');
const { createTicketStore } = require('./files/tickets');
const { MAX_PATH_CHARS, MAX_NAME_CHARS } = require('./files/paths');

const DEFAULT_PORT = 43110;
const MAX_PORT_ATTEMPTS = 10;
const MAX_BODY_BYTES = 4096;
const MAX_FILE_BODY_BYTES = 32 * 1024;
const MAX_ACTIVE_STREAMS = 16;
const MAX_THUMBNAIL_PATHS = 30;
const PAIR_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const PAIR_CODE_LENGTH = 8;
const PAIR_MAX_FAILURES = 10;
const PAIR_WINDOW_MS = 5 * 60 * 1000;
const REMOTE_DIR = path.join(__dirname, 'remote');
const ASSETS_DIR = path.join(__dirname, '..', 'assets');

const PAGE_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; " +
  "connect-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

const STATIC_ROUTES = {
  '/': { file: 'index.html', type: 'text/html; charset=utf-8', page: true },
  '/index.html': { file: 'index.html', type: 'text/html; charset=utf-8', page: true },
  '/remote.css': { file: 'remote.css', type: 'text/css; charset=utf-8' },
  '/files.css': { file: 'files.css', type: 'text/css; charset=utf-8' },
  '/remote.js': { file: 'remote.js', type: 'text/javascript; charset=utf-8' },
  '/files.js': { file: 'files.js', type: 'text/javascript; charset=utf-8' },
  '/manifest.webmanifest': {
    file: 'manifest.webmanifest',
    type: 'application/manifest+json; charset=utf-8',
  },
  '/icon.png': { absolute: path.join(ASSETS_DIR, 'icon.png'), type: 'image/png' },
  '/favicon.ico': { absolute: path.join(ASSETS_DIR, 'icon.ico'), type: 'image/x-icon' },
};

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function normalizePairCode(value) {
  return String(value == null ? '' : value)
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

function formatPairCode(code) {
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

function generatePairCode() {
  let code = '';
  for (let i = 0; i < PAIR_CODE_LENGTH; i += 1) {
    code += PAIR_ALPHABET[crypto.randomInt(PAIR_ALPHABET.length)];
  }
  return code;
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a == null ? '' : a));
  const right = Buffer.from(String(b == null ? '' : b));
  if (left.length !== right.length) {
    // Burn a comparison anyway so a mismatched length doesn't shortcut.
    crypto.timingSafeEqual(left, left);
    return false;
  }
  return crypto.timingSafeEqual(left, right);
}

function loadCredentials(dataDir, log) {
  const file = path.join(dataDir, 'remote.json');

  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    const token = typeof parsed.token === 'string' ? parsed.token.toLowerCase() : '';
    const pairCode = normalizePairCode(parsed.pairCode);
    if (/^[a-f0-9]{32}$/.test(token) && pairCode.length === PAIR_CODE_LENGTH) {
      return { token, pairCode };
    }
    log.warn('[lull] Phone access credentials file was invalid; generating new ones.');
  } catch (error) {
    if (!error || error.code !== 'ENOENT') {
      log.warn('[lull] Could not read phone access credentials; generating new ones.', error);
    }
  }

  const credentials = {
    token: crypto.randomBytes(16).toString('hex'),
    pairCode: generatePairCode(),
  };

  try {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify({ version: 1, ...credentials }, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
  } catch (error) {
    log.error('[lull] Could not save phone access credentials:', error);
  }

  return credentials;
}

function getOutboundIPv4() {
  return new Promise((resolve) => {
    let settled = false;
    let socket;

    const finish = (address) => {
      if (settled) return;
      settled = true;
      try {
        if (socket) socket.close();
      } catch {
        // Ignore close errors.
      }
      resolve(address || null);
    };

    try {
      socket = dgram.createSocket('udp4');
      const timer = setTimeout(() => finish(null), 400);
      if (typeof timer.unref === 'function') timer.unref();
      socket.once('error', () => finish(null));
      // connect() on a UDP socket only selects a route; it sends no packets.
      socket.connect(9, '1.1.1.1', () => {
        clearTimeout(timer);
        let address = null;
        try {
          address = socket.address().address;
        } catch {
          address = null;
        }
        finish(address);
      });
    } catch {
      finish(null);
    }
  });
}

function scoreAddress(address) {
  if (address.startsWith('192.168.')) return 0;
  if (address.startsWith('10.')) return 1;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(address)) return 2;
  return 3;
}

async function getLanUrls(port) {
  const interfaces = os.networkInterfaces();
  const found = [];

  Object.values(interfaces).forEach((entries) => {
    (entries || []).forEach((entry) => {
      const isV4 = entry.family === 'IPv4' || entry.family === 4;
      if (!isV4 || entry.internal) return;
      if (entry.address.startsWith('169.254.')) return; // link-local
      found.push(entry.address);
    });
  });

  const unique = [...new Set(found)];
  if (unique.length === 0) return [];

  const preferred = await getOutboundIPv4();
  unique.sort((a, b) => {
    if (a === preferred) return -1;
    if (b === preferred) return 1;
    return scoreAddress(a) - scoreAddress(b) || a.localeCompare(b);
  });

  return unique.map((ip) => `http://${ip}:${port}`);
}

function sendJson(res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload));
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function sendText(res, status, text) {
  const body = Buffer.from(text);
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    let done = false;

    const finish = (result) => {
      if (done) return;
      done = true;
      resolve(result);
    };

    req.on('data', (chunk) => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > maxBytes) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (tooLarge) {
        finish({ ok: false, status: 413, error: 'Request body is too large.' });
        return;
      }
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        finish({ ok: true, value: {} });
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          finish({ ok: false, status: 400, error: 'Request body must be a JSON object.' });
          return;
        }
        finish({ ok: true, value: parsed });
      } catch {
        finish({ ok: false, status: 400, error: 'Request body is not valid JSON.' });
      }
    });

    req.on('error', () => {
      finish({ ok: false, status: 400, error: 'Request failed.' });
    });
  });
}

// ---------------------------------------------------------------------------
// Remote control server
// ---------------------------------------------------------------------------

function createRemoteControl({ dataDir, port = DEFAULT_PORT, host = '0.0.0.0', getState, actions, log = console } = {}) {
  if (!dataDir) throw new Error('createRemoteControl requires dataDir');
  if (typeof getState !== 'function') throw new Error('createRemoteControl requires getState');
  if (!actions || typeof actions !== 'object') throw new Error('createRemoteControl requires actions');

  const credentials = loadCredentials(dataDir, log);
  const status = { server: null, port: null, error: null };
  const pairAttempts = new Map();
  let starting = null;
  let qrCache = { text: null, dataUrl: null };

  function prunePairAttempts(now) {
    if (pairAttempts.size <= 512) return;
    for (const [key, value] of pairAttempts) {
      if (value.resetAt <= now) pairAttempts.delete(key);
    }
  }

  function pairAllowed(ip, now = Date.now()) {
    const entry = pairAttempts.get(ip);
    if (!entry || entry.resetAt <= now) return true;
    return entry.failures < PAIR_MAX_FAILURES;
  }

  function recordPairFailure(ip, now = Date.now()) {
    let entry = pairAttempts.get(ip);
    if (!entry || entry.resetAt <= now) {
      entry = { failures: 0, resetAt: now + PAIR_WINDOW_MS };
    }
    entry.failures += 1;
    pairAttempts.set(ip, entry);
    prunePairAttempts(now);
  }

  function clearPairFailures(ip) {
    pairAttempts.delete(ip);
  }

  async function runAction(fn, res) {
    try {
      await fn();
      sendJson(res, 200, { ok: true, state: getState() });
    } catch (error) {
      const status = error && Number.isInteger(error.statusCode) ? error.statusCode : 500;
      if (status >= 500) log.error('[lull] Remote command failed:', error);
      sendJson(res, status, {
        ok: false,
        error:
          status < 500 && error && error.message
            ? error.message
            : 'The command failed on the PC.',
      });
    }
  }

  // -------------------------------------------------------------------------
  // Files API (LAN)
  // -------------------------------------------------------------------------

  const fileTickets = createTicketStore();
  let activeStreams = 0;

  function sendFileError(res, error, fallback) {
    const status = error && Number.isInteger(error.statusCode) ? error.statusCode : 500;
    if (status >= 500) log.error('[lull] File command failed:', error);
    sendJson(res, status, {
      ok: false,
      error: status < 500 && error && error.message ? error.message : fallback,
    });
  }

  function isPathValue(value) {
    return typeof value === 'string' && value.length > 0 && value.length <= MAX_PATH_CHARS;
  }

  async function runFileAction(res, actionName, args, fallback) {
    const handler = actions[actionName];
    if (typeof handler !== 'function') {
      sendJson(res, 500, { ok: false, error: 'File access is not available.' });
      return;
    }
    try {
      const data = await handler(...args);
      sendJson(res, 200, { ok: true, data });
    } catch (error) {
      sendFileError(res, error, fallback);
    }
  }

  async function handleFilesApi(req, res, url) {
    const pathname = url.pathname;

    if (pathname === '/api/files/roots') {
      if (req.method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return;
      }
      await runFileAction(res, 'filesRoots', [], 'Could not load folders.');
      return;
    }

    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
      return;
    }

    const body = await readJsonBody(req, MAX_FILE_BODY_BYTES);
    if (!body.ok) {
      sendJson(res, body.status, { ok: false, error: body.error });
      return;
    }
    const value = body.value;

    switch (pathname) {
      case '/api/files/list': {
        if (!isPathValue(value.path)) {
          sendJson(res, 400, { ok: false, error: 'path is required.' });
          return;
        }
        await runFileAction(res, 'filesList', [value.path], 'Could not open this folder.');
        return;
      }
      case '/api/files/stat': {
        if (!isPathValue(value.path)) {
          sendJson(res, 400, { ok: false, error: 'path is required.' });
          return;
        }
        await runFileAction(res, 'filesStat', [value.path], 'Could not read that item.');
        return;
      }
      case '/api/files/text': {
        if (!isPathValue(value.path)) {
          sendJson(res, 400, { ok: false, error: 'path is required.' });
          return;
        }
        await runFileAction(res, 'filesText', [value.path], 'Could not read that file.');
        return;
      }
      case '/api/files/rename': {
        if (!isPathValue(value.path)) {
          sendJson(res, 400, { ok: false, error: 'path is required.' });
          return;
        }
        if (typeof value.name !== 'string' || value.name.length === 0 || value.name.length > MAX_NAME_CHARS) {
          sendJson(res, 400, { ok: false, error: 'name is required.' });
          return;
        }
        await runFileAction(res, 'filesRename', [value.path, value.name], 'Could not rename that item.');
        return;
      }
      case '/api/files/move': {
        if (!isPathValue(value.source) || !isPathValue(value.destinationDir)) {
          sendJson(res, 400, { ok: false, error: 'source and destinationDir are required.' });
          return;
        }
        const conflict = value.conflict === undefined ? 'error' : value.conflict;
        if (conflict !== 'error' && conflict !== 'rename') {
          sendJson(res, 400, { ok: false, error: "conflict must be 'error' or 'rename'." });
          return;
        }
        await runFileAction(
          res,
          'filesMove',
          [{ source: value.source, destinationDir: value.destinationDir, conflict }],
          'Could not move that item.',
        );
        return;
      }
      case '/api/files/thumbnails': {
        if (
          !Array.isArray(value.paths) ||
          value.paths.length > MAX_THUMBNAIL_PATHS ||
          !value.paths.every((entry) => isPathValue(entry))
        ) {
          sendJson(res, 400, { ok: false, error: `paths must be an array of up to ${MAX_THUMBNAIL_PATHS} file paths.` });
          return;
        }
        if (typeof actions.filesThumbnails !== 'function') {
          sendJson(res, 500, { ok: false, error: 'File previews are not available.' });
          return;
        }
        await runFileAction(res, 'filesThumbnails', [value.paths], 'Could not load file previews.');
        return;
      }
      case '/api/files/prepare': {
        if (!isPathValue(value.path)) {
          sendJson(res, 400, { ok: false, error: 'path is required.' });
          return;
        }
        if (typeof actions.filesPrepare !== 'function') {
          sendJson(res, 500, { ok: false, error: 'Video preparation is not available.' });
          return;
        }
        await runFileAction(res, 'filesPrepare', [value.path], 'Could not prepare this video.');
        return;
      }
      case '/api/files/ticket': {
        if (!isPathValue(value.path)) {
          sendJson(res, 400, { ok: false, error: 'path is required.' });
          return;
        }
        if (value.download !== undefined && typeof value.download !== 'boolean') {
          sendJson(res, 400, { ok: false, error: 'download must be true or false.' });
          return;
        }
        if (typeof actions.filesOpenStream !== 'function') {
          sendJson(res, 500, { ok: false, error: 'File access is not available.' });
          return;
        }
        const issued = fileTickets.issue({ path: value.path, download: value.download === true });
        sendJson(res, 200, {
          ok: true,
          data: {
            ticket: issued.ticket,
            url: `/api/files/content?ticket=${issued.ticket}`,
            expiresAt: issued.expiresAt,
          },
        });
        return;
      }
      default:
        sendJson(res, 404, { ok: false, error: 'Unknown API endpoint.' });
    }
  }

  async function handleFileContent(req, res, url) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
      sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
      return;
    }

    const ticket = fileTickets.get(url.searchParams.get('ticket') || '');
    if (!ticket) {
      sendJson(res, 403, { ok: false, error: 'This file link has expired. Open the file again.' });
      return;
    }
    if (typeof actions.filesOpenStream !== 'function') {
      sendJson(res, 500, { ok: false, error: 'File access is not available.' });
      return;
    }
    if (activeStreams >= MAX_ACTIVE_STREAMS) {
      sendJson(res, 503, { ok: false, error: 'Too many open file streams. Try again in a moment.' });
      return;
    }

    let opened;
    try {
      opened = await actions.filesOpenStream(ticket.path, req.headers.range || null, {
        head: req.method === 'HEAD',
        download: ticket.download,
      });
    } catch (error) {
      sendFileError(res, error, 'Could not open the file.');
      return;
    }

    const meta = opened && opened.meta;
    const stream = opened && opened.stream;
    if (!meta || !Number.isInteger(meta.status) || !meta.headers) {
      if (stream) stream.destroy();
      sendJson(res, 500, { ok: false, error: 'Could not open the file.' });
      return;
    }

    res.writeHead(meta.status, {
      ...meta.headers,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Referrer-Policy': 'no-referrer',
    });

    if (req.method === 'HEAD' || !stream || meta.status === 416) {
      if (stream) stream.destroy();
      res.end();
      return;
    }

    activeStreams += 1;
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      activeStreams = Math.max(0, activeStreams - 1);
    };

    res.once('finish', finish);
    res.once('close', () => {
      stream.destroy();
      finish();
    });
    stream.once('error', (error) => {
      log.error('[lull] File stream failed:', error);
      finish();
      if (!res.headersSent) {
        sendFileError(res, error, 'Could not open the file.');
      } else if (!res.writableEnded) {
        res.destroy(error);
      }
    });
    stream.pipe(res);
  }

  async function handleApi(req, res, url) {
    const pathname = url.pathname;
    const ip = (req.socket && req.socket.remoteAddress) || 'unknown';

    if (pathname === '/api/pair') {
      if (req.method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return;
      }
      if (!pairAllowed(ip)) {
        sendJson(res, 429, { ok: false, error: 'Too many attempts. Try again in a few minutes.' });
        return;
      }

      const body = await readJsonBody(req);
      if (!body.ok) {
        sendJson(res, body.status, { ok: false, error: body.error });
        return;
      }

      const submitted = normalizePairCode(body.value.code);
      if (submitted.length === PAIR_CODE_LENGTH && safeEqual(submitted, credentials.pairCode)) {
        clearPairFailures(ip);
        sendJson(res, 200, { ok: true, token: credentials.token });
        return;
      }

      recordPairFailure(ip);
      sendJson(res, 401, { ok: false, error: 'Incorrect code.' });
      return;
    }

    // Media elements cannot send X-Lull-Token; the content route is
    // authenticated by an unguessable, path-scoped ticket instead.
    if (pathname === '/api/files/content') {
      await handleFileContent(req, res, url);
      return;
    }

    if (!safeEqual(req.headers['x-lull-token'], credentials.token)) {
      sendJson(res, 401, { ok: false, error: 'Not paired. Enter the code shown in Lull on your PC.' });
      return;
    }

    if (pathname.startsWith('/api/files/')) {
      await handleFilesApi(req, res, url);
      return;
    }

    if (pathname === '/api/state') {
      if (req.method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return;
      }
      sendJson(res, 200, { ok: true, state: getState() });
      return;
    }

    if (pathname === '/api/processes') {
      if (req.method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return;
      }
      if (typeof actions.listProcesses !== 'function') {
        sendJson(res, 500, { ok: false, error: 'Process manager is not available.' });
        return;
      }
      try {
        const data = await actions.listProcesses();
        sendJson(res, 200, { ok: true, data });
      } catch (error) {
        sendJson(res, error.statusCode || 500, {
          ok: false,
          error: error.message || 'Could not list processes.',
        });
      }
      return;
    }

    if (pathname === '/api/apps' || pathname === '/api/apps/icons') {
      if (req.method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return;
      }
      const handler = pathname === '/api/apps' ? actions.listApps : actions.listAppIcons;
      if (typeof handler !== 'function') {
        sendJson(res, 500, { ok: false, error: 'Desktop apps are not available.' });
        return;
      }
      try {
        const data = await handler();
        sendJson(res, 200, { ok: true, data });
      } catch (error) {
        sendJson(res, error && Number.isInteger(error.statusCode) ? error.statusCode : 500, {
          ok: false,
          error: error && error.message ? error.message : 'Could not load desktop apps.',
        });
      }
      return;
    }

    if (pathname === '/api/desktop/screenshot') {
      if (req.method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return;
      }
      if (typeof actions.captureDesktop !== 'function') {
        sendJson(res, 500, { ok: false, error: 'Desktop preview is not available.' });
        return;
      }
      try {
        const data = await actions.captureDesktop();
        sendJson(res, 200, { ok: true, data });
      } catch (error) {
        sendJson(res, error && Number.isInteger(error.statusCode) ? error.statusCode : 500, {
          ok: false,
          error: error && error.message ? error.message : 'Could not capture the desktop.',
        });
      }
      return;
    }

    if (pathname === '/api/apps/open' || pathname === '/api/apps/pin') {
      if (req.method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return;
      }
      const isPin = pathname === '/api/apps/pin';
      const handler = isPin ? actions.setAppPinned : actions.openApp;
      if (typeof handler !== 'function') {
        sendJson(res, 500, { ok: false, error: 'Desktop apps are not available.' });
        return;
      }
      const body = await readJsonBody(req);
      if (!body.ok) {
        sendJson(res, body.status, { ok: false, error: body.error });
        return;
      }
      const id = typeof body.value.id === 'string' ? body.value.id : '';
      const pinned = body.value.pinned;
      if (isPin && typeof pinned !== 'boolean') {
        sendJson(res, 400, { ok: false, error: 'pinned must be true or false.' });
        return;
      }
      try {
        const data = isPin ? await handler(id, pinned) : await handler(id);
        sendJson(res, 200, { ok: true, state: getState(), data });
      } catch (error) {
        sendJson(res, error && Number.isInteger(error.statusCode) ? error.statusCode : 500, {
          ok: false,
          error: error && error.message ? error.message : 'The app command failed.',
        });
      }
      return;
    }

    if (pathname === '/api/processes/detail' || pathname === '/api/processes/end') {
      if (req.method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return;
      }
      const body = await readJsonBody(req);
      if (!body.ok) {
        sendJson(res, body.status, { ok: false, error: body.error });
        return;
      }
      const pid = Number(body.value.pid);
      if (!Number.isInteger(pid) || pid <= 0) {
        sendJson(res, 400, { ok: false, error: 'Invalid process ID.' });
        return;
      }
      const handler =
        pathname === '/api/processes/detail' ? actions.processDetail : actions.endProcess;
      if (typeof handler !== 'function') {
        sendJson(res, 500, { ok: false, error: 'Process manager is not available.' });
        return;
      }
      try {
        const data = await handler(pid);
        sendJson(res, 200, { ok: true, data });
      } catch (error) {
        sendJson(res, error.statusCode || 500, {
          ok: false,
          error: error.message || 'The process command failed.',
        });
      }
      return;
    }

    if (pathname === '/api/mouse') {
      if (req.method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return;
      }
      if (typeof actions.mouseInput !== 'function') {
        sendJson(res, 500, { ok: false, error: 'Mouse control is not available.' });
        return;
      }
      const body = await readJsonBody(req);
      if (!body.ok) {
        sendJson(res, body.status, { ok: false, error: body.error });
        return;
      }
      await runAction(() => actions.mouseInput(body.value), res);
      return;
    }

    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
      return;
    }

    if (pathname === '/api/quit') {
      sendJson(res, 200, { ok: true, state: getState(), quitting: true });
      res.once('finish', () => {
        setTimeout(() => {
          try {
            const result = actions.quit();
            if (result && typeof result.catch === 'function') result.catch(() => {});
          } catch (error) {
            log.error('[lull] Remote quit failed:', error);
          }
        }, 120);
      });
      return;
    }

    switch (pathname) {
      case '/api/start': {
        const body = await readJsonBody(req);
        if (!body.ok) {
          sendJson(res, body.status, { ok: false, error: body.error });
          return;
        }
        const seconds = Number(body.value.seconds);
        if (!Number.isFinite(seconds) || seconds <= 0) {
          sendJson(res, 400, { ok: false, error: 'Choose a duration greater than zero.' });
          return;
        }
        await runAction(() => actions.start(seconds), res);
        return;
      }
      case '/api/extend': {
        const body = await readJsonBody(req);
        if (!body.ok) {
          sendJson(res, body.status, { ok: false, error: body.error });
          return;
        }
        const seconds = body.value.seconds === undefined ? 300 : Number(body.value.seconds);
        if (!Number.isFinite(seconds) || seconds <= 0) {
          sendJson(res, 400, { ok: false, error: 'Choose a positive number of seconds.' });
          return;
        }
        await runAction(() => actions.extend(seconds), res);
        return;
      }
      case '/api/pause':
        await runAction(() => actions.pause(), res);
        return;
      case '/api/resume':
        await runAction(() => actions.resume(), res);
        return;
      case '/api/cancel':
        await runAction(() => actions.cancel(), res);
        return;
      case '/api/displays-off':
        await runAction(() => actions.displaysOff(), res);
        return;
      case '/api/wake':
        await runAction(() => actions.wake(), res);
        return;
      case '/api/show':
        await runAction(() => actions.show(), res);
        return;
      default:
        sendJson(res, 404, { ok: false, error: 'Unknown API endpoint.' });
    }
  }

  async function serveStatic(req, res, route) {
    const filePath = route.absolute || path.join(REMOTE_DIR, route.file);
    let body;
    try {
      body = await fs.promises.readFile(filePath);
    } catch (error) {
      log.error('[lull] Missing remote web asset:', filePath, error.message);
      sendText(res, 404, 'Not found');
      return;
    }

    const headers = {
      'Content-Type': route.type,
      'Content-Length': body.length,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'DENY',
    };
    if (route.page) headers['Content-Security-Policy'] = PAGE_CSP;

    res.writeHead(200, headers);
    res.end(req.method === 'HEAD' ? undefined : body);
  }

  async function handle(req, res) {
    let url;
    try {
      url = new URL(req.url, 'http://localhost');
    } catch {
      sendText(res, 400, 'Bad request');
      return;
    }

    if (url.pathname.startsWith('/api/')) {
      await handleApi(req, res, url);
      return;
    }

    const route = STATIC_ROUTES[url.pathname];
    if (!route) {
      sendText(res, 404, 'Not found');
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
      sendText(res, 405, 'Method not allowed');
      return;
    }

    await serveStatic(req, res, route);
  }

  async function start() {
    if (starting) return starting;

    starting = (async () => {
      if (status.server) return { ok: true, port: status.port };

      const attempts = port === 0 ? 1 : MAX_PORT_ATTEMPTS;
      for (let i = 0; i < attempts; i += 1) {
        const tryPort = port === 0 ? 0 : port + i;
        const server = http.createServer((req, res) => {
          handle(req, res).catch((error) => {
            log.error('[lull] Remote request failed:', error);
            if (!res.headersSent) {
              sendJson(res, 500, { ok: false, error: 'Internal server error.' });
            } else {
              try {
                res.end();
              } catch {
                // Connection is already gone.
              }
            }
          });
        });

        try {
          await new Promise((resolve, reject) => {
            const onError = (error) => {
              server.removeListener('listening', onListening);
              reject(error);
            };
            const onListening = () => {
              server.removeListener('error', onError);
              resolve();
            };
            server.once('error', onError);
            server.once('listening', onListening);
            server.listen(tryPort, host);
          });

          status.server = server;
          const address = server.address();
          status.port = address && typeof address === 'object' ? address.port : tryPort;
          status.error = null;
          return { ok: true, port: status.port };
        } catch (error) {
          try {
            server.close();
          } catch {
            // Not listening; nothing to close.
          }
          if (error && error.code === 'EADDRINUSE' && i < attempts - 1) continue;
          status.error = error && error.message ? error.message : String(error);
          return { ok: false, error: status.error };
        }
      }

      status.error = status.error || 'Could not start the phone access server.';
      return { ok: false, error: status.error };
    })();

    return starting;
  }

  async function stop() {
    if (!status.server) return;
    const server = status.server;
    status.server = null;
    await new Promise((resolve) => {
      try {
        server.close(() => resolve());
      } catch {
        resolve();
      }
      if (typeof server.closeAllConnections === 'function') {
        try {
          server.closeAllConnections();
        } catch {
          // Ignore.
        }
      }
    });
  }

  function getCredentials() {
    return { token: credentials.token, pairCode: formatPairCode(credentials.pairCode) };
  }

  async function getInfo() {
    const running = Boolean(status.server && status.port);
    const urls = running ? await getLanUrls(status.port) : [];
    const baseUrl = urls.length > 0 ? urls[0] : '';
    const directUrl = baseUrl ? `${baseUrl}/?t=${credentials.token}` : '';
    let qrDataUrl = null;
    let warning = null;

    if (!running) {
      warning = status.error || 'The phone access server is not running.';
    } else if (!baseUrl) {
      warning = 'No local Wi-Fi or Ethernet address was found. Connect this PC to your network and reopen this panel.';
    }

    if (directUrl) {
      try {
        if (qrCache.text !== directUrl) {
          qrCache = {
            text: directUrl,
            dataUrl: await QRCode.toDataURL(directUrl, {
              errorCorrectionLevel: 'M',
              margin: 1,
              width: 480,
              color: { dark: '#0a0d14', light: '#ffffff' },
            }),
          };
        }
        qrDataUrl = qrCache.dataUrl;
      } catch (error) {
        log.error('[lull] Could not generate pairing QR code:', error.message);
        warning = 'Could not generate the pairing QR code. Use the address and code below.';
      }
    }

    return {
      running,
      port: status.port || (port || DEFAULT_PORT),
      error: status.error,
      warning,
      urls,
      baseUrl,
      directUrl,
      pairCode: formatPairCode(credentials.pairCode),
      qrDataUrl,
    };
  }

  return { start, stop, getInfo, getCredentials };
}

module.exports = {
  DEFAULT_PORT,
  PAIR_CODE_LENGTH,
  createRemoteControl,
  formatPairCode,
  normalizePairCode,
};
