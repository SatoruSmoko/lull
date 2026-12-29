'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = fs.promises;
const os = require('node:os');
const path = require('node:path');

const { createRelayServer } = require('../relay/server');
const { createCloudAgent } = require('../src/cloud');
const { createFileManager } = require('../src/files');
const { createThumbnailService } = require('../src/thumbnails');

const AGENT_KEY = 'test-agent-key';
const PAIR_CODE = 'TEST2345';

async function makeTempDir(t) {
  const created = await fsp.mkdtemp(path.join(os.tmpdir(), 'lull-relay-files-test-'));
  t.after(async () => {
    await fsp.rm(created, { recursive: true, force: true });
  });
  return fsp.realpath(created);
}

async function write(filePath, content) {
  await fsp.mkdir(path.dirname(filePath), { recursive: true });
  await fsp.writeFile(filePath, content);
}

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve(server.address().port);
    });
  });
}

async function waitFor(predicate, timeoutMs = 5000, label = 'condition') {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await predicate()) return;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

function makeActions(fileManager, hooks = {}, thumbnailService = createThumbnailService({ log: { warn() {}, error() {} } })) {
  return {
    filesRoots: async () => ({ data: await fileManager.listRoots() }),
    filesList: async (payload) => ({ data: await fileManager.listDirectory(payload.path) }),
    filesStat: async (payload) => ({ data: await fileManager.statFile(payload.path) }),
    filesText: async (payload) => ({ data: await fileManager.readText(payload.path) }),
    filesRename: async (payload) => ({ data: await fileManager.renameEntry(payload.path, payload.name) }),
    filesMove: async (payload) => ({ data: await fileManager.moveEntry(payload) }),
    filesThumbnails: async (payload) => ({ data: await thumbnailService.getThumbnails(payload.paths) }),
    filesOpenStream: async (payload) => {
      const { meta, stream } = await fileManager.openStream(payload.path, payload.range, {
        head: payload.head === true,
        download: payload.download === true,
      });
      if (hooks.onStream) hooks.onStream(payload, stream);
      return { data: meta, stream };
    },
  };
}

async function startStack(t, { relayOptions = {}, onStream, wrapFetch, root: providedRoot } = {}) {
  const root = providedRoot || (await makeTempDir(t));
  const fileManager = createFileManager({
    knownFolders: { home: root },
    log: { warn() {}, error() {} },
  });

  const relay = createRelayServer({
    agentKey: AGENT_KEY,
    log: { warn() {}, error() {} },
    ...relayOptions,
  });
  const port = await listen(relay.server);
  const base = `http://127.0.0.1:${port}`;

  const resultBodies = [];
  const baseFetch = async (url, options) => {
    const response = await fetch(url, options);
    if (String(url).includes('/agent/result') && options && typeof options.body === 'string') {
      try {
        resultBodies.push(JSON.parse(options.body));
      } catch {
        // Ignore non-JSON bodies.
      }
    }
    return response;
  };

  const cloud = createCloudAgent({
    url: base,
    agentKey: AGENT_KEY,
    pairCode: PAIR_CODE,
    getState: () => ({ mode: 'idle', totalMs: 0, remainingMs: 0, endAt: null, error: null }),
    actions: makeActions(fileManager, { onStream }),
    log: { warn() {}, error() {}, log() {} },
    fetchImpl: wrapFetch ? wrapFetch(baseFetch) : baseFetch,
    pollWaitMs: 2000,
  });

  t.after(async () => {
    cloud.stop();
    await relay.stop();
  });

  cloud.start();
  await waitFor(async () => {
    const response = await fetch(`${base}/healthz`);
    const data = await response.json();
    return data.agentConnected === true;
  }, 5000, 'cloud agent registration');

  // Pair a phone and return its session token.
  let response = await fetch(`${base}/api/pair`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: PAIR_CODE }),
  });
  let data = await response.json();
  assert.equal(response.status, 200, JSON.stringify(data));
  assert.equal(data.ok, true);
  const token = data.token;

  return { root, base, relay, cloud, token, fileManager, resultBodies };
}

