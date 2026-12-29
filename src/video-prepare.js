'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const { spawn } = require('node:child_process');
const { normalizeAbsolutePath } = require('./files/paths');

const CACHE_VERSION = 'v1';
const MAX_TRANSCODE_FILES = 24;
const MAX_TRANSCODE_BYTES = 20 * 1024 * 1024 * 1024; // 20 GB
const PROBE_TIMEOUT_MS = 15000;
const ERROR_RETRY_MS = 15000;

function findFfmpeg(explicitPath) {
  const candidates = [
    explicitPath,
    process.env.LULL_FFMPEG,
    path.join(__dirname, '..', 'native', 'ffmpeg.exe'),
    'O:\\Ai\\_runtime\\ffmpeg.exe',
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch {
      // Ignore invalid candidate paths.
    }
  }
  return 'ffmpeg';
}

function parseDuration(text) {
  const match = /Duration:\s*(\d+):(\d+):([\d.]+)/.exec(text || '');
  if (!match) return 0;
  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) || 0;
}

function parseProbe(stderr) {
  const text = String(stderr || '');
  const videoMatch = /Stream #\d+:\d+[^\n]*?:\s*Video:\s*([^\n]+)/.exec(text);
  const audioMatch = /Stream #\d+:\d+[^\n]*?:\s*Audio:\s*([^\n]+)/.exec(text);
  const videoLine = videoMatch ? videoMatch[1].trim() : '';
  const audioLine = audioMatch ? audioMatch[1].trim() : '';
  const videoCodec = videoLine ? videoLine.split(/[\s,(]/)[0].toLowerCase() : '';
  const audioCodec = audioLine ? audioLine.split(/[\s,(]/)[0].toLowerCase() : '';
  return {
    durationSec: parseDuration(text),
    videoCodec,
    audioCodec,
    videoLine,
    audioLine,
  };
}

function chooseMode(info) {
  const videoOk = info.videoCodec === 'h264' && /(?:^|[\s,])yuvj?420p(?=$|[\s,(])/.test(info.videoLine);
  const audioOk = !info.audioCodec || info.audioCodec === 'aac' || info.audioCodec === 'mp3';
  return videoOk && audioOk ? 'remux' : 'transcode';
}

function buildArgs(mode, inputPath, outputPath) {
  const commonHead = [
    '-y', '-hide_banner', '-nostdin', '-loglevel', 'error',
    '-progress', 'pipe:1', '-nostats',
    '-i', inputPath,
    '-map', '0:v:0?', '-map', '0:a:0?', '-sn', '-dn',
  ];
  const tail = ['-movflags', '+faststart', '-f', 'mp4', outputPath];
  if (mode === 'remux') {
    return [...commonHead, '-c:v', 'copy', '-c:a', 'copy', ...tail];
  }
  return [
    ...commonHead,
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '128k', '-ac', '2',
    ...tail,
  ];
}

function formatFfmpegError(error, stderr) {
  if (error && error.code === 'ENOENT') {
    return 'MKV playback needs ffmpeg, which was not found. Install ffmpeg or set LULL_FFMPEG to ffmpeg.exe.';
  }
  const tail = String(stderr || '').trim().split(/\r?\n/).filter(Boolean).slice(-2).join(' ');
  if (tail) return `Couldn't convert this MKV for playback: ${tail.slice(0, 220)}`;
  return "Couldn't convert this MKV for playback.";
}

/**
 * Prepares MKV files for browser playback by remuxing (H.264/AAC or MP3) or
 * transcoding (anything else) to an MP4 cached in `cacheDir`. ffmpeg only
 * reads the source and writes the cache file; no desktop player is opened.
 */
function createVideoPreparer({
  cacheDir,
  ffmpegPath,
  log = console,
  maxFiles = MAX_TRANSCODE_FILES,
  maxBytes = MAX_TRANSCODE_BYTES,
} = {}) {
  if (!cacheDir) throw new Error('createVideoPreparer requires cacheDir');
  const ffmpeg = findFfmpeg(ffmpegPath);
  const jobs = new Map();
  const activeChildren = new Set();
  let stopped = false;

  function snapshot(job) {
    if (job.status === 'ready') {
      return { status: 'ready', path: job.outputPath, mode: job.mode || null };
    }
    if (job.status === 'error') {
      return { status: 'error', error: job.error || "Couldn't convert this MKV for playback." };
    }
    return {
      status: 'preparing',
      progress: Number.isFinite(job.progress) ? Math.round(job.progress) : null,
      mode: job.mode || null,
    };
  }

  function probe(inputPath) {
    return new Promise((resolve) => {
      let stderr = '';
      let child;
      try {
        child = spawn(ffmpeg, ['-hide_banner', '-nostdin', '-i', inputPath], {
          windowsHide: true,
          stdio: ['ignore', 'ignore', 'pipe'],
        });
      } catch (error) {
        resolve({ error });
        return;
      }
      activeChildren.add(child);
      const timer = setTimeout(() => {
        try { child.kill(); } catch { /* ignore */ }
      }, PROBE_TIMEOUT_MS);
      child.stderr.on('data', (chunk) => {
        if (stderr.length < 20000) stderr += String(chunk);
      });
      child.on('error', (error) => {
        clearTimeout(timer);
        activeChildren.delete(child);
        resolve({ error });
      });
      child.on('close', () => {
        clearTimeout(timer);
        activeChildren.delete(child);
        resolve({ ...parseProbe(stderr), stderr });
      });
    });
  }

  function ensureDir() {
    return fsp.mkdir(cacheDir, { recursive: true });
  }

  async function pruneCache() {
    let names;
    try {
      names = await fsp.readdir(cacheDir);
    } catch {
      return;
    }
    const entries = [];
    for (const name of names) {
      if (!name.endsWith('.mp4')) continue;
      try {
        const stat = await fsp.stat(path.join(cacheDir, name));
        if (stat.isFile()) entries.push({ name, size: stat.size, mtimeMs: stat.mtimeMs });
      } catch {
        // Ignore.
      }
    }
    entries.sort((a, b) => a.mtimeMs - b.mtimeMs);
    let total = entries.reduce((sum, entry) => sum + entry.size, 0);
    let remaining = entries.length;
    for (const entry of entries) {
      if (remaining <= maxFiles && total <= maxBytes) break;
      try {
        await fsp.unlink(path.join(cacheDir, entry.name));
        total -= entry.size;
        remaining -= 1;
      } catch {
        // Ignore.
      }
    }
  }

  function runFfmpeg(args, job) {
    return new Promise((resolve, reject) => {
      let child;
      try {
        child = spawn(ffmpeg, args, {
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch (error) {
        reject(error);
        return;
      }
      job.child = child;
      activeChildren.add(child);
      let stdoutBuffer = '';
      let stderr = '';
      child.stdout.on('data', (chunk) => {
        stdoutBuffer += String(chunk);
        let index;
        while ((index = stdoutBuffer.indexOf('\n')) >= 0) {
          const line = stdoutBuffer.slice(0, index).trim();
          stdoutBuffer = stdoutBuffer.slice(index + 1);
          const timeMatch = /^out_time=(\d+):(\d+):([\d.]+)/.exec(line);
          if (timeMatch && job.durationSec > 0) {
            const seconds = Number(timeMatch[1]) * 3600 + Number(timeMatch[2]) * 60 + Number(timeMatch[3]);
            job.progress = Math.max(0, Math.min(99, Math.floor((seconds / job.durationSec) * 100)));
          }
        }
      });
      child.stderr.on('data', (chunk) => {
        if (stderr.length < 10000) stderr += String(chunk);
      });
      let settled = false;
      const finish = (fn, value) => {
        if (settled) return;
        settled = true;
        activeChildren.delete(child);
        try { job.child = null; } catch { /* ignore */ }
        fn(value);
      };
      child.on('error', (error) => finish(reject, new Error(formatFfmpegError(error, stderr))));
      child.on('close', (code) => {
        if (code === 0) finish(resolve);
        else finish(reject, new Error(formatFfmpegError({ code }, stderr)));
      });
    });
  }

  async function runJob(job, inputPath, outputPath) {
    let tempPath = '';
    try {
      await ensureDir();
      const info = await probe(inputPath);
      if (info.error) throw new Error(formatFfmpegError(info.error, info.stderr));
      if (!info.videoCodec) {
        throw new Error('This MKV has no video stream that can be prepared for playback.');
      }
      job.durationSec = info.durationSec || 0;
      job.mode = chooseMode(info);
      tempPath = path.join(
        cacheDir,
        `${job.key}.part-${process.pid}-${Date.now()}.mp4`,
      );
      await runFfmpeg(buildArgs(job.mode, inputPath, tempPath), job);
      await fsp.rename(tempPath, outputPath);
      tempPath = '';
      job.outputPath = outputPath;
      job.progress = 100;
      job.status = 'ready';
      job.finishedAt = Date.now();
      pruneCache().catch(() => {});
    } catch (error) {
      job.status = 'error';
      job.error = error && error.message ? error.message : "Couldn't convert this MKV for playback.";
      job.finishedAt = Date.now();
      if (log && typeof log.warn === 'function') {
        log.warn('[lull] MKV preparation failed:', job.error);
      }
      if (tempPath) fsp.unlink(tempPath).catch(() => {});
    }
  }

  async function fileReady(outputPath) {
    try {
      const stat = await fsp.stat(outputPath);
      return stat.isFile() && stat.size > 0;
    } catch {
      return false;
    }
  }

  async function prepare(inputPath) {
    if (stopped) return { status: 'error', error: 'Video preparation is not available right now.' };
    let normalized;
    try {
      normalized = normalizeAbsolutePath(inputPath);
    } catch {
      return { status: 'error', error: 'That path is not a valid file.' };
    }
    if (path.extname(normalized).toLowerCase() !== '.mkv') {
      return { status: 'error', error: 'Only MKV files need preparation.' };
    }
    let stat;
    try {
      stat = await fsp.stat(normalized);
    } catch {
      return { status: 'error', error: 'That file no longer exists.' };
    }
    if (!stat.isFile()) return { status: 'error', error: 'That path is not a file.' };

    const key = crypto
      .createHash('sha1')
      .update(`${normalized.toLowerCase()}|${stat.size}|${Math.round(stat.mtimeMs)}|${CACHE_VERSION}`)
      .digest('hex');
    const outputPath = path.join(cacheDir, `${key}.mp4`);

    if (await fileReady(outputPath)) {
      const stale = jobs.get(key);
      jobs.delete(key);
      if (stale && stale.status === 'ready') return snapshot(stale);
      return { status: 'ready', path: outputPath, mode: stale ? stale.mode : null };
    }

    let job = jobs.get(key);
    if (job) {
      if (job.status === 'error' && Date.now() - (job.finishedAt || 0) > ERROR_RETRY_MS) {
        jobs.delete(key);
        job = null;
      } else {
        return snapshot(job);
      }
    }

    job = {
      key,
      status: 'preparing',
      progress: null,
      mode: null,
      durationSec: 0,
      createdAt: Date.now(),
      finishedAt: null,
      outputPath: null,
      error: null,
      child: null,
    };
    jobs.set(key, job);
    runJob(job, normalized, outputPath);
    return snapshot(job);
  }

  function stop() {
    stopped = true;
    for (const child of activeChildren) {
      try { child.kill(); } catch { /* ignore */ }
    }
    activeChildren.clear();
    jobs.clear();
  }

  return { prepare, stop, ffmpegPath: ffmpeg };
}

module.exports = {
  createVideoPreparer,
  findFfmpeg,
  parseProbe,
  chooseMode,
  buildArgs,
  MAX_TRANSCODE_FILES,
  MAX_TRANSCODE_BYTES,
};
