'use strict';

/**
 * Lull cloud relay (Render web service).
 *
 * This process has no Windows powers of its own. It serves the phone web
 * remote over HTTPS and bridges it to the desktop Lull app on the PC, which
 * connects OUTBOUND via /agent/* endpoints. The desktop executes every
 * command locally (timers, display off/wake, power requests, processes,
 * desktop apps, desktop preview, mouse/keyboard input).
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { pipeline } = require('node:stream');
const { createTicketStore, TICKET_TTL_MS, MAX_TICKETS } = require('../src/files/tickets');
const { MAX_PATH_CHARS, MAX_NAME_CHARS } = require('../src/files/paths');

const REMOTE_DIR = path.join(__dirname, '..', 'src', 'remote');
const ASSETS_DIR = path.join(__dirname, '..', 'assets');

const PAIR_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const PAIR_CODE_LENGTH = 8;
const PAIR_MAX_FAILURES = 10;
const PAIR_WINDOW_MS = 5 * 60 * 1000;
const MAX_BODY_BYTES = 4096;
const MAX_FILE_BODY_BYTES = 32 * 1024;
const MAX_AGENT_RESULT_BYTES = 2 * 1024 * 1024;
const MAX_THUMBNAIL_PATHS = 30;
const MAX_POLL_WAIT_MS = 25000;
const DEFAULT_AGENT_ONLINE_MS = 45000;
const DEFAULT_COMMAND_TIMEOUT_MS = 10000;
const MAX_RELAY_STREAMS = 64;
const DEFAULT_UPLOAD_WAIT_MS = 30000;
const DEFAULT_META_WAIT_MS = 35000;
const ALLOWED_STREAM_HEADERS = new Set([
  'content-type',
  'content-length',
  'content-range',
  'accept-ranges',
  'content-disposition',
  'last-modified',
]);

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

const ACTIONS = {
  '/api/start': 'start',
  '/api/extend': 'extend',
  '/api/pause': 'pause',
  '/api/resume': 'resume',
  '/api/cancel': 'cancel',
  '/api/displays-off': 'displaysOff',
  '/api/wake': 'wake',
  '/api/show': 'show',
  '/api/processes/detail': 'processDetail',
  '/api/processes/end': 'endProcess',
  '/api/apps/open': 'openApp',
  '/api/apps/pin': 'setAppPinned',
  '/api/mouse': 'mouseInput',
  '/api/quit': 'quit',
};

function normalizePairCode(value) {
  return String(value == null ? '' : value)
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a == null ? '' : a));
  const right = Buffer.from(String(b == null ? '' : b));
  if (left.length !== right.length) {
    crypto.timingSafeEqual(left, left);
    return false;
  }
  return crypto.timingSafeEqual(left, right);
}

function sendJson(res, status, payload) {
  if (res.writableEnded) return;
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
  if (res.writableEnded) return;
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

    req.on('error', () => finish({ ok: false, status: 400, error: 'Request failed.' }));
  });
}

function sanitizeState(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const modes = new Set(['idle', 'running', 'paused', 'off']);
  const mode = modes.has(raw.mode) ? raw.mode : 'idle';
  const num = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);
  const endAt = raw.endAt === null || raw.endAt === undefined ? null : Number(raw.endAt);
  const displayStates = new Set(['on', 'off', 'dimmed', 'unknown']);
  const displayState = displayStates.has(raw.displayState) ? raw.displayState : 'unknown';
  const displayStateAt =
    typeof raw.displayStateAt === 'string' ? raw.displayStateAt.slice(0, 64) : null;
  return {
    mode,
    totalMs: Math.max(0, num(raw.totalMs)),
    remainingMs: Math.max(0, num(raw.remainingMs)),
    endAt: Number.isFinite(endAt) ? endAt : null,
    error: typeof raw.error === 'string' ? raw.error.slice(0, 500) : null,
    displayState,
    displayStateAt,
  };
}

function createRelayServer({
  agentKey,
  log = console,
  commandTimeoutMs = DEFAULT_COMMAND_TIMEOUT_MS,
  agentOnlineMs = DEFAULT_AGENT_ONLINE_MS,
  uploadWaitMs = DEFAULT_UPLOAD_WAIT_MS,
  metaWaitMs = DEFAULT_META_WAIT_MS,
} = {}) {
  if (typeof agentKey !== 'string' || agentKey.length === 0) {
    throw new Error('createRelayServer requires an agentKey');
  }

  const startedAt = Date.now();
  const agent = {
    pairCode: null,
    latestState: null,
    lastSeenAt: 0,
  };
  const phoneTokens = new Set();
  const pairAttempts = new Map();
  const pending = new Map();
  const waiters = [];
  const commandQueue = [];
  const fileTickets = createTicketStore({ ttlMs: TICKET_TTL_MS, max: MAX_TICKETS });
  const pendingStreams = new Map();

  function markAgentSeen() {
    agent.lastSeenAt = Date.now();
  }

  function isAgentOnline(now = Date.now()) {
    return agent.lastSeenAt > 0 && now - agent.lastSeenAt <= agentOnlineMs;
  }

  function isPhoneAuthorized(req) {
    const token = req.headers['x-lull-token'];
    return typeof token === 'string' && phoneTokens.has(token);
  }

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

  function issuePhoneToken() {
    if (phoneTokens.size >= 100) {
      const oldest = phoneTokens.values().next().value;
      if (oldest) phoneTokens.delete(oldest);
    }
    const token = crypto.randomBytes(24).toString('hex');
    phoneTokens.add(token);
    return token;
  }

  function enqueueCommand(action, payload) {
    const id = crypto.randomUUID();
    const command = { id, action, payload };

    return new Promise((resolve) => {
      const timeout = setTimeout(() => {
        pending.delete(id);
        const index = commandQueue.indexOf(command);
        if (index >= 0) commandQueue.splice(index, 1);
        resolve({ ok: false, status: 504, error: 'Lull on your PC did not respond in time. Try again.' });
      }, commandTimeoutMs);
      if (timeout.unref) timeout.unref();

      pending.set(id, {
        resolve(result) {
          clearTimeout(timeout);
          pending.delete(id);
          resolve(result);
        },
      });

      if (waiters.length > 0) {
        const waiter = waiters.shift();
        waiter.send([command]);
      } else {
        commandQueue.push(command);
      }
    });
  }

  // -------------------------------------------------------------------------
  // Agent endpoints (desktop Lull)
  // -------------------------------------------------------------------------

  function agentAuthorized(req) {
    return safeEqual(req.headers['x-lull-agent-key'], agentKey);
  }

  // -------------------------------------------------------------------------
  // File streaming tunnel (phone ticket -> relay -> agent raw upload)
  // -------------------------------------------------------------------------

  const STREAM_SECURITY_HEADERS = {
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Referrer-Policy': 'no-referrer',
  };

  function cleanupStream(entry, { reject = false, destroyUpload = false, destroyResponse = false } = {}) {
    if (!entry || entry.finished) return;
    entry.finished = true;
    if (entry.uploadTimer) {
      clearTimeout(entry.uploadTimer);
      entry.uploadTimer = null;
    }
    if (entry.overallTimer) {
      clearTimeout(entry.overallTimer);
      entry.overallTimer = null;
    }
    pendingStreams.delete(entry.streamId);
    if (reject && entry.rejectMeta) {
      try {
        entry.rejectMeta(new Error('The file stream was cancelled.'));
      } catch {
        // Promise may already be settled.
      }
    }
    if (destroyUpload && entry.uploadReq) {
      try {
        entry.uploadReq.destroy();
      } catch {
        // Ignore.
      }
    }
    if (destroyResponse && entry.res && !entry.res.writableEnded) {
      try {
        entry.res.destroy();
      } catch {
        // Ignore.
      }
    }
  }

  async function handleAgentStream(req, res, url) {
    if (req.method !== 'POST') {
      req.resume();
      sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
      return;
    }

    let streamId = '';
    try {
      streamId = decodeURIComponent(url.pathname.slice('/agent/stream/'.length));
    } catch {
      streamId = '';
    }
    const entry = pendingStreams.get(streamId);
    if (!entry || entry.finished) {
      req.pause();
      sendJson(res, 404, { ok: false, error: 'Unknown or expired file stream.' });
      res.once('finish', () => {
        try {
          req.destroy();
        } catch {
          // Ignore.
        }
      });
      return;
    }

    if (entry.uploadReq) {
      req.pause();
      sendJson(res, 409, { ok: false, error: 'A stream upload is already in progress.' });
      res.once('finish', () => {
        try {
          req.destroy();
        } catch {
          // Ignore.
        }
      });
      return;
    }

    if (!entry.meta) {
      try {
        await entry.metaReady;
      } catch {
        sendJson(res, 410, { ok: false, error: 'The file stream was cancelled.' });
        res.once('finish', () => {
          try {
            req.destroy();
          } catch {
            // Ignore.
          }
        });
        return;
      }
    }

    if (entry.finished || !entry.meta) {
      req.pause();
      sendJson(res, 410, { ok: false, error: 'The file stream was cancelled.' });
      res.once('finish', () => {
        try {
          req.destroy();
        } catch {
          // Ignore.
        }
      });
      return;
    }

    if (entry.uploadTimer) {
      clearTimeout(entry.uploadTimer);
      entry.uploadTimer = null;
    }
    if (entry.overallTimer) {
      clearTimeout(entry.overallTimer);
      entry.overallTimer = null;
    }
    entry.uploadReq = req;

    const expectedLength = Number(entry.meta.headers['content-length']);
    if (
      req.headers['content-length'] !== undefined &&
      (!Number.isFinite(expectedLength) || Number(req.headers['content-length']) !== expectedLength)
    ) {
      try {
        req.destroy();
      } catch {
        // Ignore.
      }
      cleanupStream(entry, { reject: true, destroyResponse: true });
      return;
    }

    pipeline(req, entry.res, (error) => {
      if (error) {
        cleanupStream(entry, { reject: true, destroyResponse: !entry.res.writableEnded });
      } else {
        cleanupStream(entry, {});
      }
      if (!res.writableEnded && !res.destroyed) {
        try {
          if (error) sendJson(res, 500, { ok: false, error: 'The file stream was interrupted.' });
          else sendJson(res, 200, { ok: true });
        } catch {
          try {
            res.end();
          } catch {
            // Ignore.
          }
        }
      } else {
        try {
          res.end();
        } catch {
          // Ignore.
        }
      }
    });
  }

  async function handleRelayFileContent(req, res, url) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
      sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
      return;
    }

    const ticketRecord = fileTickets.get(url.searchParams.get('ticket') || '');
    if (!ticketRecord) {
      sendJson(res, 403, { ok: false, error: 'This file link has expired. Open the file again.' });
      return;
    }
    if (!isAgentOnline()) {
      sendJson(res, 503, {
        ok: false,
        error: 'Lull on your PC is offline. Make sure Lull is running and connected to the relay.',
      });
      return;
    }
    if (pendingStreams.size >= MAX_RELAY_STREAMS) {
      sendJson(res, 503, { ok: false, error: 'Too many open file streams. Try again in a moment.' });
      return;
    }

    const streamId = crypto.randomUUID();
    const isHead = req.method === 'HEAD';
    let resolveMeta;
    let rejectMeta;
    const metaReady = new Promise((resolve, reject) => {
      resolveMeta = resolve;
      rejectMeta = reject;
    });
    metaReady.catch(() => {});

    const entry = {
      streamId,
      res,
      meta: null,
      resolveMeta,
      rejectMeta,
      metaReady,
      uploadReq: null,
      uploadTimer: null,
      overallTimer: null,
      finished: false,
      aborted: false,
    };
    pendingStreams.set(streamId, entry);

    res.once('close', () => {
      if (entry.finished) return;
      if (res.writableEnded) {
        cleanupStream(entry, {});
      } else {
        entry.aborted = true;
        cleanupStream(entry, { reject: true, destroyUpload: true });
      }
    });

    entry.overallTimer = setTimeout(() => {
      if (!entry.finished && !entry.meta) {
        cleanupStream(entry, { reject: true, destroyUpload: true, destroyResponse: true });
      }
    }, metaWaitMs);
    if (entry.overallTimer.unref) entry.overallTimer.unref();

    let result;
    try {
      result = await enqueueCommand('filesOpenStream', {
        streamId,
        path: ticketRecord.path,
        range: req.headers.range || null,
        head: isHead,
        download: ticketRecord.download === true,
      });
    } catch {
      cleanupStream(entry, { reject: true, destroyResponse: true });
      if (!res.writableEnded && !res.destroyed) {
        sendJson(res, 500, { ok: false, error: 'Could not open the file.' });
      }
      return;
    }

    // The phone aborted or the timeout fired while we were waiting.
    if (entry.finished) return;

    if (!result || !result.ok) {
      const status = result && Number.isInteger(result.status) ? result.status : 500;
      const message = (result && result.error) || 'Could not open the file.';
      cleanupStream(entry, { reject: true });
      sendJson(res, status, { ok: false, error: message });
      return;
    }

    const raw = result.data;
    if (
      !raw ||
      typeof raw !== 'object' ||
      ![200, 206, 416].includes(raw.status) ||
      !raw.headers ||
      typeof raw.headers !== 'object' ||
      Array.isArray(raw.headers)
    ) {
      cleanupStream(entry, { reject: true });
      sendJson(res, 502, { ok: false, error: 'Could not open the file.' });
      return;
    }

    const headers = {};
    for (const [name, value] of Object.entries(raw.headers)) {
      const lower = name.toLowerCase();
      if (!ALLOWED_STREAM_HEADERS.has(lower)) continue;
      if (typeof value !== 'string' || /[\r\n]/.test(value)) {
        cleanupStream(entry, { reject: true });
        sendJson(res, 502, { ok: false, error: 'Could not open the file.' });
        return;
      }
      headers[lower] = value;
    }

    const length = Number(headers['content-length']);
    if (!headers['content-length'] || !Number.isInteger(length) || length < 0) {
      cleanupStream(entry, { reject: true });
      sendJson(res, 502, { ok: false, error: 'Could not open the file.' });
      return;
    }

    const meta = { status: raw.status, headers };
    entry.meta = meta;
    resolveMeta(meta);
    if (entry.overallTimer) {
      clearTimeout(entry.overallTimer);
      entry.overallTimer = null;
    }

    const needsUpload = !isHead && meta.status !== 416 && length > 0;
    if (!needsUpload) {
      cleanupStream(entry, {});
      try {
        res.writeHead(meta.status, { ...headers, ...STREAM_SECURITY_HEADERS });
        res.end();
      } catch {
        try {
          res.destroy();
        } catch {
          // Ignore.
        }
      }
      return;
    }

    try {
      res.writeHead(meta.status, { ...headers, ...STREAM_SECURITY_HEADERS });
      res.flushHeaders();
    } catch {
      cleanupStream(entry, { reject: true, destroyUpload: true, destroyResponse: true });
      return;
    }

    entry.uploadTimer = setTimeout(() => {
      if (!entry.finished && !entry.uploadReq) {
        cleanupStream(entry, { reject: true, destroyUpload: true, destroyResponse: true });
      }
    }, uploadWaitMs);
    if (entry.uploadTimer.unref) entry.uploadTimer.unref();
  }

  async function handleAgent(req, res, url) {
    if (!agentAuthorized(req)) {
      sendJson(res, 401, { ok: false, error: 'Invalid agent key.' });
      return;
    }
    markAgentSeen();

    if (url.pathname.startsWith('/agent/stream/')) {
      await handleAgentStream(req, res, url);
      return;
    }

    if (url.pathname === '/agent/register') {
      if (req.method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return;
      }
      const body = await readJsonBody(req);
      if (!body.ok) {
        sendJson(res, body.status, { ok: false, error: body.error });
        return;
      }
      const pairCode = normalizePairCode(body.value.pairCode);
      if (pairCode.length !== PAIR_CODE_LENGTH) {
        sendJson(res, 400, { ok: false, error: 'pairCode must be 8 characters.' });
        return;
      }
      if (agent.pairCode && agent.pairCode !== pairCode) {
        // Rotating the code invalidates phones paired with the old code.
        phoneTokens.clear();
      }
      agent.pairCode = pairCode;
      sendJson(res, 200, { ok: true });
      return;
    }

    if (url.pathname === '/agent/state') {
      if (req.method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return;
      }
      const body = await readJsonBody(req);
      if (!body.ok) {
        sendJson(res, body.status, { ok: false, error: body.error });
        return;
      }
      const nextState = sanitizeState(body.value.state);
      if (!nextState) {
        sendJson(res, 400, { ok: false, error: 'state is required.' });
        return;
      }
      agent.latestState = nextState;
      sendJson(res, 200, { ok: true });
      return;
    }

    if (url.pathname === '/agent/commands') {
      if (req.method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return;
      }
      const requestedWait = Number(url.searchParams.get('wait'));
      const waitMs = Number.isFinite(requestedWait)
        ? Math.max(0, Math.min(MAX_POLL_WAIT_MS, Math.round(requestedWait)))
        : 20000;

      if (commandQueue.length > 0) {
        const commands = commandQueue.splice(0, commandQueue.length);
        sendJson(res, 200, { ok: true, commands });
        return;
      }
      if (waitMs === 0) {
        sendJson(res, 200, { ok: true, commands: [] });
        return;
      }

      let finished = false;
      const waiter = {
        res,
        timer: null,
        send(commands) {
          if (finished) return;
          finished = true;
          clearTimeout(waiter.timer);
          markAgentSeen();
          sendJson(res, 200, { ok: true, commands });
        },
      };

      waiter.timer = setTimeout(() => {
        if (finished) return;
        finished = true;
        const index = waiters.indexOf(waiter);
        if (index >= 0) waiters.splice(index, 1);
        markAgentSeen();
        sendJson(res, 200, { ok: true, commands: [] });
      }, waitMs);
      if (waiter.timer.unref) waiter.timer.unref();

      const cleanup = () => {
        if (finished) return;
        finished = true;
        clearTimeout(waiter.timer);
        const index = waiters.indexOf(waiter);
        if (index >= 0) waiters.splice(index, 1);
      };
      res.once('close', cleanup);

      waiters.push(waiter);
      return;
    }

    if (url.pathname === '/agent/result') {
      if (req.method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return;
      }
      const body = await readJsonBody(req, MAX_AGENT_RESULT_BYTES);
      if (!body.ok) {
        sendJson(res, body.status, { ok: false, error: body.error });
        return;
      }
      const id = typeof body.value.id === 'string' ? body.value.id : '';
      if (!id) {
        sendJson(res, 400, { ok: false, error: 'id is required.' });
        return;
      }
      const nextState = sanitizeState(body.value.state);
      if (nextState) agent.latestState = nextState;

      const entry = pending.get(id);
      if (entry) {
        const status = Number(body.value.status);
        entry.resolve({
          ok: body.value.ok === true,
          state: nextState,
          error: typeof body.value.error === 'string' ? body.value.error : undefined,
          quitting: body.value.quitting === true,
          data: body.value.data !== undefined ? body.value.data : undefined,
          status: Number.isInteger(status) ? status : undefined,
        });
      }
      sendJson(res, 200, { ok: true });
      return;
    }

    sendJson(res, 404, { ok: false, error: 'Unknown agent endpoint.' });
  }

  // -------------------------------------------------------------------------
  // Phone API (same contract as the LAN remote)
  // -------------------------------------------------------------------------

  function validPhonePath(value) {
    return typeof value === 'string' && value.length > 0 && value.length <= MAX_PATH_CHARS;
  }

  async function runRelayFileCommand(res, action, payload, fallback) {
    if (!isAgentOnline()) {
      sendJson(res, 503, {
        ok: false,
        error: 'Lull on your PC is offline. Make sure Lull is running and connected to the relay.',
      });
      return;
    }
    const result = await enqueueCommand(action, payload);
    if (!result.ok) {
      sendJson(res, result.status || 500, {
        ok: false,
        error: result.error || fallback,
      });
      return;
    }
    sendJson(res, 200, { ok: true, data: result.data !== undefined ? result.data : null });
  }

  async function handleRelayFilesPhone(req, res, url) {
    const pathname = url.pathname;

    if (pathname === '/api/files/roots') {
      if (req.method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return;
      }
      await runRelayFileCommand(res, 'filesRoots', {}, 'Could not load folders.');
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
        if (!validPhonePath(value.path)) {
          sendJson(res, 400, { ok: false, error: 'path is required.' });
          return;
        }
        await runRelayFileCommand(res, 'filesList', { path: value.path }, 'Could not open this folder.');
        return;
      }
      case '/api/files/stat': {
        if (!validPhonePath(value.path)) {
          sendJson(res, 400, { ok: false, error: 'path is required.' });
          return;
        }
        await runRelayFileCommand(res, 'filesStat', { path: value.path }, 'Could not read that item.');
        return;
      }
      case '/api/files/text': {
        if (!validPhonePath(value.path)) {
          sendJson(res, 400, { ok: false, error: 'path is required.' });
          return;
        }
        await runRelayFileCommand(res, 'filesText', { path: value.path }, 'Could not read that file.');
        return;
      }
      case '/api/files/rename': {
        if (!validPhonePath(value.path)) {
          sendJson(res, 400, { ok: false, error: 'path is required.' });
          return;
        }
        if (typeof value.name !== 'string' || value.name.length === 0 || value.name.length > MAX_NAME_CHARS) {
          sendJson(res, 400, { ok: false, error: 'name is required.' });
          return;
        }
        await runRelayFileCommand(
          res,
          'filesRename',
          { path: value.path, name: value.name },
          'Could not rename that item.',
        );
        return;
      }
      case '/api/files/move': {
        if (!validPhonePath(value.source) || !validPhonePath(value.destinationDir)) {
          sendJson(res, 400, { ok: false, error: 'source and destinationDir are required.' });
          return;
        }
        const conflict = value.conflict === undefined ? 'error' : value.conflict;
        if (conflict !== 'error' && conflict !== 'rename') {
          sendJson(res, 400, { ok: false, error: "conflict must be 'error' or 'rename'." });
          return;
        }
        await runRelayFileCommand(
          res,
          'filesMove',
          { source: value.source, destinationDir: value.destinationDir, conflict },
          'Could not move that item.',
        );
        return;
      }
      case '/api/files/thumbnails': {
        if (
          !Array.isArray(value.paths) ||
          value.paths.length > MAX_THUMBNAIL_PATHS ||
          !value.paths.every((entry) => validPhonePath(entry))
        ) {
          sendJson(res, 400, {
            ok: false,
            error: `paths must be an array of up to ${MAX_THUMBNAIL_PATHS} file paths.`,
          });
          return;
        }
        await runRelayFileCommand(
          res,
          'filesThumbnails',
          { paths: value.paths },
          'Could not load file previews.',
        );
        return;
      }
      case '/api/files/prepare': {
        if (!validPhonePath(value.path)) {
          sendJson(res, 400, { ok: false, error: 'path is required.' });
          return;
        }
        await runRelayFileCommand(
          res,
          'filesPrepare',
          { path: value.path },
          'Could not prepare this video.',
        );
        return;
      }
      case '/api/files/ticket': {
        if (!validPhonePath(value.path)) {
          sendJson(res, 400, { ok: false, error: 'path is required.' });
          return;
        }
        if (value.download !== undefined && typeof value.download !== 'boolean') {
          sendJson(res, 400, { ok: false, error: 'download must be true or false.' });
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

  async function handlePhoneApi(req, res, url) {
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
      if (!agent.pairCode) {
        sendJson(res, 503, {
          ok: false,
          error: "Lull on the PC hasn't connected to the relay yet. Make sure Lull is running with cloud access.",
        });
        return;
      }
      const submitted = normalizePairCode(body.value.code);
      if (submitted.length === PAIR_CODE_LENGTH && safeEqual(submitted, agent.pairCode)) {
        pairAttempts.delete(ip);
        sendJson(res, 200, { ok: true, token: issuePhoneToken() });
        return;
      }
      recordPairFailure(ip);
      sendJson(res, 401, { ok: false, error: 'Incorrect code.' });
      return;
    }

    // HTML media elements cannot send X-Lull-Token; content is authorized
    // only by a path-scoped bearer ticket issued by POST /api/files/ticket.
    if (pathname === '/api/files/content') {
      await handleRelayFileContent(req, res, url);
      return;
    }

    if (!isPhoneAuthorized(req)) {
      sendJson(res, 401, { ok: false, error: 'Not paired. Enter the code shown in Lull on your PC.' });
      return;
    }

    if (pathname.startsWith('/api/files/')) {
      await handleRelayFilesPhone(req, res, url);
      return;
    }

    if (pathname === '/api/state') {
      if (req.method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return;
      }
      if (!isAgentOnline()) {
        sendJson(res, 503, { ok: false, error: 'Lull on your PC is offline.' });
        return;
      }
      if (!agent.latestState) {
        sendJson(res, 503, { ok: false, error: 'Lull on your PC is still connecting.' });
        return;
      }
      sendJson(res, 200, { ok: true, state: agent.latestState });
      return;
    }

    if (pathname === '/api/processes') {
      if (req.method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return;
      }
      if (!isAgentOnline()) {
        sendJson(res, 503, { ok: false, error: 'Lull on your PC is offline.' });
        return;
      }
      const result = await enqueueCommand('listProcesses', {});
      if (!result.ok) {
        sendJson(res, result.status || 500, {
          ok: false,
          error: result.error || 'Could not list processes on the PC.',
        });
        return;
      }
      sendJson(res, 200, { ok: true, data: result.data !== undefined ? result.data : null });
      return;
    }

    if (
      pathname === '/api/apps' ||
      pathname === '/api/apps/icons' ||
      pathname === '/api/desktop/screenshot'
    ) {
      if (req.method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return;
      }
      if (!isAgentOnline()) {
        sendJson(res, 503, { ok: false, error: 'Lull on your PC is offline.' });
        return;
      }
      const command =
        pathname === '/api/desktop/screenshot'
          ? 'captureDesktop'
          : pathname === '/api/apps/icons'
            ? 'listAppIcons'
            : 'listApps';
      const result = await enqueueCommand(command, {});
      if (!result.ok) {
        sendJson(res, result.status || 500, {
          ok: false,
          error:
            result.error ||
            (pathname === '/api/desktop/screenshot'
              ? 'Could not capture the desktop.'
              : 'Could not list desktop apps on the PC.'),
        });
        return;
      }
      sendJson(res, 200, { ok: true, data: result.data !== undefined ? result.data : null });
      return;
    }

    const action = ACTIONS[pathname];
    if (!action) {
      sendJson(res, 404, { ok: false, error: 'Unknown API endpoint.' });
      return;
    }
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
      return;
    }

    const body = await readJsonBody(req);
    if (!body.ok) {
      sendJson(res, body.status, { ok: false, error: body.error });
      return;
    }

    let payload = {};
    let isProcessAction = false;
    let isAppAction = false;
    if (pathname === '/api/start') {
      const seconds = Number(body.value.seconds);
      if (!Number.isFinite(seconds) || seconds <= 0) {
        sendJson(res, 400, { ok: false, error: 'Choose a duration greater than zero.' });
        return;
      }
      payload = { seconds };
    } else if (pathname === '/api/extend') {
      const seconds = body.value.seconds === undefined ? 300 : Number(body.value.seconds);
      if (!Number.isFinite(seconds) || seconds <= 0) {
        sendJson(res, 400, { ok: false, error: 'Choose a positive number of seconds.' });
        return;
      }
      payload = { seconds };
    } else if (pathname === '/api/processes/detail' || pathname === '/api/processes/end') {
      const pid = Number(body.value.pid);
      if (!Number.isInteger(pid) || pid <= 0) {
        sendJson(res, 400, { ok: false, error: 'Invalid process ID.' });
        return;
      }
      payload = { pid };
      isProcessAction = true;
    } else if (pathname === '/api/apps/open' || pathname === '/api/apps/pin') {
      const id = typeof body.value.id === 'string' ? body.value.id : '';
      if (!/^[a-f0-9]{12}$/.test(id)) {
        sendJson(res, 400, { ok: false, error: 'Invalid app ID.' });
        return;
      }
      if (pathname === '/api/apps/pin') {
        if (typeof body.value.pinned !== 'boolean') {
          sendJson(res, 400, { ok: false, error: 'pinned must be true or false.' });
          return;
        }
        payload = { id, pinned: body.value.pinned };
      } else {
        payload = { id };
      }
      isAppAction = true;
    } else if (pathname === '/api/mouse') {
      payload = body.value;
    }

    if (!isAgentOnline()) {
      sendJson(res, 503, {
        ok: false,
        error: 'Lull on your PC is offline. Make sure Lull is running and connected to the relay.',
      });
      return;
    }

    const result = await enqueueCommand(action, payload);
    if (!result.ok) {
      sendJson(res, result.status || 500, { ok: false, error: result.error || 'The command failed on the PC.' });
      return;
    }

    if (isProcessAction || isAppAction) {
      sendJson(res, 200, { ok: true, data: result.data !== undefined ? result.data : null });
      return;
    }

    const response = { ok: true, state: agent.latestState || result.state || null };
    if (result.quitting) response.quitting = true;
    sendJson(res, 200, response);
  }

  // -------------------------------------------------------------------------
  // Static remote web app + health check
  // -------------------------------------------------------------------------

  async function serveStatic(req, res, route) {
    const filePath = route.absolute || path.join(REMOTE_DIR, route.file);
    let body;
    try {
      body = await fs.promises.readFile(filePath);
    } catch (error) {
      log.error('[lull-relay] Missing web asset:', filePath, error.message);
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

    if (url.pathname.startsWith('/agent/')) {
      await handleAgent(req, res, url);
      return;
    }

    if (url.pathname.startsWith('/api/')) {
      await handlePhoneApi(req, res, url);
      return;
    }

    if (url.pathname === '/healthz') {
      sendJson(res, 200, {
        ok: true,
        service: 'lull-relay',
        agentConnected: isAgentOnline(),
        hasPairingCode: Boolean(agent.pairCode),
        hasState: Boolean(agent.latestState),
        uptimeSec: Math.round((Date.now() - startedAt) / 1000),
      });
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

  const server = http.createServer((req, res) => {
    handle(req, res).catch((error) => {
      log.error('[lull-relay] Request failed:', error);
      if (!res.headersSent) {
        sendJson(res, 500, { ok: false, error: 'Internal server error.' });
      } else {
        try {
          res.end();
        } catch {
          // Connection already gone.
        }
      }
    });
  });

  // Node's default requestTimeout is 5 minutes for receiving a complete
  // request. A long /agent/stream/:id upload must not be cut off mid-video.
  server.requestTimeout = 0;

  async function stop() {
    for (const entry of Array.from(pendingStreams.values())) {
      cleanupStream(entry, { reject: true, destroyUpload: true, destroyResponse: true });
    }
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

  function getInfo() {
    return {
      agentConnected: isAgentOnline(),
      hasPairingCode: Boolean(agent.pairCode),
      hasState: Boolean(agent.latestState),
    };
  }

  return { server, stop, getInfo, agent, phoneTokens };
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 10000;
  const agentKey = process.env.AGENT_KEY || '';
  if (!agentKey) {
    console.error('[lull-relay] AGENT_KEY environment variable is required.');
    process.exit(1);
  }

  const relay = createRelayServer({ agentKey });
  relay.server.listen(port, '0.0.0.0', () => {
    console.log(`[lull-relay] Listening on port ${port}`);
  });

  const shutdown = () => {
    relay.stop().then(() => process.exit(0));
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

module.exports = { createRelayServer };
