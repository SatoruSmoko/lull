'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const HELPER_PATH = path.join(__dirname, '..', 'native', 'InputHelper.exe');
const COMMAND_TIMEOUT_MS = 3000;
const BUTTON_HOLD_TIMEOUT_MS = 30000;
const BUTTONS = new Set(['left', 'right', 'middle']);
const KEY_PATTERN = /^[a-z0-9]+(?:\+[a-z0-9]+)*$/;

function inputError(message, statusCode) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function clampRounded(value, min, max) {
  return Math.max(min, Math.min(max, Math.round(value)));
}

/**
 * Translate a validated phone input request into one InputHelper line.
 * Returns null for harmless no-ops (for example a zero-length move).
 * Throws an error with statusCode 400 for malformed requests.
 */
function buildCommand(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw inputError('Invalid input command.', 400);
  }

  const op = typeof payload.op === 'string' ? payload.op : '';

  switch (op) {
    case 'move': {
      if (!Number.isFinite(payload.dx) || !Number.isFinite(payload.dy)) {
        throw inputError('move needs numeric dx and dy.', 400);
      }
      const dx = clampRounded(payload.dx, -4096, 4096);
      const dy = clampRounded(payload.dy, -4096, 4096);
      if (dx === 0 && dy === 0) return null;
      return `move ${dx} ${dy}`;
    }
    case 'click': {
      const button = typeof payload.button === 'string' ? payload.button : '';
      if (!BUTTONS.has(button)) throw inputError('Invalid mouse button.', 400);
      const count = payload.count === undefined ? 1 : payload.count;
      if (!Number.isInteger(count) || count < 1 || count > 3) {
        throw inputError('Invalid click count.', 400);
      }
      return `click ${button} ${count}`;
    }
    case 'down':
    case 'up': {
      const button = typeof payload.button === 'string' ? payload.button : '';
      if (!BUTTONS.has(button)) throw inputError('Invalid mouse button.', 400);
      return `${op} ${button}`;
    }
    case 'wheel':
    case 'hwheel': {
      if (!Number.isFinite(payload.delta)) throw inputError('Scroll needs a numeric delta.', 400);
      const delta = clampRounded(payload.delta, -2400, 2400);
      if (delta === 0) return null;
      return `${op} ${delta}`;
    }
    case 'text': {
      if (typeof payload.text !== 'string') throw inputError('Text input needs text.', 400);
      if (payload.text.length > 500) throw inputError('Text is too long to type at once.', 400);
      if (payload.text.length === 0) return null;
      const encoded = Buffer.from(payload.text, 'utf8').toString('base64');
      return `text ${encoded}`;
    }
    case 'key': {
      if (typeof payload.key !== 'string') throw inputError('Key input needs a key name.', 400);
      const key = payload.key.trim().toLowerCase();
      if (key.length === 0 || key.length > 40 || !KEY_PATTERN.test(key)) {
        throw inputError('Invalid key name.', 400);
      }
      return `key ${key}`;
    }
    default:
      throw inputError('Unknown input command.', 400);
  }
}

/**
 * Keeps one hidden InputHelper process alive and sends it line commands.
 * Spawned lazily on first use so Lull has no extra process until the phone
 * remote's Mouse tab is actually used.
 */
