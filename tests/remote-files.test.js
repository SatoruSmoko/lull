'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = fs.promises;
const os = require('node:os');
const path = require('node:path');

const { createRemoteControl } = require('../src/remote');
const { createFileManager } = require('../src/files');
const { createThumbnailService } = require('../src/thumbnails');

async function makeTempDir(t) {
  const created = await fsp.mkdtemp(path.join(os.tmpdir(), 'lull-remote-files-test-'));
  t.after(async () => {
    await fsp.rm(created, { recursive: true, force: true });
  });
  return fsp.realpath(created);
}

async function write(filePath, content) {
  await fsp.mkdir(path.dirname(filePath), { recursive: true });
  await fsp.writeFile(filePath, content);
}

async function startServer(t) {
  const root = await makeTempDir(t);
  const dataDir = path.join(root, 'data');
  const fileManager = createFileManager({
    knownFolders: { home: root },
    log: { warn() {}, error() {} },
  });
  const thumbnailService = createThumbnailService({ log: { warn() {}, error() {} } });
  const log = { warn() {}, error() {} };
  const actions = {
    filesRoots: () => fileManager.listRoots(),
    filesList: (p) => fileManager.listDirectory(p),
    filesStat: (p) => fileManager.statFile(p),
    filesText: (p) => fileManager.readText(p),
    filesRename: (p, name) => fileManager.renameEntry(p, name),
    filesMove: (payload) => fileManager.moveEntry(payload),
    filesThumbnails: (paths) => thumbnailService.getThumbnails(paths),
    filesOpenStream: (p, range, options) => fileManager.openStream(p, range, options),
  };
  const remote = createRemoteControl({
    dataDir,
    port: 0,
    getState: () => ({ mode: 'idle' }),
    actions,
    log,
  });
  t.after(async () => {
    await remote.stop();
  });
  const started = await remote.start();
  assert.equal(started.ok, true, started.error);
  const base = `http://127.0.0.1:${started.port}`;
  const token = remote.getCredentials().token;
  return { root, base, token, fileManager };
}

