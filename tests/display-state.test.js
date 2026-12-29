'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { spawn } = require('node:child_process');

const {
  createDisplayStateMonitor,
  HELPER_PATH,
  VALID_STATES,
} = require('../src/display-state');

function makeFakeSpawner() {
  const calls = [];
  function spawnImpl(command, args, options) {
    const proc = new EventEmitter();
    proc.stdout = new PassThrough();
    proc.stderr = new PassThrough();
    proc.stdin = new PassThrough();
    proc.killed = false;
    proc.kill = () => {
      if (proc.killed) return;
      proc.killed = true;
      proc.emit('exit', null, 'SIGTERM');
    };
    calls.push({ command, args, options, proc });
    return proc;
  }
  return { spawnImpl, calls };
}

function line(value) {
  return `${JSON.stringify(value)}\n`;
}

async function waitFor(predicate, timeoutMs = 1000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (predicate()) return;
    if (Date.now() > deadline) throw new Error('Timed out waiting for condition');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

test('display monitor: parses initial and changed display states, ignores bad lines', async () => {
  const { spawnImpl, calls } = makeFakeSpawner();
  const events = [];
  const log = { warn() {}, error() {} };
  const monitor = createDisplayStateMonitor({
    helperPath: HELPER_PATH,
    spawnImpl,
    log,
    onChange: (state, at) => events.push({ state, at }),
  });
  assert.deepEqual(monitor.getState(), { state: 'unknown', reportedAt: null });

  monitor.start();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, HELPER_PATH);
  assert.equal(calls[0].options.windowsHide, true);
  assert.deepEqual(calls[0].options.stdio, ['pipe', 'pipe', 'pipe']);
  assert.equal(monitor.isRunning(), true);

  const stdout = calls[0].proc.stdout;
  stdout.write(line({ event: 'display', state: 'on', value: 1, at: '2026-01-01T00:00:00Z' }));
  await waitFor(() => events.length === 1);
  assert.equal(events[0].state, 'on');
  assert.equal(monitor.getState().state, 'on');
  assert.match(monitor.getState().reportedAt, /^\d{4}-\d{2}-\d{2}T/);

  stdout.write('not json\n');
  stdout.write(line({ event: 'display', state: 'bogus', value: 9 }));
  stdout.write(line({ event: 'something', state: 'off' }));
  stdout.write(line({ event: 'error', code: 'x', detail: 1 }));
  stdout.write(line({ event: 'display', state: 'off', value: 0 }));
  await waitFor(() => events.length === 2);
  assert.equal(events[1].state, 'off');
  assert.equal(monitor.getState().state, 'off');

  stdout.write(line({ event: 'display', state: 'dimmed', value: 2 }));
  await waitFor(() => events.length === 3);
  assert.equal(events[2].state, 'dimmed');
  assert.equal(monitor.getState().state, 'dimmed');

  monitor.stop();
  assert.equal(monitor.isRunning(), false);
  assert.equal(calls[0].proc.killed, true);
  assert.equal(calls[0].proc.stdin.writableEnded, true);
  assert.deepEqual([...VALID_STATES].sort(), ['dimmed', 'off', 'on']);
});

test('display monitor: restarts after an unexpected exit and stops cleanly', async () => {
  const { spawnImpl, calls } = makeFakeSpawner();
  const monitor = createDisplayStateMonitor({
    helperPath: HELPER_PATH,
    spawnImpl,
    log: { warn() {}, error() {} },
    restartDelayMs: 15,
  });
  monitor.start();
  assert.equal(calls.length, 1);

  calls[0].proc.stdout.write(line({ event: 'display', state: 'on', value: 1 }));
  await waitFor(() => monitor.getState().state === 'on');

  // Simulate the helper crashing.
  calls[0].proc.emit('exit', 1, null);
  await waitFor(() => calls.length === 2);
  assert.equal(monitor.isRunning(), true);
  calls[1].proc.stdout.write(line({ event: 'display', state: 'off', value: 0 }));
  await waitFor(() => monitor.getState().state === 'off');

  monitor.stop();
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(calls.length, 2, 'stopped monitor must not restart the helper');
  assert.equal(calls[1].proc.killed, true);
});

test('display monitor: missing helper leaves state unknown without spawning', () => {
  const { spawnImpl, calls } = makeFakeSpawner();
  const warnings = [];
  const monitor = createDisplayStateMonitor({
    helperPath: path.join(__dirname, 'missing-DisplayState.exe'),
    spawnImpl,
    log: { warn: (...args) => warnings.push(args.join(' ')), error() {} },
  });
  monitor.start();
  assert.equal(calls.length, 0);
  assert.deepEqual(monitor.getState(), { state: 'unknown', reportedAt: null });
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /missing/i);
  monitor.stop();
});

test('DisplayState.exe: --check and initial live report', { timeout: 15000 }, async (t) => {
  if (process.platform !== 'win32' || !fs.existsSync(HELPER_PATH)) {
    t.skip('DisplayState.exe is only built on Windows');
    return;
  }

  const check = await new Promise((resolve, reject) => {
    const child = spawn(HELPER_PATH, ['--check'], { windowsHide: true });
    let out = '';
    child.stdout.on('data', (chunk) => { out += chunk; });
    child.on('error', reject);
    child.on('exit', (code) => resolve({ code, out }));
  });
  assert.equal(check.code, 0);
  assert.match(check.out, /DisplayState helper ready/);

  const first = await new Promise((resolve, reject) => {
    const child = spawn(HELPER_PATH, [], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let buffer = '';
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* ignore */ }
      reject(new Error('DisplayState helper did not report an initial state'));
    }, 5000);
    child.stdout.on('data', (chunk) => {
      buffer += String(chunk);
      const index = buffer.indexOf('\n');
      if (index >= 0) {
        clearTimeout(timer);
        const firstLine = buffer.slice(0, index);
        let parsed = null;
        try { parsed = JSON.parse(firstLine); } catch { /* ignore */ }
        try { child.stdin.end(); } catch { /* ignore */ }
        resolve({ child, parsed });
      }
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });

  assert.equal(first.parsed.event, 'display');
  assert.ok(['on', 'off', 'dimmed'].includes(first.parsed.state), `unexpected state ${first.parsed.state}`);
  const exitCode = await new Promise((resolve) => {
    const timer = setTimeout(() => {
      try { first.child.kill(); } catch { /* ignore */ }
      resolve('timeout');
    }, 5000);
    first.child.on('exit', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
  assert.equal(exitCode, 0);
});