function createInputController({
  helperPath = HELPER_PATH,
  log = console,
  spawnImpl = spawn,
  timeoutMs = COMMAND_TIMEOUT_MS,
  holdTimeoutMs = BUTTON_HOLD_TIMEOUT_MS,
} = {}) {
  let current = null;
  const heldButtons = new Set();
  let holdTimer = null;

  function clearHoldTimer() {
    if (holdTimer !== null) {
      clearTimeout(holdTimer);
      holdTimer = null;
    }
  }

  function scheduleHoldRelease() {
    clearHoldTimer();
    if (heldButtons.size === 0) return;
    holdTimer = setTimeout(() => {
      holdTimer = null;
      releaseHeldButtons();
    }, holdTimeoutMs);
    if (typeof holdTimer.unref === 'function') holdTimer.unref();
  }

  async function releaseHeldButtons() {
    const state = current;
    if (!state || state.exited || heldButtons.size === 0) return;
    const buttons = Array.from(heldButtons);
    heldButtons.clear();
    clearHoldTimer();
    for (const button of buttons) {
      try {
        await sendLine(`up ${button}`);
      } catch (error) {
        if (log && typeof log.warn === 'function') {
          log.warn('[lull] Could not release held mouse button:', error.message);
        }
      }
    }
  }

  function startHelper() {
    if (!fs.existsSync(helperPath)) {
      throw inputError('The input helper is missing. Rebuild it with "npm run build:helper".', 500);
    }

    let child;
    try {
      child = spawnImpl(helperPath, [], {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (error) {
      throw inputError(`Couldn't start the input helper: ${error.message}`, 500);
    }

    const state = { child, pending: [], buffer: '', exited: false };

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      if (state.exited) return;
      state.buffer += chunk;
      let newline = state.buffer.indexOf('\n');
      while (newline >= 0) {
        const line = state.buffer.slice(0, newline).trim();
        state.buffer = state.buffer.slice(newline + 1);
        newline = state.buffer.indexOf('\n');
        if (!line) continue;

        const waiter = state.pending.shift();
        if (!waiter) continue;
        clearTimeout(waiter.timer);
        try {
          const parsed = JSON.parse(line);
          if (parsed && parsed.ok === true) {
            waiter.resolve(parsed);
          } else {
            waiter.reject(
              inputError(parsed && parsed.error ? String(parsed.error) : 'Input helper failed.', 500),
            );
          }
        } catch {
          waiter.reject(inputError('Input helper returned an invalid response.', 500));
        }
      }
    });

    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      const text = String(chunk).trim();
      if (text && log && typeof log.warn === 'function') log.warn('[lull] Input helper:', text);
    });

    if (child.stdin && typeof child.stdin.on === 'function') {
      child.stdin.on('error', () => {
        // The exit handler below rejects anything pending.
      });
    }

    const fail = (message) => {
      if (state.exited) return;
      state.exited = true;
      if (current === state) current = null;
      if (current === null) {
        heldButtons.clear();
        clearHoldTimer();
      }
      const waiters = state.pending.splice(0);
      for (const waiter of waiters) {
        clearTimeout(waiter.timer);
        waiter.reject(inputError(message, 500));
      }
    };

    child.once('error', (error) => {
      fail(`Couldn't start the input helper: ${error.message}`);
    });
    child.once('exit', (code, signal) => {
      fail(`Input helper stopped unexpectedly (${code !== null ? `code ${code}` : signal || 'unknown'}).`);
    });

    current = state;
    return state;
  }

  function sendLine(line) {
    const state = current && !current.exited ? current : startHelper();
    return new Promise((resolve, reject) => {
      const waiter = { resolve, reject, timer: null };
      waiter.timer = setTimeout(() => {
        const index = state.pending.indexOf(waiter);
        if (index >= 0) state.pending.splice(index, 1);
        reject(inputError('Input helper timed out.', 500));
      }, timeoutMs);
      if (typeof waiter.timer.unref === 'function') waiter.timer.unref();

      state.pending.push(waiter);
      try {
        state.child.stdin.write(`${line}\n`);
      } catch (error) {
        const index = state.pending.indexOf(waiter);
        if (index >= 0) state.pending.splice(index, 1);
        clearTimeout(waiter.timer);
        reject(inputError(`Couldn't send the input command: ${error.message}`, 500));
      }
    });
  }

  async function handle(payload) {
    const line = buildCommand(payload);
    if (!line) return { ok: true };
    await sendLine(line);

    if (payload.op === 'down') {
      heldButtons.add(payload.button);
    } else if (payload.op === 'up') {
      heldButtons.delete(payload.button);
    }
    if (payload.op !== 'click' || heldButtons.size > 0) scheduleHoldRelease();
    return { ok: true };
  }

  function stop() {
    const state = current;
    current = null;
    clearHoldTimer();
    const releaseLines = Array.from(heldButtons, (button) => `up ${button}\n`).join('');
    heldButtons.clear();
    if (!state) return;
    state.exited = true;
    for (const waiter of state.pending.splice(0)) {
      clearTimeout(waiter.timer);
      waiter.reject(inputError('Lull is shutting down.', 500));
    }
    // Release any held button and let the helper exit on EOF before forcing it.
    try {
      if (releaseLines) state.child.stdin.write(releaseLines);
      state.child.stdin.end();
    } catch {
      // Ignore.
    }
    const killTimer = setTimeout(() => {
      try {
        state.child.kill();
      } catch {
        // Ignore.
      }
    }, 750);
    if (typeof killTimer.unref === 'function') killTimer.unref();
  }

  return {
    handle,
    stop,
    isRunning: () => Boolean(current && !current.exited),
  };
}

module.exports = { createInputController, buildCommand, HELPER_PATH };