async function phoneJson(base, token, pathname, { method = 'POST', body } = {}) {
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

test('relay server disables Node requestTimeout for long media uploads', async (t) => {
  const relay = createRelayServer({ agentKey: AGENT_KEY, log: { warn() {}, error() {} } });
  const port = await listen(relay.server);
  t.after(async () => {
    await relay.stop();
  });
  assert.ok(port > 0);
  assert.equal(relay.server.requestTimeout, 0);
});

test('relay files: pairing, auth, offline behavior and malformed requests', async (t) => {
  const root = await makeTempDir(t);
  await write(path.join(root, 'clip.mp4'), 'video');
  const relay = createRelayServer({
    agentKey: AGENT_KEY,
    log: { warn() {}, error() {} },
    commandTimeoutMs: 300,
  });
  const port = await listen(relay.server);
  t.after(async () => {
    await relay.stop();
  });
  const base = `http://127.0.0.1:${port}`;

  // Make the relay think a phone is paired even though no desktop agent is online.
  const token = 'b'.repeat(48);
  relay.phoneTokens.add(token);

  let result = await phoneJson(base, null, '/api/files/roots', { method: 'GET' });
  assert.equal(result.response.status, 401);

  result = await phoneJson(base, token, '/api/files/roots', { method: 'GET' });
  assert.equal(result.response.status, 503);
  assert.match(result.data.error, /offline/);

  result = await phoneJson(base, token, '/api/files/list', { body: { path: root } });
  assert.equal(result.response.status, 503);

  // Tickets can be issued without an agent, but content needs the PC online.
  result = await phoneJson(base, token, '/api/files/ticket', { body: { path: path.join(root, 'clip.mp4') } });
  assert.equal(result.response.status, 200);
  const url = result.data.data.url;
  let response = await fetch(base + url);
  assert.equal(response.status, 503);

  // Invalid tickets are rejected before the offline check.
  response = await fetch(`${base}/api/files/content?ticket=${'c'.repeat(64)}`);
  assert.equal(response.status, 403);
  response = await fetch(`${base}/api/files/content`);
  assert.equal(response.status, 403);

  // A ticket for a real path with an online agent but no response -> command timeout.
  await fetch(`${base}/agent/register`, {
    method: 'POST',
    headers: { 'X-Lull-Agent-Key': AGENT_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ pairCode: PAIR_CODE }),
  });
  const pairResponse = await fetch(`${base}/api/pair`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: PAIR_CODE }),
  });
  const pairData = await pairResponse.json();
  assert.equal(pairResponse.status, 200);
  const realToken = pairData.token;

  result = await phoneJson(base, realToken, '/api/files/move', { body: { source: '', destinationDir: '' } });
  assert.equal(result.response.status, 400);
  result = await phoneJson(base, realToken, '/api/files/rename', { body: { path: path.join(root, 'clip.mp4'), name: '' } });
  assert.equal(result.response.status, 400);
  result = await phoneJson(base, realToken, '/api/files/list', { method: 'GET' });
  assert.equal(result.response.status, 405);
  result = await phoneJson(base, realToken, '/api/files/list', {
    body: { path: root, padding: 'x'.repeat(33 * 1024) },
  });
  assert.equal(result.response.status, 413);

  result = await phoneJson(base, realToken, '/api/files/ticket', { body: { path: path.join(root, 'clip.mp4') } });
  assert.equal(result.response.status, 200);
  const timedUrl = result.data.data.url;
  const started = Date.now();
  response = await fetch(base + timedUrl);
  const timedData = await response.json();
  assert.equal(response.status, 504);
  assert.equal(timedData.ok, false);
  assert.ok(Date.now() - started >= 200);

  // Static routes for the Files UI are served by the relay too.
  response = await fetch(`${base}/files.js`);
  assert.equal(response.status, 200);
  response = await fetch(`${base}/files.css`);
  assert.equal(response.status, 200);
});

