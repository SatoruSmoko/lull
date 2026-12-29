'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = fs.promises;
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const {
  createVideoPreparer,
  findFfmpeg,
  parseProbe,
  chooseMode,
} = require('../src/video-prepare');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function makeTempDir(t) {
  const created = await fsp.mkdtemp(path.join(os.tmpdir(), 'lull-video-prepare-test-'));
  t.after(async () => {
    await fsp.rm(created, { recursive: true, force: true });
  });
  return fsp.realpath(created);
}

function runFfmpeg(ffmpeg, args) {
  const result = spawnSync(ffmpeg, args, { encoding: 'utf8', windowsHide: true });
  if (result.status !== 0) {
    throw new Error(`ffmpeg failed (${result.status}): ${result.stderr || result.error}`);
  }
}

async function waitReady(preparer, file, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  for (;;) {
    last = await preparer.prepare(file);
    if (last.status === 'ready' || last.status === 'error') return last;
    if (Date.now() > deadline) throw new Error(`timed out waiting for preparation: ${JSON.stringify(last)}`);
    await sleep(100);
  }
}

test('video prepare: probe parsing and mode selection', () => {
  const h264Aac = parseProbe(`
    Duration: 00:01:02.50, start: 0.000000, bitrate: 1000 kb/s
    Stream #0:0: Video: h264 (High), yuv420p(tv, progressive), 1280x720, 30 fps
    Stream #0:1: Audio: aac (LC), 48000 Hz, stereo, fltp
  `);
  assert.equal(h264Aac.videoCodec, 'h264');
  assert.equal(h264Aac.audioCodec, 'aac');
  assert.ok(Math.abs(h264Aac.durationSec - 62.5) < 0.01);
  assert.equal(chooseMode(h264Aac), 'remux');

  const hevc = parseProbe(`
    Stream #0:0: Video: hevc (Main), yuv420p10le(tv), 3840x2160
    Stream #0:1: Audio: aac (LC)
  `);
  assert.equal(chooseMode(hevc), 'transcode');

  const h264Mp3 = parseProbe(`
    Stream #0:0: Video: h264 (High), yuv420p, 1280x720
    Stream #0:1: Audio: mp3, 44100 Hz
  `);
  assert.equal(chooseMode(h264Mp3), 'remux');

  const h264Dts = parseProbe(`
    Stream #0:0: Video: h264 (High), yuv420p, 1920x1080
    Stream #0:1: Audio: dts (DTS), 48000 Hz
  `);
  assert.equal(chooseMode(h264Dts), 'transcode');

  const tenBit = parseProbe(`
    Stream #0:0: Video: h264 (High 10), yuv420p10le, 1280x720
  `);
  assert.equal(chooseMode(tenBit), 'transcode');
});

test('video prepare: remuxes H.264/AAC MKV to a cached MP4', { timeout: 60000 }, async (t) => {
  const ffmpeg = findFfmpeg();
  if (!ffmpeg || spawnSync(ffmpeg, ['-version'], { windowsHide: true }).status !== 0) {
    t.skip('ffmpeg is not available');
    return;
  }
  const root = await makeTempDir(t);
  const input = path.join(root, 'sample.mkv');
  runFfmpeg(ffmpeg, [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=15',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100',
    '-t', '1.5', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'ultrafast',
    '-c:a', 'aac', input,
  ]);
  const preparer = createVideoPreparer({
    cacheDir: path.join(root, 'transcodes'),
    ffmpegPath: ffmpeg,
    log: { warn() {}, error() {} },
  });
  t.after(() => preparer.stop());

  const first = await preparer.prepare(input);
  assert.equal(first.status, 'preparing');
  const done = await waitReady(preparer, input);
  assert.equal(done.status, 'ready', JSON.stringify(done));
  assert.equal(done.mode, 'remux');
  assert.match(done.path, /\.mp4$/);
  const stat = await fsp.stat(done.path);
  assert.ok(stat.size > 500);
  const header = Buffer.alloc(16);
  const handle = await fsp.open(done.path, 'r');
  await handle.read(header, 0, 16, 0);
  await handle.close();
  assert.ok(header.includes(Buffer.from('ftyp')), 'prepared file should be an MP4');

  const second = await preparer.prepare(input);
  assert.equal(second.status, 'ready');
  assert.equal(second.path, done.path);
});

test('video prepare: transcodes unsupported MKV codecs to H.264/AAC MP4', { timeout: 60000 }, async (t) => {
  const ffmpeg = findFfmpeg();
  if (!ffmpeg || spawnSync(ffmpeg, ['-version'], { windowsHide: true }).status !== 0) {
    t.skip('ffmpeg is not available');
    return;
  }
  const root = await makeTempDir(t);
  const input = path.join(root, 'legacy.mkv');
  runFfmpeg(ffmpeg, [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=15',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100',
    '-t', '1', '-c:v', 'mpeg4', '-c:a', 'libmp3lame', input,
  ]);
  const preparer = createVideoPreparer({
    cacheDir: path.join(root, 'transcodes'),
    ffmpegPath: ffmpeg,
    log: { warn() {}, error() {} },
  });
  t.after(() => preparer.stop());

  const done = await waitReady(preparer, input, 45000);
  assert.equal(done.status, 'ready', JSON.stringify(done));
  assert.equal(done.mode, 'transcode');
  const stat = await fsp.stat(done.path);
  assert.ok(stat.size > 500);
});

test('video prepare: rejects non-MKV paths without starting a job', async (t) => {
  const root = await makeTempDir(t);
  const input = path.join(root, 'video.mp4');
  await fsp.writeFile(input, 'not really mp4');
  const preparer = createVideoPreparer({
    cacheDir: path.join(root, 'transcodes'),
    log: { warn() {}, error() {} },
  });
  t.after(() => preparer.stop());
  const result = await preparer.prepare(input);
  assert.equal(result.status, 'error');
  assert.match(result.error, /Only MKV/i);
  const missing = await preparer.prepare(path.join(root, 'missing.mkv'));
  assert.equal(missing.status, 'error');
});
