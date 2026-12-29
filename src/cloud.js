'use strict';

const http = require('node:http');
const https = require('node:https');
const { pipeline } = require('node:stream');

const DEFAULT_POLL_WAIT_MS = 20000;
const REGISTER_TIMEOUT_MS = 30000;
const STATE_TIMEOUT_MS = 10000;
const RESULT_TIMEOUT_MS = 10000;
const POLL_EXTRA_TIMEOUT_MS = 60000;
const MAX_BACKOFF_MS = 15000;

function normalizeBaseUrl(value) {
  const raw = String(value == null ? '' : value).trim();
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
    // Keep an optional path prefix (for example a reverse proxy sub-path).
    return parsed.toString().replace(/\/+$/, '');
  } catch {
    return '';
  }
}

function describeError(error, fallback) {
  if (!error) return fallback;
  if (error.name === 'AbortError') return 'Cloud relay request timed out.';
  return error.message ? error.message : String(error);
}

/**
 * Outbound connection from the desktop Lull app to a Render-hosted relay.
 *
 * The desktop never accepts inbound internet connections: it registers its
 * pairing code, pushes state, and long-polls for commands from the relay.
 */
function createCloudAgent({
  url,
  agentKey,
  pairCode,
  getState,
  actions,
  log = console,
  fetchImpl = globalThis.fetch,
  pollWaitMs = DEFAULT_POLL_WAIT_MS,
} = {}) {
  if (typeof getState !== 'function') throw new Error('createCloudAgent requires getState');
  if (!actions || typeof actions !== 'object') throw new Error('createCloudAgent requires actions');

  const baseUrl = normalizeBaseUrl(url);
  const key = String(agentKey == null ? '' : agentKey);
  const code = String(pairCode == null ? '' : pairCode).toUpperCase();
  const configError = !baseUrl
    ? url
      ? 'Cloud relay URL is invalid.'
      : 'Cloud relay is not configured.'
    : !key
      ? 'Cloud relay key is missing.'
      : !code
        ? 'Pairing code is missing.'
        : typeof fetchImpl !== 'function'
          ? 'Fetch is not available.'
          : null;
  const configured = configError === null;

  let stopped = true;
  let started = false;
  let connected = false;
  let registered = false;
  let lastError = configured ? null : configError;
  let lastSeenAt = 0;
  let pollAbort = null;
  let sleepTimer = null;
  let sleepResolve = null;
  let loopPromise = null;
  let statePushRunning = false;
  let pendingState = null;
  const activeUploads = new Set();

  function agentHeaders(json) {
    const headers = { 'X-Lull-Agent-Key': key };
    if (json) headers['Content-Type'] = 'application/json';
    return headers;
  }

  function markConnected() {
    connected = true;
    lastError = null;
    lastSeenAt = Date.now();
  }

  function markDisconnected(error) {
    connected = false;
    lastSeenAt = Date.now();
    lastError = describeError(error, 'Cloud relay unreachable.');
  }

  function sleep(ms) {
    return new Promise((resolve) => {
      sleepResolve = resolve;
      sleepTimer = setTimeout(() => {
        sleepTimer = null;
        sleepResolve = null;
        resolve();
      }, ms);
      if (sleepTimer.unref) sleepTimer.unref();
    });
  }

  function wakeSleep() {
    if (sleepTimer) clearTimeout(sleepTimer);
    sleepTimer = null;
    const resolve = sleepResolve;
    sleepResolve = null;
    if (resolve) resolve();
  }

  async function requestJson(pathname, { method = 'GET', body, timeoutMs = 15000, signal } = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    if (timer.unref) timer.unref();

    const onAbort = () => controller.abort();
    if (signal) {
      if (signal.aborted) controller.abort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }

    try {
      const response = await fetchImpl(`${baseUrl}${pathname}`, {
        method,
        headers: agentHeaders(body !== undefined),
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      });
      let data = null;
      try {
        data = await response.json();
      } catch {
        data = null;
      }
      return { response, data };
    } finally {
      clearTimeout(timer);
      if (signal) {
        if (typeof signal.removeEventListener === 'function') {
          signal.removeEventListener('abort', onAbort);
        }
      }
    }
  }

  async function flushStateQueue() {
    if (statePushRunning) return;
    statePushRunning = true;
    try {
      while (pendingState && !stopped && connected) {
        const snapshot = pendingState;
        pendingState = null;

        try {
          const { response, data } = await requestJson('/agent/state', {
            method: 'POST',
            body: { state: snapshot },
            timeoutMs: STATE_TIMEOUT_MS,
          });
          if (response.status === 401 || response.status === 403) {
            registered = false;
            markDisconnected('Cloud relay rejected the agent key.');
            break;
          }
          if (!response.ok || (data && data.ok === false)) {
            throw new Error((data && data.error) || `Relay state push failed (HTTP ${response.status}).`);
          }
          markConnected();
        } catch (error) {
          pendingState = null;
          markDisconnected(error);
          break;
        }
      }
    } finally {
      statePushRunning = false;
    }
  }

  function pushState(snapshot) {
    if (!configured || stopped) return;
    pendingState = snapshot;
    if (connected && !statePushRunning) flushStateQueue();
  }

  async function register() {
    const { response, data } = await requestJson('/agent/register', {
      method: 'POST',
      body: { pairCode: code },
      timeoutMs: REGISTER_TIMEOUT_MS,
    });
    if (response.status === 401 || response.status === 403) {
      throw new Error('Cloud relay rejected the agent key.');
    }
    if (!response.ok || !data || data.ok !== true) {
      throw new Error((data && data.error) || `Cloud relay registration failed (HTTP ${response.status}).`);
    }
    registered = true;
    markConnected();
    pushState(getState());
  }

  async function postResult(id, result) {
    const { response, data } = await requestJson('/agent/result', {
      method: 'POST',
      body: { id, ...result },
      timeoutMs: RESULT_TIMEOUT_MS,
    });
    if (response.status === 401 || response.status === 403) {
      registered = false;
      throw new Error('Cloud relay rejected the agent key.');
    }
    if (!response.ok || !data || data.ok !== true) {
      throw new Error((data && data.error) || `Relay result post failed (HTTP ${response.status}).`);
    }
    markConnected();
  }

  /**
   * Push raw file bytes for an open relay stream. Detached from the command
   * loop: the poller must keep serving timer/process commands while a video
   * is playing. Backpressure is end-to-end via stream.pipeline.
   */
  function startStreamUpload(streamId, stream, length) {
    if (!stream) return;
    if (stopped || !configured || typeof streamId !== 'string' || !streamId || !(length > 0)) {
      stream.destroy();
      return;
    }

    let target;
    try {
      target = new URL(`${baseUrl}/agent/stream/${encodeURIComponent(streamId)}`);
    } catch {
      stream.destroy();
      return;
    }
    const transport = target.protocol === 'https:' ? https : http;
    let uploadReq;
    try {
      uploadReq = transport.request(target, {
        method: 'POST',
        headers: {
          'X-Lull-Agent-Key': key,
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(length),
          Connection: 'keep-alive',
        },
      });
    } catch {
      stream.destroy();
      return;
    }

    const entry = { stream, uploadReq };
    activeUploads.add(entry);
    let removed = false;
    const cleanup = () => {
      if (removed) return;
      removed = true;
      activeUploads.delete(entry);
    };

    uploadReq.on('response', (response) => {
      // The relay answers after the bytes are piped. A non-2xx response means
      // the stream was already cancelled/expired on the relay; stop reading.
      response.resume();
      if (response.statusCode && response.statusCode >= 400) {
        stream.destroy();
      }
    });
    uploadReq.on('error', () => {
      stream.destroy();
      cleanup();
    });
    uploadReq.on('close', () => {
      cleanup();
    });
    stream.on('error', () => {
      uploadReq.destroy();
      cleanup();
    });

    pipeline(stream, uploadReq, (error) => {
      if (error) {
        stream.destroy();
        uploadReq.destroy();
      }
      cleanup();
    });
  }

  async function handleCommand(command) {
    if (!command || typeof command.id !== 'string' || typeof command.action !== 'string') return;
    const id = command.id;

    if (command.action === 'quit') {
      try {
        await postResult(id, { ok: true, state: getState(), quitting: true });
      } catch (error) {
        markDisconnected(error);
      }
      setTimeout(() => {
        try {
          if (typeof actions.quit === 'function') actions.quit();
        } catch (error) {
          log.error('[lull] Cloud quit failed:', error);
        }
      }, 150);
      return;
    }

    try {
      const handler = actions[command.action];
      if (typeof handler !== 'function') {
        await postResult(id, { ok: false, error: 'Unknown command.' });
        return;
      }
      const payload =
        command.payload && typeof command.payload === 'object' && !Array.isArray(command.payload)
          ? command.payload
          : {};
      const actionResult = await handler(payload);
      const result = { ok: true, state: getState() };
      // `stream` is a non-JSON Readable returned only by filesOpenStream.
      const stream = actionResult && actionResult.stream ? actionResult.stream : null;
      if (actionResult && typeof actionResult === 'object' && actionResult.data !== undefined) {
        result.data = actionResult.data;
      }
      try {
        await postResult(id, result);
      } catch (error) {
        if (stream) stream.destroy();
        throw error;
      }
      if (stream && command.action === 'filesOpenStream') {
        const headers = (result.data && result.data.headers) || {};
        const length = Number(headers['Content-Length']);
        startStreamUpload(payload.streamId, stream, Number.isFinite(length) ? length : 0);
      }
    } catch (error) {
      try {
        await postResult(id, {
          ok: false,
          error: error && error.message ? error.message : 'The command failed on the PC.',
          status: error && Number.isInteger(error.statusCode) ? error.statusCode : undefined,
        });
      } catch (postError) {
        markDisconnected(postError);
      }
    }
  }

  async function runLoop() {
    let backoff = 1000;

    while (!stopped) {
      try {
        if (!registered) await register();
        if (stopped) break;

        const controller = new AbortController();
        pollAbort = controller;

        let result;
        try {
          result = await requestJson(`/agent/commands?wait=${Math.max(0, Math.round(pollWaitMs))}`, {
            method: 'GET',
            signal: controller.signal,
            timeoutMs: Math.max(10000, pollWaitMs + POLL_EXTRA_TIMEOUT_MS),
          });
        } finally {
          pollAbort = null;
        }

        if (stopped) break;

        const { response, data } = result;
        if (response.status === 401 || response.status === 403) {
          registered = false;
          throw new Error('Cloud relay rejected the agent key.');
        }
        if (!response.ok || !data || data.ok !== true) {
          throw new Error((data && data.error) || `Cloud relay poll failed (HTTP ${response.status}).`);
        }

        markConnected();
        backoff = 1000;

        const commands = Array.isArray(data.commands) ? data.commands : [];
        for (const command of commands) {
          if (stopped) break;
          await handleCommand(command);
        }
      } catch (error) {
        if (stopped) break;
        registered = false;
        markDisconnected(error);
        await sleep(backoff);
        backoff = Math.min(Math.round(backoff * 1.7), MAX_BACKOFF_MS);
      }
    }
  }

  function start() {
    if (!configured) {
      return Promise.resolve(getInfo());
    }
    if (started) return loopPromise;
    started = true;
    stopped = false;
    connected = false;
    registered = false;
    lastError = null;
    loopPromise = runLoop()
      .catch((error) => {
        log.error('[lull] Cloud agent stopped unexpectedly:', error);
        markDisconnected(error);
      })
      .finally(() => {
        started = false;
        loopPromise = null;
      });
    return loopPromise;
  }

  function stop() {
    if (stopped) return;
    stopped = true;
    connected = false;
    registered = false;
    pendingState = null;
    for (const entry of activeUploads) {
      try {
        entry.stream.destroy();
      } catch {
        // Ignore.
      }
      try {
        entry.uploadReq.destroy();
      } catch {
        // Ignore.
      }
    }
    activeUploads.clear();
    if (pollAbort) {
      try {
        pollAbort.abort();
      } catch {
        // Ignore.
      }
      pollAbort = null;
    }
    wakeSleep();
  }

  function getInfo() {
    return {
      configured,
      connected,
      url: baseUrl,
      error: configured ? lastError : configError,
      lastSeenAt,
    };
  }

  return { configured, start, stop, getInfo, pushState };
}

module.exports = { createCloudAgent, normalizeBaseUrl, DEFAULT_POLL_WAIT_MS };
