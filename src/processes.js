'use strict';

const { execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const HELPER_PATH = path.join(__dirname, '..', 'native', 'ProcessHelper.exe');
const LIST_SAMPLE_MS = 300;
const DETAIL_SAMPLE_MS = 300;
const LIST_CACHE_MS = 750;
const LIST_TIMEOUT_MS = 15000;
const DETAIL_TIMEOUT_MS = 12000;
const KILL_TIMEOUT_MS = 8000;
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;

let listCache = null;

function codedError(message, statusCode, code) {
  const error = new Error(message);
  error.statusCode = statusCode;
  error.code = code;
  return error;
}

function parsePid(value) {
  const pid = Number(value);
  if (!Number.isInteger(pid) || pid <= 0 || pid > 0x7fffffff) {
    throw codedError('Invalid process ID.', 400, 'invalid_pid');
  }
  return pid;
}

function runHelper(args, timeoutMs) {
  return new Promise((resolve, reject) => {
    if (!fs.existsSync(HELPER_PATH)) {
      reject(codedError('The process helper is missing. Rebuild it with "npm run build:helper".', 500, 'missing_helper'));
      return;
    }

    execFile(
      HELPER_PATH,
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
            if (code === 'protected') statusCode = 403;
            else if (code === 'not_found') statusCode = 404;
            else if (code === 'invalid') statusCode = 400;
            reject(codedError(parsed.error, statusCode, code));
          } else if (error.killed) {
            reject(codedError('The process helper took too long to respond.', 504, 'timeout'));
          } else {
            reject(codedError(`The process helper failed: ${error.message}`, 500, 'helper_failed'));
          }
          return;
        }

        if (!parsed || parsed.ok !== true) {
          reject(
            codedError(
              parsed && parsed.error ? parsed.error : 'The process helper returned an invalid response.',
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

function decorate(processInfo) {
  if (!processInfo || typeof processInfo !== 'object') return processInfo;
  const name = typeof processInfo.name === 'string' ? processInfo.name : '';
  const isSelf = processInfo.pid === process.pid;
  const isLull = Boolean(processInfo.isLull) || isSelf || name.toLowerCase() === 'lull';
  const decorated = { ...processInfo, isLull };

  if (isSelf) {
    decorated.protected = true;
    decorated.protectedReason = "Lull can't end itself here. Use Quit on the Timer screen.";
  }
  return decorated;
}

async function listProcesses({ fresh = false } = {}) {
  const now = Date.now();
  if (!fresh && listCache && now - listCache.at < LIST_CACHE_MS) {
    return listCache.promise;
  }

  const promise = runHelper(['list', String(LIST_SAMPLE_MS)], LIST_TIMEOUT_MS).then((result) => ({
    sampledAt: result.sampledAt,
    sampleMs: result.sampleMs,
    logicalProcessors: result.logicalProcessors,
    processes: (Array.isArray(result.processes) ? result.processes : []).map(decorate),
  }));

  const entry = { at: now, promise };
  listCache = entry;

  try {
    return await promise;
  } catch (error) {
    if (listCache === entry) listCache = null;
    throw error;
  }
}

async function getProcessDetail(inputPid) {
  const pid = parsePid(inputPid);
  const result = await runHelper(['detail', String(pid), String(DETAIL_SAMPLE_MS)], DETAIL_TIMEOUT_MS);
  return decorate(result.process);
}

async function endProcess(inputPid) {
  const pid = parsePid(inputPid);
  listCache = null;
  const result = await runHelper(['kill', String(pid), String(process.pid)], KILL_TIMEOUT_MS);
  listCache = null;
  return result;
}

module.exports = { listProcesses, getProcessDetail, endProcess, parsePid };