async function apiJson(base, token, pathname, { method = 'POST', body } = {}) {
  const headers = {};
  if (token) headers['X-Lull-Token'] = token;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(base + pathname, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json().catch(() => null);
  return { response, data };
}

test('LAN files API: token auth, methods and unknown endpoints', async (t) => {
  const { base, token, root } = await startServer(t);

  let result = await apiJson(base, null, '/api/files/roots', { method: 'GET' });
  assert.equal(result.response.status, 401);

  result = await apiJson(base, token, '/api/files/roots', { method: 'GET' });
  assert.equal(result.response.status, 200);
  assert.equal(result.data.ok, true);
  assert.equal(result.data.data.roots[0].path, root);

  result = await apiJson(base, token, '/api/files/roots', { method: 'POST', body: {} });
  assert.equal(result.response.status, 405);

  result = await apiJson(base, token, '/api/files/list', { method: 'GET' });
  assert.equal(result.response.status, 405);

  result = await apiJson(base, token, '/api/files/unknown', { method: 'POST', body: {} });
  assert.equal(result.response.status, 404);

  result = await apiJson(base, null, '/api/files/content', { method: 'POST' });
  assert.equal(result.response.status, 405);

  result = await apiJson(base, token, '/api/files/list', { method: 'POST', body: { path: 123 } });
  assert.equal(result.response.status, 400);
  assert.equal(result.data.ok, false);

  result = await apiJson(base, token, '/api/files/content');
  // /api/files/content with GET but no ticket, not the JSON route.
  assert.equal(result.response.status, 405);
});

test('LAN files API: browse, stat, text, rename and move', async (t) => {
  const { base, token, root } = await startServer(t);
  const src = path.join(root, 'src');
  const dest = path.join(root, 'dest');
  await fsp.mkdir(src);
  await fsp.mkdir(dest);
  await write(path.join(src, 'note.txt'), 'hello world');
  await write(path.join(src, 'clip.mp4'), 'video-bytes');
  await fsp.mkdir(path.join(src, 'album'));

  let result = await apiJson(base, token, '/api/files/list', { body: { path: src } });
  assert.equal(result.response.status, 200);
  assert.equal(result.data.data.path, src);
  assert.equal(result.data.data.total, 3);
  const names = result.data.data.entries.map((entry) => entry.name);
  assert.deepEqual(names, ['album', 'clip.mp4', 'note.txt']);

  result = await apiJson(base, token, '/api/files/stat', { body: { path: path.join(src, 'clip.mp4') } });
  assert.equal(result.response.status, 200);
  assert.equal(result.data.data.kind, 'video');
  assert.equal(result.data.data.size, 11);

  result = await apiJson(base, token, '/api/files/text', { body: { path: path.join(src, 'note.txt') } });
  assert.equal(result.response.status, 200);
  assert.equal(result.data.data.text, 'hello world');
  assert.equal(result.data.data.truncated, false);

  result = await apiJson(base, token, '/api/files/text', { body: { path: path.join(src, 'clip.mp4') } });
  assert.equal(result.response.status, 415);
  assert.equal(result.data.ok, false);

  result = await apiJson(base, token, '/api/files/list', { body: { path: path.join(src, 'missing') } });
  assert.equal(result.response.status, 404);
  assert.equal(result.data.error, 'That file or folder no longer exists.');

  result = await apiJson(base, token, '/api/files/rename', {
    body: { path: path.join(src, 'note.txt'), name: 'renamed.md' },
  });
  assert.equal(result.response.status, 200);
  assert.equal(result.data.data.to, path.join(src, 'renamed.md'));
  assert.equal(await fsp.readFile(path.join(src, 'renamed.md'), 'utf8'), 'hello world');

  result = await apiJson(base, token, '/api/files/rename', {
    body: { path: path.join(src, 'renamed.md'), name: 'clip.mp4' },
  });
  assert.equal(result.response.status, 409);
  assert.equal(result.data.ok, false);

  result = await apiJson(base, token, '/api/files/move', {
    body: { source: path.join(src, 'renamed.md'), destinationDir: dest, conflict: 'error' },
  });
  assert.equal(result.response.status, 200);
  assert.equal(result.data.data.to, path.join(dest, 'renamed.md'));

  await write(path.join(src, 'renamed.md'), 'second');
  result = await apiJson(base, token, '/api/files/move', {
    body: { source: path.join(src, 'renamed.md'), destinationDir: dest, conflict: 'rename' },
  });
  assert.equal(result.response.status, 200);
  assert.equal(result.data.data.name, 'renamed (2).md');
  assert.equal(await fsp.readFile(path.join(dest, 'renamed.md'), 'utf8'), 'hello world');

  result = await apiJson(base, token, '/api/files/move', {
    body: { source: path.join(src, 'album'), destinationDir: path.join(src, 'album', 'inside') },
  });
  // Destination doesn't exist yet -> 404; create it and verify move_into_self.
  assert.equal(result.response.status, 404);
  await fsp.mkdir(path.join(src, 'album', 'inside'));
  result = await apiJson(base, token, '/api/files/move', {
    body: { source: path.join(src, 'album'), destinationDir: path.join(src, 'album', 'inside') },
  });
  assert.equal(result.response.status, 409);
  assert.equal(result.data.error, "A folder can't be moved into itself or one of its subfolders.");

  result = await apiJson(base, token, '/api/files/move', {
    body: { source: path.join(src, 'album'), destinationDir: dest, conflict: 'bogus' },
  });
  assert.equal(result.response.status, 400);
});

test('LAN files API: ticket-only content with HEAD, Range, 416 and safe headers', async (t) => {
  const { base, token, root } = await startServer(t);
  const bytes = Buffer.from(Array.from({ length: 256 }, (_, index) => index));
  const movie = path.join(root, 'clip.mp4');
  await fsp.writeFile(movie, bytes);
  const html = path.join(root, 'page.html');
  await write(html, '<script>alert(1)</script>');

  let result = await apiJson(base, token, '/api/files/ticket', { body: { path: movie } });
  assert.equal(result.response.status, 200);
  const ticketData = result.data.data;
  assert.match(ticketData.ticket, /^[a-f0-9]{64}$/);
  assert.equal(ticketData.url, `/api/files/content?ticket=${ticketData.ticket}`);
  assert.match(ticketData.expiresAt, /^\d{4}-\d{2}-\d{2}T/);

  // No X-Lull-Token header: the ticket alone authorizes the content GET.
  let response = await fetch(base + ticketData.url);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'video/mp4');
  assert.equal(response.headers.get('content-length'), '256');
  assert.equal(response.headers.get('accept-ranges'), 'bytes');
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.match(response.headers.get('content-security-policy'), /sandbox/);
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
  assert.match(response.headers.get('content-disposition'), /^inline;/);
  assert.ok(response.headers.get('last-modified'));
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);

  response = await fetch(base + ticketData.url, { headers: { Range: 'bytes=2-5' } });
  assert.equal(response.status, 206);
  assert.equal(response.headers.get('content-range'), 'bytes 2-5/256');
  assert.equal(response.headers.get('content-length'), '4');
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), Buffer.from([2, 3, 4, 5]));

  response = await fetch(base + ticketData.url, { method: 'HEAD', headers: { Range: 'bytes=10-19' } });
  assert.equal(response.status, 206);
  assert.equal(response.headers.get('content-range'), 'bytes 10-19/256');
  assert.equal(response.headers.get('content-length'), '10');
  assert.equal((await response.arrayBuffer()).byteLength, 0);

  response = await fetch(base + ticketData.url, { headers: { Range: 'bytes=999-' } });
  assert.equal(response.status, 416);
  assert.equal(response.headers.get('content-range'), 'bytes */256');
  assert.equal(response.headers.get('content-length'), '0');

  // A file named .html is still served as plain text, never text/html.
  result = await apiJson(base, token, '/api/files/ticket', { body: { path: html } });
  response = await fetch(base + result.data.data.url);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'text/plain; charset=utf-8');
  assert.equal(await response.text(), '<script>alert(1)</script>');

  // download:true produces an attachment disposition.
  result = await apiJson(base, token, '/api/files/ticket', { body: { path: movie, download: true } });
  response = await fetch(base + result.data.data.url, { method: 'HEAD' });
  assert.match(response.headers.get('content-disposition'), /^attachment;/);

  // Invalid ticket / missing ticket.
  response = await fetch(`${base}/api/files/content?ticket=${'a'.repeat(64)}`);
  assert.equal(response.status, 403);
  response = await fetch(`${base}/api/files/content`);
  assert.equal(response.status, 403);

  // Ticket issue rejects malformed bodies.
  result = await apiJson(base, token, '/api/files/ticket', { body: { path: movie, download: 'yes' } });
  assert.equal(result.response.status, 400);
  result = await apiJson(base, token, '/api/files/ticket', { body: { path: '' } });
  assert.equal(result.response.status, 400);

  // Deleting/moving the file after issuing a ticket makes content return 404.
  await fsp.rename(movie, path.join(root, 'moved.mp4'));
  response = await fetch(base + ticketData.url);
  assert.equal(response.status, 404);
  const missing = await response.json();
  assert.equal(missing.ok, false);
});

