'use strict';

const { execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const HELPER_PATH = path.join(__dirname, '..', 'native', 'AppHelper.exe');
const LIST_TIMEOUT_MS = 20000;
const PROCESSES_TIMEOUT_MS = 8000;
const OPEN_TIMEOUT_MS = 12000;
const CAPTURE_TIMEOUT_MS = 12000;
const MAX_IMAGE_DATA_CHARS = 1500000;
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
const RUNNING_CACHE_MS = 1000;
const CATALOG_REFRESH_MS = 5 * 60 * 1000;
const MAX_PINNED = 24;
const APP_ID_PATTERN = /^[a-f0-9]{12}$/;
const PINS_FILE_NAME = 'apps.json';

function codedError(message, statusCode, code) {
  const error = new Error(message);
  error.statusCode = statusCode;
  error.code = code;
  return error;
}

function parseAppId(value) {
  if (typeof value !== 'string' || !APP_ID_PATTERN.test(value)) {
    throw codedError('Invalid app ID.', 400, 'invalid_app');
  }
  return value;
}

function parsePinned(value) {
  if (typeof value !== 'boolean') {
    throw codedError('pinned must be true or false.', 400, 'invalid_pinned');
  }
  return value;
}

function createAppManager({
  dataDir,
  helperPath = HELPER_PATH,
  log = console,
  listRoot = '',
} = {}) {
  if (!dataDir) throw new Error('createAppManager requires dataDir');
  const pinsFile = path.join(dataDir, PINS_FILE_NAME);

  let catalog = null;
  let catalogPromise = null;
  let catalogAttemptAt = 0;
  let pins = null;
  let runningSnapshot = null;
  let runningPromise = null;
  let capturePromise = null;

  function runHelper(args, timeoutMs) {
    return new Promise((resolve, reject) => {
      if (!fs.existsSync(helperPath)) {
        reject(
          codedError(
            'The app helper is missing. Rebuild it with "npm run build:helper".',
            500,
            'missing_helper',
          ),
        );
        return;
      }

      execFile(
        helperPath,
        args,
        { windowsHide: true, timeout: timeoutMs, maxBuffer: MAX_OUTPUT_BYTES, encoding: 'utf8' },
        (error, stdout) => {
          const raw = String(stdout || '')
            .replace(/^\uFEFF/, '')
            .trim();
          let parsed = null;
          if (raw) {
            try {
              parsed = JSON.parse(raw);
            } catch {
              parsed = null;
            }
          }

          if (error) {
            if (parsed && typeof parsed.error === 'string') {
              const code = parsed.code || 'error';
              let statusCode = 500;
              if (code === 'not_found') statusCode = 404;
              else if (code === 'invalid') statusCode = 400;
              reject(codedError(parsed.error, statusCode, code));
            } else if (error.killed) {
              reject(codedError('The app helper took too long to respond.', 504, 'timeout'));
            } else {
              reject(codedError(`The app helper failed: ${error.message}`, 500, 'helper_failed'));
            }
            return;
          }

          if (!parsed || parsed.ok !== true) {
            reject(
              codedError(
                parsed && parsed.error
                  ? parsed.error
                  : 'The app helper returned an invalid response.',
                500,
                'helper_failed',
              ),
            );
            return;
          }

          resolve(parsed);
        },
      );
    });
  }

  function buildCatalog(result) {
    const apps = [];
    const byId = new Map();
    const icons = {};

    for (const raw of Array.isArray(result.apps) ? result.apps : []) {
      if (!raw || typeof raw !== 'object') continue;
      const id = typeof raw.id === 'string' ? raw.id : '';
      if (!APP_ID_PATTERN.test(id) || byId.has(id)) continue;
      const shortcut = typeof raw.shortcut === 'string' ? raw.shortcut : '';
      if (!shortcut) continue;

      const match = (Array.isArray(raw.match) ? raw.match : [])
        .filter((name) => typeof name === 'string' && name.length > 0)
        .map((name) => name.toLowerCase());
      const icon =
        typeof raw.icon === 'string' && raw.icon.startsWith('data:image/') ? raw.icon : null;
      const name = (typeof raw.name === 'string' && raw.name.trim()) || 'App';
      const folder = typeof raw.folder === 'string' ? raw.folder : '';

      const app = { id, name, folder, match, shortcut, icon };
      byId.set(id, app);
      apps.push(app);
      if (icon) icons[id] = icon;
    }

    apps.sort(
      (a, b) =>
        a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) ||
        a.folder.localeCompare(b.folder, undefined, { sensitivity: 'base' }) ||
        a.id.localeCompare(b.id),
    );

    return { apps, byId, icons, loadedAt: Date.now() };
  }

  function refreshCatalog() {
    if (!catalogPromise) {
      catalogAttemptAt = Date.now();
      catalogPromise = runHelper(listRoot ? ['list', listRoot] : ['list'], LIST_TIMEOUT_MS)
        .then((result) => {
          catalog = buildCatalog(result);
          return catalog;
        })
        .finally(() => {
          catalogPromise = null;
        });
    }
    return catalogPromise;
  }

  async function ensureCatalog() {
    if (!catalog) return refreshCatalog();
    if (
      !catalogPromise &&
      Date.now() - Math.max(catalog.loadedAt, catalogAttemptAt) >= CATALOG_REFRESH_MS
    ) {
      // Refresh in the background so routine status polls stay fast.
      refreshCatalog().catch((error) => {
        if (log && typeof log.warn === 'function') {
          log.warn('[lull] Could not refresh Start Menu apps:', error.message);
        }
      });
    }
    return catalog;
  }

  function getRunningSnapshot() {
    const now = Date.now();
    if (runningSnapshot && now - runningSnapshot.at < RUNNING_CACHE_MS) {
      return Promise.resolve(runningSnapshot);
    }
    if (!runningPromise) {
      const startedAt = now;
      runningPromise = runHelper(['processes'], PROCESSES_TIMEOUT_MS)
        .then((result) => {
          const names = new Set(
            (Array.isArray(result.names) ? result.names : [])
              .filter((name) => typeof name === 'string')
              .map((name) => name.toLowerCase()),
          );
          runningSnapshot = { at: startedAt, names };
          return runningSnapshot;
        })
        .finally(() => {
          runningPromise = null;
        });
    }
    return runningPromise;
  }

  function loadPins() {
    if (pins) return pins;
    const next = [];
    try {
      const raw = fs.readFileSync(pinsFile, 'utf8').replace(/^\uFEFF/, '');
      const parsed = JSON.parse(raw);
      const stored = parsed && Array.isArray(parsed.pinned) ? parsed.pinned : [];
      for (const value of stored) {
        if (typeof value === 'string' && APP_ID_PATTERN.test(value) && !next.includes(value)) {
          next.push(value);
          if (next.length >= MAX_PINNED) break;
        }
      }
    } catch (error) {
      if (error && error.code !== 'ENOENT') {
        if (log && typeof log.warn === 'function') {
          log.warn('[lull] Could not read pinned apps:', error.message);
        }
      }
    }
    pins = next;
    return pins;
  }

  function writePins(next) {
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      const temp = `${pinsFile}.tmp`;
      fs.writeFileSync(temp, `${JSON.stringify({ version: 1, pinned: next }, null, 2)}\n`, {
        encoding: 'utf8',
        mode: 0o600,
      });
      fs.renameSync(temp, pinsFile);
    } catch (error) {
      if (log && typeof log.error === 'function') {
        log.error('[lull] Could not save pinned apps:', error);
      }
      throw codedError("Couldn't save pinned apps.", 500, 'save_failed');
    }
  }

  async function listApps() {
    const [cat, running] = await Promise.all([ensureCatalog(), getRunningSnapshot()]);
    const stored = loadPins();
    const pinnedSet = new Set(stored);
    const pinned = stored.filter((id) => cat.byId.has(id));

    const apps = cat.apps.map((app) => ({
      id: app.id,
      name: app.name,
      folder: app.folder,
      running: app.match.some((name) => running.names.has(name)),
      pinned: pinnedSet.has(app.id),
      hasIcon: Boolean(app.icon),
    }));
    apps.sort(
      (a, b) =>
        Number(b.running) - Number(a.running) ||
        a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) ||
        a.folder.localeCompare(b.folder, undefined, { sensitivity: 'base' }) ||
        a.id.localeCompare(b.id),
    );

    return { apps, pinned, scannedAt: cat.loadedAt, total: apps.length };
  }

  function captureDesktop() {
    if (!capturePromise) {
      capturePromise = runHelper(['capture'], CAPTURE_TIMEOUT_MS)
        .then((result) => {
          if (
            typeof result.image !== 'string' ||
            result.image.length > MAX_IMAGE_DATA_CHARS ||
            !/^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/.test(result.image)
          ) {
            throw codedError(
              'The app helper returned an invalid desktop preview.',
              500,
              'helper_failed',
            );
          }
          const width = Number(result.width);
          const height = Number(result.height);
          return {
            image: result.image,
            width: Number.isFinite(width) && width > 0 ? Math.round(width) : 0,
            height: Number.isFinite(height) && height > 0 ? Math.round(height) : 0,
            capturedAt:
              typeof result.capturedAt === 'string' && result.capturedAt
                ? result.capturedAt
                : new Date().toISOString(),
          };
        })
        .finally(() => {
          capturePromise = null;
        });
    }
    return capturePromise;
  }

  async function listAppIcons() {
    const cat = await ensureCatalog();
    return { icons: cat.icons };
  }

  async function setAppPinned(inputId, inputPinned) {
    const id = parseAppId(inputId);
    const wanted = parsePinned(inputPinned);
    const cat = await ensureCatalog();

    if (wanted && !cat.byId.has(id)) {
      throw codedError('That app is no longer in the Start Menu.', 404, 'not_found');
    }

    const current = loadPins().slice();
    const index = current.indexOf(id);
    let next = current;

    if (wanted) {
      if (index < 0) {
        if (current.length >= MAX_PINNED) {
          throw codedError(`You can pin up to ${MAX_PINNED} apps.`, 400, 'pin_limit');
        }
        next = current.concat(id);
      }
    } else if (index >= 0) {
      next = current.slice(0, index).concat(current.slice(index + 1));
    }

    if (next !== current) {
      writePins(next);
      pins = next;
    }

    return { pinned: next.filter((appId) => cat.byId.has(appId)) };
  }

  async function openApp(inputId) {
    const id = parseAppId(inputId);
    let cat = await ensureCatalog();
    let app = cat.byId.get(id);

    if (!app) {
      cat = await refreshCatalog();
      app = cat.byId.get(id);
    }
    if (!app) {
      throw codedError('That app is no longer in the Start Menu.', 404, 'not_found');
    }

    await runHelper(['open', app.shortcut], OPEN_TIMEOUT_MS);
    return { id: app.id, name: app.name };
  }

  return { listApps, listAppIcons, setAppPinned, openApp, captureDesktop };
}

module.exports = { createAppManager, APP_ID_PATTERN, MAX_PINNED, HELPER_PATH };
