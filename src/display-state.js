'use strict';

const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const { spawn } = require('node:child_process');

const HELPER_PATH = path.join(__dirname, '..', 'native', 'DisplayState.exe');
const VALID_STATES = new Set(['on', 'off', 'dimmed']);
const RESTART_DELAY_MS = 1500;

/**
 * Watches the real Windows console display state through DisplayState.exe
 * (GUID_CONSOLE_DISPLAY_STATE). Reports are pushed to onChange(state, at) and
 * kept in getState(). If the helper crashes it is restarted; the helper emits
 * the current state as soon as it registers, so no separate poll is needed.
 */
function createDisplayStateMonitor({
  helperPath = HELPER_PATH,
  spawnImpl = spawn,
  log = console,
  onChange = () => {},
  restartDelayMs = RESTART_DELAY_MS,
} = {}) {
  let child = null;
  let started = false;
  let stopped = false;
  let restartTimer = null;
  let warnedMissing = false;
  let currentState = 'unknown';
  let reportedAt = null;

  function report(state) {
    if (!VALID_STATES.has(state)) return;
    currentState = state;
    reportedAt = new Date().toISOString();
    try {
      onChange(currentState, reportedAt);
    } catch (error) {
      if (log && typeof log.error === 'function') {
        log.error('[lull] Display state change handler failed:', error);
      }
    }
  }

  function scheduleRestart() {
    if (stopped || restartTimer) return;
    restartTimer = setTimeout(() => {
      restartTimer = null;
      if (!stopped) spawnHelper();
    }, restartDelayMs);
  }

  function spawnHelper() {
    if (stopped) return;
    if (!fs.existsSync(helperPath)) {
      if (!warnedMissing && log && typeof log.warn === 'function') {
        warnedMissing = true;
        log.warn('[lull] Display state helper is missing. Rebuild it with "npm run build:helper".');
      }
      return;
    }

    let proc;
    try {
      proc = spawnImpl(helperPath, [], {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (error) {
      if (log && typeof log.warn === 'function') {
        log.warn('[lull] Could not start display state helper:', error.message);
      }
      scheduleRestart();
      return;
    }
    if (!proc) {
      scheduleRestart();
      return;
    }

    child = proc;
    warnedMissing = false;

    if (proc.stdin && typeof proc.stdin.on === 'function') {
      proc.stdin.on('error', () => {
        // EPIPE when the helper exits; the exit handler handles restart.
      });
    }

    let lines = null;
    if (proc.stdout) {
      lines = readline.createInterface({ input: proc.stdout });
      lines.on('line', (line) => {
        if (child !== proc) return;
        const text = String(line || '').trim();
        if (!text) return;
        let message;
        try {
          message = JSON.parse(text);
        } catch {
          return;
        }
        if (message && message.event === 'display' && VALID_STATES.has(message.state)) {
          report(message.state);
        } else if (message && message.event === 'error') {
          if (log && typeof log.warn === 'function') {
            log.warn('[lull] Display state helper reported an error:', message.code, message.detail);
          }
        }
      });
    }

    if (proc.stderr && typeof proc.stderr.on === 'function') {
      proc.stderr.on('data', (chunk) => {
        const text = String(chunk || '').trim();
        if (text && log && typeof log.warn === 'function') {
          log.warn('[lull] Display state helper:', text);
        }
      });
    }

    proc.on('error', (error) => {
      if (child !== proc) return;
      child = null;
      if (lines) lines.close();
      if (log && typeof log.warn === 'function') {
        log.warn('[lull] Display state helper failed:', error.message);
      }
      scheduleRestart();
    });

    proc.on('exit', () => {
      if (lines) lines.close();
      if (child !== proc) return;
      child = null;
      scheduleRestart();
    });
  }

  function start() {
    if (started) return;
    started = true;
    stopped = false;
    spawnHelper();
  }

  function stop() {
    stopped = true;
    started = false;
    if (restartTimer) {
      clearTimeout(restartTimer);
      restartTimer = null;
    }
    if (child) {
      const proc = child;
      child = null;
      try {
        if (proc.stdin) proc.stdin.end();
      } catch {
        // Ignore.
      }
      try {
        proc.kill();
      } catch {
        // Ignore.
      }
    }
  }

  function getState() {
    return { state: currentState, reportedAt };
  }

  function isRunning() {
    return Boolean(child);
  }

  return { start, stop, getState, isRunning };
}

module.exports = {
  HELPER_PATH,
  VALID_STATES,
  RESTART_DELAY_MS,
  createDisplayStateMonitor,
};