test('relay files: JSON endpoints match LAN behavior through the cloud agent', async (t) => {
  const { root, base, token } = await startStack(t);
  const src = path.join(root, 'src');
  const dest = path.join(root, 'dest');
  await fsp.mkdir(src);
  await fsp.mkdir(dest);
  await write(path.join(src, 'note.txt'), 'hello relay');
  await write(path.join(src, 'clip.mp4'), 'video-bytes');

  let result = await phoneJson(base, token, '/api/files/roots', { method: 'GET' });
  assert.equal(result.response.status, 200);
  assert.equal(result.data.ok, true);
  assert.equal(result.data.data.roots[0].path, root);

  result = await phoneJson(base, token, '/api/files/list', { body: { path: src } });
  assert.equal(result.response.status, 200);
  assert.equal(result.data.ok, true);
  assert.equal(result.data.data.path, src);
  assert.deepEqual(result.data.data.entries.map((entry) => entry.name), ['clip.mp4', 'note.txt']);

  result = await phoneJson(base, token, '/api/files/stat', { body: { path: path.join(src, 'clip.mp4') } });
  assert.equal(result.response.status, 200);
  assert.equal(result.data.data.kind, 'video');
  assert.equal(result.data.data.size, 11);

  result = await phoneJson(base, token, '/api/files/text', { body: { path: path.join(src, 'note.txt') } });
  assert.equal(result.response.status, 200);
  assert.equal(result.data.data.text, 'hello relay');

  result = await phoneJson(base, token, '/api/files/text', { body: { path: path.join(src, 'clip.mp4') } });
  assert.equal(result.response.status, 415);

  result = await phoneJson(base, token, '/api/files/rename', {
    body: { path: path.join(src, 'note.txt'), name: 'renamed.md' },
  });
  assert.equal(result.response.status, 200);
  assert.equal(result.data.data.to, path.join(src, 'renamed.md'));

  result = await phoneJson(base, token, '/api/files/rename', {
    body: { path: path.join(src, 'renamed.md'), name: 'clip.mp4' },
  });
  assert.equal(result.response.status, 409);

  result = await phoneJson(base, token, '/api/files/move', {
    body: { source: path.join(src, 'renamed.md'), destinationDir: dest, conflict: 'error' },
  });
  assert.equal(result.response.status, 200);
  assert.equal(result.data.data.to, path.join(dest, 'renamed.md'));
  assert.equal(await fsp.readFile(path.join(dest, 'renamed.md'), 'utf8'), 'hello relay');

  result = await phoneJson(base, token, '/api/files/list', { body: { path: path.join(root, 'missing') } });
  assert.equal(result.response.status, 404);
  assert.equal(result.data.error, 'That file or folder no longer exists.');

  const icon = path.join(src, 'photo.png');
  await fsp.copyFile(path.join(__dirname, '..', 'assets', 'icon.png'), icon);
  result = await phoneJson(base, token, '/api/files/thumbnails', { body: { paths: [icon] } });
  assert.equal(result.response.status, 200);
  assert.match(result.data.data.thumbs[icon], /^data:image\/jpeg;base64,/);
  result = await phoneJson(base, token, '/api/files/thumbnails', { body: { paths: 'bad' } });
  assert.equal(result.response.status, 400);
});

