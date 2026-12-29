'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = fs.promises;
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const {
  createThumbnailService,
  HELPER_PATH,
  MAX_THUMBNAILS,
} = require('../src/thumbnails');

const ICON = path.join(__dirname, '..', 'assets', 'icon.png');
const README = path.join(__dirname, '..', 'README.md');

test('thumbnails: real Shell helper returns a JPEG data URL for an image and null for non-previews', { timeout: 20000 }, async (t) => {
  if (process.platform !== 'win32' || !fs.existsSync(HELPER_PATH)) {
    t.skip('ThumbnailHelper.exe is only built on Windows');
    return;
  }

  const service = createThumbnailService({ log: { warn() {}, error() {} } });
  const result = await service.getThumbnails([ICON, README, 'C:\\definitely-missing-file.png']);
  assert.equal(typeof result.thumbs[ICON], 'string');
  assert.match(result.thumbs[ICON], /^data:image\/jpeg;base64,/);
  assert.ok(result.thumbs[ICON].length < 300000);
  assert.equal(result.thumbs[README], null);
  assert.equal(result.thumbs['C:\\definitely-missing-file.png'], null);

  const single = await service.getThumbnail(ICON);
  assert.match(single, /^data:image\/jpeg;base64,/);
  assert.equal(await service.getThumbnail(README), null);

  const check = spawnSync(HELPER_PATH, ['--check'], { windowsHide: true, encoding: 'utf8' });
  assert.equal(check.status, 0);
  assert.equal(JSON.parse(String(check.stdout).trim()).helper, 'ThumbnailHelper');
});

test('thumbnails: persists previews to the optional disk cache across service instances', async (t) => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'lull-thumb-cache-test-'));
  const root = await fsp.realpath(dir);
  t.after(async () => {
    await fsp.rm(root, { recursive: true, force: true });
  });
  const file = path.join(root, 'picture.png');
  await fsp.writeFile(file, await fsp.readFile(ICON));
  const cacheDir = path.join(root, 'thumb-cache');
  const fakeData = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//';

  let calls = 0;
  function fakeExec(_command, _args, _options, callback) {
    calls += 1;
    callback(null, JSON.stringify({ ok: true, image: fakeData, width: 10, height: 10 }));
  }
  const first = createThumbnailService({
    helperPath: 'C:\\fake\\ThumbnailHelper.exe',
    execFileImpl: fakeExec,
    existsSync: () => true,
    cacheDir,
    log: { warn() {}, error() {} },
  });
  const result1 = await first.getThumbnails([file]);
  assert.equal(result1.thumbs[file], fakeData);
  assert.equal(calls, 1);
  for (let i = 0; i < 40; i += 1) {
    const names = await fsp.readdir(cacheDir).catch(() => []);
    if (names.some((name) => name.endsWith('.jpg'))) break;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }

  const second = createThumbnailService({
    helperPath: 'C:\\fake\\ThumbnailHelper.exe',
    execFileImpl: () => { throw new Error('helper should not run when disk cache hits'); },
    existsSync: () => true,
    cacheDir,
    log: { warn() {}, error() {} },
  });
  const result2 = await second.getThumbnails([file]);
  assert.equal(result2.thumbs[file], fakeData);
  assert.equal(calls, 1, 'second service instance should read from the disk cache');
});

test('thumbnails: validates batch size and caches by path, size and mtime', async (t) => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'lull-thumb-test-'));
  const root = await fsp.realpath(dir);
  t.after(async () => {
    await fsp.rm(root, { recursive: true, force: true });
  });
  const file = path.join(root, 'picture.png');
  await fsp.writeFile(file, await fsp.readFile(ICON));

  let calls = 0;
  const fakeData = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//';
  function fakeExec(_command, _args, _options, callback) {
    calls += 1;
    callback(null, JSON.stringify({ ok: true, image: fakeData, width: 10, height: 10 }));
  }
  const service = createThumbnailService({
    helperPath: 'C:\\fake\\ThumbnailHelper.exe',
    execFileImpl: fakeExec,
    existsSync: () => true,
    log: { warn() {}, error() {} },
  });

  const first = await service.getThumbnails([file, file]);
  assert.equal(calls, 1);
  assert.equal(first.thumbs[file], fakeData);

  const second = await service.getThumbnails([file]);
  assert.equal(calls, 1, 'second request should hit the memory cache');
  assert.equal(second.thumbs[file], fakeData);

  // Changing the file invalidates the key.
  await fsp.writeFile(file, Buffer.concat([await fsp.readFile(ICON), Buffer.from([0])]));
  await fsp.utimes(file, new Date(), new Date(Date.now() + 2000));
  await service.getThumbnail(file);
  assert.equal(calls, 2);

  await assert.rejects(
    () => service.getThumbnails('not-an-array'),
    (error) => error.statusCode === 400 && error.code === 'invalid_request',
  );
  await assert.rejects(
    () => service.getThumbnails(Array.from({ length: MAX_THUMBNAILS + 1 }, (_, i) => `${file}${i}`)),
    (error) => error.statusCode === 400 && error.code === 'invalid_request',
  );
});