test('LAN files API: thumbnails for images/videos and validation', async (t) => {
  const { base, token, root } = await startServer(t);
  const icon = path.join(root, 'photo.png');
  await fsp.copyFile(path.join(__dirname, '..', 'assets', 'icon.png'), icon);
  const text = path.join(root, 'note.txt');
  await write(text, 'hello');

  let result = await apiJson(base, token, '/api/files/thumbnails', { body: { paths: [icon, text] } });
  assert.equal(result.response.status, 200);
  assert.match(result.data.data.thumbs[icon], /^data:image\/jpeg;base64,/);
  assert.equal(result.data.data.thumbs[text], null);

  result = await apiJson(base, token, '/api/files/thumbnails', { body: { paths: 'nope' } });
  assert.equal(result.response.status, 400);
  result = await apiJson(base, token, '/api/files/thumbnails', {
    body: { paths: Array.from({ length: 31 }, (_, i) => `${icon}${i}`) },
  });
  assert.equal(result.response.status, 400);
});

test('LAN files API: JSON body limit is 32 KB for files', async (t) => {
  const { base, token, root } = await startServer(t);
  const big = path.join(root, 'x'.repeat(100));
  let result = await apiJson(base, token, '/api/files/list', { body: { path: big, padding: 'a'.repeat(33 * 1024) } });
  assert.equal(result.response.status, 413);
  assert.equal(result.data.ok, false);

  // Existing small-body endpoints still work with the default 4 KB limit.
  result = await apiJson(base, token, '/api/files/list', { body: { path: root } });
  assert.equal(result.response.status, 200);
});