test('relay files: remote video content streams with Range, HEAD, 416 and safe headers', async (t) => {
  const { root, base, token, resultBodies } = await startStack(t);
  const bytes = Buffer.from(Array.from({ length: 256 }, (_, index) => index));
  const movie = path.join(root, 'clip.mp4');
  await fsp.writeFile(movie, bytes);
  const html = path.join(root, 'page.html');
  await write(html, '<h1>raw</h1>');

  let result = await phoneJson(base, token, '/api/files/ticket', { body: { path: movie } });
  assert.equal(result.response.status, 200);
  const ticketData = result.data.data;
  assert.match(ticketData.ticket, /^[a-f0-9]{64}$/);
  assert.equal(ticketData.url, `/api/files/content?ticket=${ticketData.ticket}`);

  // Full stream (no token header; ticket only).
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
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);

  // First range (initial playback / metadata).
  response = await fetch(base + ticketData.url, { headers: { Range: 'bytes=0-9' } });
  assert.equal(response.status, 206);
  assert.equal(response.headers.get('content-range'), 'bytes 0-9/256');
  assert.equal(response.headers.get('content-length'), '10');
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes.subarray(0, 10));

  // Second range on the same ticket (simulates seeking forward).
  response = await fetch(base + ticketData.url, { headers: { Range: 'bytes=100-119' } });
  assert.equal(response.status, 206);
  assert.equal(response.headers.get('content-range'), 'bytes 100-119/256');
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes.subarray(100, 120));

  // Suffix range (moov atom at end of MP4).
  response = await fetch(base + ticketData.url, { headers: { Range: 'bytes=-8' } });
  assert.equal(response.status, 206);
  assert.equal(response.headers.get('content-range'), 'bytes 248-255/256');
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes.subarray(248));

  // HEAD.
  response = await fetch(base + ticketData.url, { method: 'HEAD', headers: { Range: 'bytes=0-9' } });
  assert.equal(response.status, 206);
  assert.equal(response.headers.get('content-range'), 'bytes 0-9/256');
  assert.equal(response.headers.get('content-length'), '10');
  assert.equal((await response.arrayBuffer()).byteLength, 0);

  // 416.
  response = await fetch(base + ticketData.url, { headers: { Range: 'bytes=999-' } });
  assert.equal(response.status, 416);
  assert.equal(response.headers.get('content-range'), 'bytes */256');
  assert.equal(response.headers.get('content-length'), '0');

  // download:true -> attachment.
  result = await phoneJson(base, token, '/api/files/ticket', { body: { path: movie, download: true } });
  response = await fetch(base + result.data.data.url, { method: 'HEAD' });
  assert.match(response.headers.get('content-disposition'), /^attachment;/);

  // HTML is served as plain text through the tunnel too.
  result = await phoneJson(base, token, '/api/files/ticket', { body: { path: html } });
  response = await fetch(base + result.data.data.url);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'text/plain; charset=utf-8');
  assert.equal(await response.text(), '<h1>raw</h1>');

  // Agent result JSON for filesOpenStream carries metadata only, never the stream.
  const streamResults = resultBodies.filter((body) => body && body.data && body.data.headers);
  assert.ok(streamResults.length > 0);
  for (const body of streamResults) {
    assert.equal(Object.prototype.hasOwnProperty.call(body, 'stream'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(body.data, 'stream'), false);
    assert.ok(body.data.headers['Content-Length'] !== undefined || body.data.status === 416);
  }

  // Missing ticket / malformed ticket.
  response = await fetch(`${base}/api/files/content?ticket=${'d'.repeat(64)}`);
  assert.equal(response.status, 403);
  response = await fetch(`${base}/api/files/content`);
  assert.equal(response.status, 403);

  // Content of a moved file returns 404.
  await fsp.rename(movie, path.join(root, 'moved.mp4'));
  response = await fetch(base + ticketData.url);
  assert.equal(response.status, 404);
});

test('relay files: aborting a phone stream cancels the desktop upload and stream', async (t) => {
  const root = await makeTempDir(t);
  // Large enough that the upload does not finish before the phone aborts.
  const big = path.join(root, 'big.mp4');
  await fsp.writeFile(big, Buffer.alloc(16 * 1024 * 1024, 0x5a));

  let resolveClosed;
  const closed = new Promise((resolve) => {
    resolveClosed = resolve;
  });
  let openedStream = false;

  const { base, token } = await startStack(t, {
    root,
    onStream: (payload, stream) => {
      if (stream && payload.path === big) {
        openedStream = true;
        stream.once('close', () => resolveClosed());
      }
    },
  });

  const ticketResult = await phoneJson(base, token, '/api/files/ticket', { body: { path: big } });
  assert.equal(ticketResult.response.status, 200);
  const url = ticketResult.data.data.url;

  const controller = new AbortController();
  const response = await fetch(base + url, {
    headers: { Range: 'bytes=0-' },
    signal: controller.signal,
  });
  assert.equal(response.status, 206);
  const reader = response.body.getReader();
  const first = await reader.read();
  assert.ok(first.value && first.value.length > 0);
  assert.equal(openedStream, true);

  // Cancel the phone's body read (what a browser does on seek/close).
  await reader.cancel();
  controller.abort();

  await Promise.race([
    closed,
    new Promise((_, reject) => setTimeout(() => reject(new Error('PC file stream was not closed after phone abort')), 5000)),
  ]);

  // The relay remains usable and cleans up after the aborted entry.
  const second = await fetch(base + url, { headers: { Range: 'bytes=0-3' } });
  assert.equal(second.status, 206);
  assert.equal(second.headers.get('content-range'), 'bytes 0-3/16777216');
  assert.equal((await second.arrayBuffer()).byteLength, 4);
});
