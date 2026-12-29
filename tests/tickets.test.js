'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createTicketStore, TICKET_TTL_MS } = require('../src/files/tickets');

function fakeRandom(seed = 0) {
  let n = seed;
  return (size) => {
    n += 1;
    const buffer = Buffer.alloc(size);
    for (let i = 0; i < size; i += 1) buffer[i] = (n * 31 + i * 7) & 0xff;
    return buffer;
  };
}

test('tickets: issue and get a scoped ticket', () => {
  let now = 1000000;
  const store = createTicketStore({ now: () => now, randomBytes: fakeRandom() });
  const issued = store.issue({ path: 'C:\\Videos\\clip.mp4', download: false });
  assert.match(issued.ticket, /^[a-f0-9]{64}$/);
  assert.equal(new Date(issued.expiresAt).getTime(), now + TICKET_TTL_MS);
  assert.deepEqual(store.get(issued.ticket), { path: 'C:\\Videos\\clip.mp4', download: false });
  assert.equal(store.size(), 1);
});

test('tickets: download flag defaults to false and can be true', () => {
  const store = createTicketStore({ randomBytes: fakeRandom(10) });
  const a = store.issue({ path: 'C:\\a.txt' });
  assert.equal(store.get(a.ticket).download, false);
  const b = store.issue({ path: 'C:\\b.txt', download: true });
  assert.equal(store.get(b.ticket).download, true);
});

test('tickets: invalid, unknown and expired tickets return null', () => {
  let now = 5000;
  const store = createTicketStore({ now: () => now, ttlMs: 1000, randomBytes: fakeRandom() });
  const issued = store.issue({ path: 'C:\\file.bin' });

  assert.equal(store.get('nope'), null);
  assert.equal(store.get('a'.repeat(64)), null);
  assert.equal(store.get(null), null);
  assert.equal(store.get(undefined), null);

  now += 999;
  assert.ok(store.get(issued.ticket));
  now += 1;
  assert.equal(store.get(issued.ticket), null);
  assert.equal(store.size(), 0);
});

test('tickets: expiresAt string and eviction of oldest beyond max', () => {
  let now = 1000;
  const store = createTicketStore({ now: () => now, max: 3, randomBytes: fakeRandom(100) });
  const first = store.issue({ path: 'C:\\1' });
  now += 1;
  const second = store.issue({ path: 'C:\\2' });
  now += 1;
  const third = store.issue({ path: 'C:\\3' });
  now += 1;
  const fourth = store.issue({ path: 'C:\\4' });

  assert.equal(store.size(), 3);
  assert.equal(store.get(first.ticket), null);
  assert.deepEqual(store.get(second.ticket), { path: 'C:\\2', download: false });
  assert.deepEqual(store.get(third.ticket), { path: 'C:\\3', download: false });
  assert.deepEqual(store.get(fourth.ticket), { path: 'C:\\4', download: false });
});

test('tickets: clear removes all tickets and expired tickets are pruned on issue', () => {
  let now = 0;
  const store = createTicketStore({ now: () => now, ttlMs: 100, max: 2, randomBytes: fakeRandom() });
  const a = store.issue({ path: 'C:\\a' });
  now = 200;
  const b = store.issue({ path: 'C:\\b' });
  assert.equal(store.size(), 1);
  assert.equal(store.get(a.ticket), null);
  assert.ok(store.get(b.ticket));
  store.clear();
  assert.equal(store.size(), 0);
  assert.equal(store.get(b.ticket), null);
});
