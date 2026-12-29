'use strict';

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const { execFile } = require('node:child_process');
const { normalizeAbsolutePath, codedError } = require('./files/paths');
const { classifyFile } = require('./files/kinds');

const HELPER_PATH = path.join(__dirname, '..', 'native', 'ThumbnailHelper.exe');
const MAX_THUMBNAILS = 30;
const DEFAULT_THUMB_SIZE = 160;
const MAX_CACHE_ENTRIES = 400;
const HELPER_TIMEOUT_MS = 8000;
const MAX_THUMB_DATA_CHARS = 300000;
const JPEG_DATA_URL = /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/;

/**
 * Generates small JPEG previews for image/video grid tiles using
 * ThumbnailHelper.exe (Windows Shell thumbnail providers). The helper only
 * reads/decodes a thumbnail; it never opens the file or launches a player.
 * Results are cached in memory keyed by path + size + mtime + output size.
 */
function createThumbnailService({
  helperPath = HELPER_PATH,
  log = console,
  size = DEFAULT_THUMB_SIZE,
  maxCacheEntries = MAX_CACHE_ENTRIES,
  execFileImpl = execFile,
  existsSync = fs.existsSync,
} = {}) {
  const cache = new Map();
  let warnedMissing = false;

  function warmWarning() {
    if (warnedMissing) return;
    warnedMissing = true;
    if (log && typeof log.warn === 'function') {
      log.warn('[lull] Thumbnail helper is missing. Rebuild it with "npm run build:helper".');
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

    const image = await runHelper(normalized);
    cacheSet(key, image);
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
    const workerCount = Math.min(4, Math.max(1, requests.length));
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
  createThumbnailService,
};
