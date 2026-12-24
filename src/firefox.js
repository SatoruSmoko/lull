'use strict';

const { spawn } = require('node:child_process');

const FIREFOX_IMAGE = 'firefox.exe';
const FIREFOX_GUARD_INTERVAL_MS = 15000;

/**
 * Force-close every running Firefox process (all firefox.exe processes).
 *
 * Firefox can hold Windows display / execution wake requests (for example
 * while playing audio or video), which keeps monitors from sleeping. Lull
 * runs this once it enters Lull mode and keeps watching while Lull mode is on.
 *
 * Resolves with a result object and never rejects.
 */
function closeFirefoxProcesses({ imageName = FIREFOX_IMAGE, spawnImpl = spawn } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawnImpl('taskkill.exe', ['/F', '/T', '/IM', imageName], {
        windowsHide: true,
        stdio: 'ignore',
      });
    } catch (error) {
      console.error('[lull] Could not close Firefox:', error.message);
      resolve({ ok: false, error: error.message });
      return;
    }

    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    child.once('error', (error) => {
      console.error('[lull] Could not run taskkill to close Firefox:', error.message);
      finish({ ok: false, error: error.message });
    });

    child.once('exit', (code) => {
      if (code === 0) {
        console.log('[lull] Closed running Firefox processes.');
        finish({ ok: true, code });
      } else if (code === 128) {
        // taskkill uses 128 when no matching process is running.
        finish({ ok: true, code, none: true });
      } else {
        console.warn(`[lull] taskkill could not close Firefox (exit code ${code}).`);
        finish({ ok: false, code });
      }
    });
  });
}

/**
 * While isActive() is true, closes any running Firefox immediately and keeps
 * watching for newly started Firefox processes. Calling stop() (or isActive()
 * becoming false) ends the watch.
 */
function createFirefoxGuard({
  close = closeFirefoxProcesses,
  isActive = () => true,
  intervalMs = FIREFOX_GUARD_INTERVAL_MS,
} = {}) {
  let timer = null;
  let inFlight = false;

  function stop() {
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  }

  function sweep() {
    if (!isActive()) {
      stop();
      return;
    }
    if (inFlight) return;

    inFlight = true;
    Promise.resolve()
      .then(() => close())
      .catch((error) => {
        console.error('[lull] Firefox guard failed:', error && error.message ? error.message : error);
      })
      .finally(() => {
        inFlight = false;
      });
  }

  function start() {
    if (!isActive()) {
      stop();
      return;
    }
    // Already watching: still sweep now in case Firefox just opened.
    if (timer !== null) {
      sweep();
      return;
    }

    sweep();
    timer = setInterval(sweep, intervalMs);
    if (typeof timer.unref === 'function') timer.unref();
  }

  return {
    start,
    stop,
    sweep,
    isRunning: () => timer !== null,
  };
}

module.exports = {
  FIREFOX_IMAGE,
  FIREFOX_GUARD_INTERVAL_MS,
  closeFirefoxProcesses,
  createFirefoxGuard,
};
