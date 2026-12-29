'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const { execFile } = require('node:child_process');
const { normalizeAbsolutePath, codedError } = require('./files/paths');
const { classifyFile } = require('./files/kinds');

const HELPER_PATH = path.join(__dirname, '..', 'native', 'ThumbnailHelper.exe');
const MAX_THUMBNAILS = 30;
const DEFAULT_THUMB_SIZE = 160;
const MAX_CACHE_ENTRIES = 600;
const HELPER_TIMEOUT_MS = 5000;
const THUMB_CONCURRENCY = 8;
const MAX_THUMB_DATA_CHARS = 300000;
const JPEG_DATA_URL = /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/;
const MAX_DISK_FILES = 3000;
const MAX_DISK_BYTES = 150 * 1024 * 1024;

function diskFileName(key) {
  const hash = crypto.createHash('sha1').update(key).digest('hex');
  return `${hash}.jpg`;
}

/**
 * Generates small JPEG previews for image/video grid tiles using
 * ThumbnailHelper.exe (Windows Shell thumbnail providers). The helper only
 * reads/decodes a thumbnail; it never opens the file or launches a player.
 * Results are cached in memory keyed by path + size + mtime + output size,
 * and optionally persisted to `cacheDir` so revisits/restarts are instant.
 */
function createThumbnailService({
  helperPath = HELPER_PATH,
  log = console,
  size = DEFAULT_THUMB_SIZE,
  maxCacheEntries = MAX_CACHE_ENTRIES,
  execFileImpl = execFile,
  existsSync = fs.existsSync,
  cacheDir = null,
} = {}) {
  const cache = new Map();
  let warnedMissing = false;
  let diskDirReady = null;
  let diskWriteCount = 0;
  let diskPruneScheduled = false;

  function warmWarning() {
    if (warnedMissing) return;
    warnedMissing = true;
    if (log && typeof log.warn === 'function') {
      log.warn('[lull] Thumbnail helper is missing. Rebuild it with "npm run build:helper".');
    }
  }

  function ensureDiskDir() {
    if (!cacheDir) return Promise.resolve(false);
    if (!diskDirReady) {
      diskDirReady = fsp.mkdir(cacheDir, { recursive: true })
        .then(() => true)
        .catch(() => false);
    }
    return diskDirReady;
  }

  async function readDisk(key) {
    if (!cacheDir) return null;
    try {
      const file = path.join(cacheDir, diskFileName(key));
      const buffer = await fsp.readFile(file);
      if (!buffer.length || buffer.length > 220000) return null;
      // Touch the file so LRU-style pruning keeps recently used previews.
      const now = new Date();
      fsp.utimes(file, now, now).catch(() => {});
      return `data:image/jpeg;base64,${buffer.toString('base64')}`;
    } catch {
      return null;
    }
  }

  function scheduleDiskPrune() {
    if (diskPruneScheduled || !cacheDir) return;
    diskPruneScheduled = true;
    setImmediate(() => {
      diskPruneScheduled = false;
      pruneDiskCache().catch(() => {});
    });
  }

  async function pruneDiskCache() {
    if (!cacheDir) return;
    let names;
    try {
      names = await fsp.readdir(cacheDir);
    } catch {
      return;
    }
    const entries = [];
    for (const name of names) {
      if (!name.endsWith('.jpg')) continue;
      try {
        const stat = await fsp.stat(path.join(cacheDir, name));
        if (stat.isFile()) entries.push({ name, size: stat.size, mtimeMs: stat.mtimeMs });
      } catch {
        // Ignore entries that vanished.
      }
    }
    entries.sort((a, b) => a.mtimeMs - b.mtimeMs);
    let total = entries.reduce((sum, entry) => sum + entry.size, 0);
    let remaining = entries.length;
    for (const entry of entries) {
      if (remaining <= MAX_DISK_FILES && total <= MAX_DISK_BYTES) break;
      try {
        await fsp.unlink(path.join(cacheDir, entry.name));
        total -= entry.size;
        remaining -= 1;
      } catch {
        // Ignore delete errors.
      }
    }
  }

  async function writeDisk(key, dataUrl) {
    if (!cacheDir || typeof dataUrl !== 'string') return;
    const comma = dataUrl.indexOf(',');
    if (comma < 0) return;
    try {
      const buffer = Buffer.from(dataUrl.slice(comma + 1), 'base64');
      if (!buffer.length || buffer.length > 220000) return;
      const ready = await ensureDiskDir();
      if (!ready) return;
      const file = path.join(cacheDir, diskFileName(key));
      fsp.writeFile(file, buffer).catch(() => {});
      diskWriteCount += 1;
      if (diskWriteCount % 100 === 0) scheduleDiskPrune();
    } catch {
      // Disk caching is best-effort only.
    }
  }

  function cacheGet(key) {
    if (!cache.has(key)) return undefined;
    const value = cache.get(key);
    // Refresh recency for simple LRU eviction.
    cache.delete(key);
    cache.set(key, value);
    return value;
  }

  function cacheSet(key, value) {
    if (cache.has(key)) cache.delete(key);
    cache.set(key, value);
    while (cache.size > maxCacheEntries) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
  }

  function runHelper(filePath) {
    return new Promise((resolve) => {
      if (!existsSync(helperPath)) {
        warmWarning();
        resolve(null);
        return;
      }
      try {
        execFileImpl(
          helperPath,
          [filePath, String(size)],
          {
            windowsHide: true,
            timeout: HELPER_TIMEOUT_MS,
            maxBuffer: 2 * 1024 * 1024,
            encoding: 'utf8',
          },
          (error, stdout) => {
            const raw = String(stdout || '').replace(/^\uFEFF/, '').trim();
            let parsed = null;
            if (raw) {
              try {
                parsed = JSON.parse(raw);
              } catch {
                parsed = null;
              }
            }
            if (parsed && parsed.ok === true) {
              const image = parsed.image;
              if (
                typeof image === 'string' &&
                image.length <= MAX_THUMB_DATA_CHARS &&
                JPEG_DATA_URL.test(image)
              ) {
                resolve(image);
                return;
              }
            }
            resolve(null);
          },
        );
      } catch {
        resolve(null);
      }
    });
  }

  async function getThumbnail(inputPath) {
    let normalized;
    try {
      normalized = normalizeAbsolutePath(inputPath);
    } catch {
      return null;
    }

    let stat;
    try {
      stat = await fsp.stat(normalized);
    } catch {
      return null;
    }
    if (!stat.isFile()) return null;

    const kind = classifyFile(path.basename(normalized)).kind;
    if (kind !== 'image' && kind !== 'video') return null;

    const key = `${normalized.toLowerCase()}|${stat.size}|${Math.round(stat.mtimeMs)}|${size}`;
    const cached = cacheGet(key);
    if (cached !== undefined) return cached;

    const fromDisk = await readDisk(key);
    if (fromDisk) {
      cacheSet(key, fromDisk);
      return fromDisk;
    }

    const image = await runHelper(normalized);
    cacheSet(key, image);
    if (image) writeDisk(key, image);
    return image;
  }

  async function getThumbnails(inputPaths) {
    if (!Array.isArray(inputPaths)) {
      throw codedError('paths must be an array.', 400, 'invalid_request');
    }
    if (inputPaths.length > MAX_THUMBNAILS) {
      throw codedError(`At most ${MAX_THUMBNAILS} thumbnails can be requested at once.`, 400, 'invalid_request');
    }

    const requests = [];
    const seen = new Set();
    for (const raw of inputPaths) {
      if (typeof raw !== 'string' || raw.length === 0 || raw.length > 4096) continue;
      // Preserve the caller's key (the UI looks results up by the path it sent),
      // but don't run the helper twice for the same path.
      if (seen.has(raw)) continue;
      seen.add(raw);
      requests.push({ raw });
    }

    const thumbs = {};
    for (const raw of inputPaths) {
      if (typeof raw === 'string') thumbs[raw] = null;
    }
    let nextIndex = 0;
    async function worker() {
      for (;;) {
        const index = nextIndex;
        nextIndex += 1;
        if (index >= requests.length) return;
        const { raw } = requests[index];
        let image = null;
        try {
          image = await getThumbnail(raw);
        } catch {
          image = null;
        }
        thumbs[raw] = image || null;
      }
    }
    const workerCount = Math.min(THUMB_CONCURRENCY, Math.max(1, requests.length));
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
    return { thumbs };
  }

  function clearCache() {
    cache.clear();
  }

  return { getThumbnail, getThumbnails, clearCache };
}

module.exports = {
  HELPER_PATH,
  MAX_THUMBNAILS,
  DEFAULT_THUMB_SIZE,
  MAX_CACHE_ENTRIES,
  THUMB_CONCURRENCY,
  HELPER_TIMEOUT_MS,
  createThumbnailService,
};
