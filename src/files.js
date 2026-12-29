'use strict';

// IMPORTANT: Viewing, previewing or playing a file from the phone is read-only
// on the PC. This module only reads bytes/streams with Node's fs module and
// copies them to the phone; it never launches a file with its default app,
// opens Explorer, invokes a media player, or calls ShellExecute/child_process.
// Rename and move only change names/parent folders. Keep it that way.

const fs = require('node:fs');
const path = require('node:path');
const { TextDecoder } = require('node:util');

const {
  MAX_PATH_CHARS,
  MAX_NAME_CHARS,
  codedError,
  stripLongPrefix,
  normalizeAbsolutePath,
  isDriveRoot,
  childPath,
  dirname,
  basename,
  isSameOrInside,
  validateEntryName,
  autoRenameCandidate,
  isCaseOnlyRename,
} = require('./files/paths');
const { classifyFile, contentTypeForFile } = require('./files/kinds');
const { parseRange, buildStreamHeaders } = require('./files/range');

const fsp = fs.promises;
const win = path.win32;

const MAX_DIRECTORY_ENTRIES = 2000;
const MAX_TEXT_BYTES = 256 * 1024;
const NAME_CONFLICT_ATTEMPTS = 1000;
const LIST_STAT_CONCURRENCY = 32;

const KNOWN_ROOT_DEFS = [
  ['home', 'Home'],
  ['desktop', 'Desktop'],
  ['documents', 'Documents'],
  ['downloads', 'Downloads'],
  ['music', 'Music'],
  ['pictures', 'Pictures'],
  ['videos', 'Videos'],
];

const SORTER = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

function iso(ms) {
  const date = new Date(Number(ms));
  return Number.isNaN(date.getTime()) ? new Date(0).toISOString() : date.toISOString();
}

function mapFsError(error, fallbackMessage = 'The file command failed on the PC.') {
  if (error && Number.isInteger(error.statusCode)) return error;
  const code = error && error.code;
  switch (code) {
    case 'ENOENT':
      return codedError('That file or folder no longer exists.', 404, 'not_found');
    case 'EACCES':
    case 'EPERM':
      return codedError('Windows denied access to that file or folder.', 403, 'access_denied');
    case 'ENOTDIR':
      return codedError("That path isn't a folder.", 400, 'not_a_directory');
    case 'EISDIR':
      return codedError('That path is a folder, not a file.', 400, 'not_a_file');
    case 'ENAMETOOLONG':
      return codedError('That path or name is too long.', 400, 'path_too_long');
    case 'EEXIST':
      return codedError('Something with that name already exists.', 409, 'destination_exists');
    case 'EXDEV':
      return codedError(
        "Moving between drives isn't supported yet. Move the item to a folder on the same drive.",
        409,
        'cross_device',
      );
    default:
      return codedError(fallbackMessage, 500, 'fs_error');
  }
}

async function existsWithStat(filePath) {
  try {
    const stat = await fsp.stat(filePath);
    return stat;
  } catch {
    return null;
  }
}

async function lstatOrNull(filePath) {
  try {
    return await fsp.lstat(filePath);
  } catch (error) {
    if (error && error.code === 'ENOENT') return null;
    throw error;
  }
}

function createFileManager({ knownFolders = {}, log = console } = {}) {
  let mutationTail = Promise.resolve();

  function withMutationLock(fn) {
    const run = mutationTail.then(fn, fn);
    // Keep the tail fulfilled so one failed operation does not poison the queue.
    mutationTail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async function listRoots() {
    const roots = [];
    const seen = new Set();

    async function tryAdd(id, label, rawPath) {
      if (typeof rawPath !== 'string' || !rawPath) return;
      let normalized;
      try {
        normalized = normalizeAbsolutePath(rawPath);
      } catch {
        return;
      }
      const key = normalized.toLowerCase();
      if (seen.has(key)) return;
      const stat = await existsWithStat(normalized);
      if (!stat || !stat.isDirectory()) return;
      seen.add(key);
      roots.push({ id, label, path: normalized });
    }

    for (const [key, label] of KNOWN_ROOT_DEFS) {
      await tryAdd(key, label, knownFolders[key]);
    }

    const letterResults = await Promise.all(
      'CDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map(async (letter) => {
        const drivePath = `${letter}:\\`;
        const stat = await existsWithStat(drivePath);
        return stat && stat.isDirectory() ? letter : null;
      }),
    );

    for (const letter of letterResults) {
      if (!letter) continue;
      await tryAdd(`drive-${letter.toLowerCase()}`, `Local Disk (${letter}:)`, `${letter}:\\`);
    }

    return { roots };
  }

  async function listDirectory(inputPath) {
    const dirPath = normalizeAbsolutePath(inputPath);

    let dirStat;
    try {
      dirStat = await fsp.stat(dirPath);
    } catch (error) {
      throw mapFsError(error);
    }
    if (!dirStat.isDirectory()) {
      throw codedError("That path isn't a folder.", 400, 'not_a_directory');
    }

    let dirents;
    try {
      dirents = await fsp.readdir(dirPath, { withFileTypes: true });
    } catch (error) {
      throw mapFsError(error);
    }

    const entries = new Array(dirents.length).fill(null);
    let nextIndex = 0;

    async function worker() {
      for (;;) {
        const index = nextIndex;
        nextIndex += 1;
        if (index >= dirents.length) return;

        const dirent = dirents[index];
        const fullPath = childPath(dirPath, dirent.name);
        let stat;
        try {
          stat = await fsp.stat(fullPath);
        } catch {
          // Entry vanished or is inaccessible; skip it.
          continue;
        }

        if (stat.isDirectory()) {
          entries[index] = {
            name: dirent.name,
            type: 'folder',
            kind: 'folder',
            size: null,
            modifiedAt: iso(stat.mtimeMs),
            mime: null,
          };
        } else if (stat.isFile()) {
          const classified = classifyFile(dirent.name);
          entries[index] = {
            name: dirent.name,
            type: 'file',
            kind: classified.kind,
            size: stat.size,
            modifiedAt: iso(stat.mtimeMs),
            mime: classified.mime,
          };
        }
      }
    }

    const workerCount = Math.min(LIST_STAT_CONCURRENCY, Math.max(1, dirents.length));
    await Promise.all(Array.from({ length: workerCount }, () => worker()));

    const list = entries.filter(Boolean);
    list.sort((a, b) => {
      if (a.type !== b.type) return a.type === 'folder' ? -1 : 1;
      return (
        SORTER.compare(a.name, b.name) ||
        (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
      );
    });

    const total = list.length;
    const truncated = total > MAX_DIRECTORY_ENTRIES;
    const root = isDriveRoot(dirPath);

    return {
      path: dirPath,
      parent: root ? null : dirname(dirPath),
      name: root ? win.parse(dirPath).root : basename(dirPath),
      entries: truncated ? list.slice(0, MAX_DIRECTORY_ENTRIES) : list,
      total,
      truncated,
      scannedAt: new Date().toISOString(),
    };
  }

  async function statFile(inputPath) {
    const filePath = normalizeAbsolutePath(inputPath);
    let stat;
    try {
      stat = await fsp.stat(filePath);
    } catch (error) {
      throw mapFsError(error);
    }

    if (stat.isDirectory()) {
      return {
        path: filePath,
        name: isDriveRoot(filePath) ? win.parse(filePath).root : basename(filePath),
        type: 'folder',
        kind: 'folder',
        mime: null,
        size: null,
        modifiedAt: iso(stat.mtimeMs),
        createdAt: iso(stat.birthtimeMs || stat.ctimeMs),
      };
    }
    if (!stat.isFile()) {
      throw codedError('That path is not a regular file or folder.', 400, 'not_a_file');
    }

    const classified = classifyFile(basename(filePath));
    return {
      path: filePath,
      name: basename(filePath),
      type: 'file',
      kind: classified.kind,
      mime: classified.mime,
      size: stat.size,
      modifiedAt: iso(stat.mtimeMs),
      createdAt: iso(stat.birthtimeMs || stat.ctimeMs),
    };
  }

  async function readText(inputPath) {
    const filePath = normalizeAbsolutePath(inputPath);
    let stat;
    try {
      stat = await fsp.stat(filePath);
    } catch (error) {
      throw mapFsError(error);
    }
    if (stat.isDirectory()) {
      throw codedError("That path isn't a file.", 400, 'not_a_file');
    }
    if (!stat.isFile()) {
      throw codedError('That path is not a regular file or folder.', 400, 'not_a_file');
    }
    const classified = classifyFile(basename(filePath));
    if (classified.kind !== 'text') {
      throw codedError("That file isn't a text file.", 415, 'not_text');
    }

    let handle;
    try {
      handle = await fsp.open(filePath, 'r');
      const length = Math.min(stat.size, MAX_TEXT_BYTES);
      let buffer = Buffer.alloc(length);
      let bytesRead = 0;
      if (length > 0) {
        const result = await handle.read(buffer, 0, length, 0);
        bytesRead = result.bytesRead;
        buffer = buffer.subarray(0, bytesRead);
      } else {
        buffer = Buffer.alloc(0);
      }

      let text = new TextDecoder('utf-8').decode(buffer);
      if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);

      return {
        path: filePath,
        name: basename(filePath),
        text,
        byteLength: stat.size,
        returnedBytes: bytesRead,
        truncated: stat.size > bytesRead,
        encoding: 'utf-8',
      };
    } catch (error) {
      throw mapFsError(error, 'Could not read that file.');
    } finally {
      if (handle) {
        try {
          await handle.close();
        } catch {
          // Ignore close errors.
        }
      }
    }
  }

  function renameEntry(inputPath, inputName) {
    return withMutationLock(async () => {
      const source = normalizeAbsolutePath(inputPath);
      const name = validateEntryName(inputName);

      let stat;
      try {
        stat = await fsp.lstat(source);
      } catch (error) {
        throw mapFsError(error);
      }
      if (isDriveRoot(source)) {
        throw codedError("A drive root can't be renamed.", 400, 'invalid_path');
      }
      if (!stat.isDirectory() && !stat.isFile()) {
        throw codedError("That item can't be renamed.", 400, 'invalid_path');
      }

      const destination = normalizeAbsolutePath(childPath(dirname(source), name));
      if (destination === source) {
        return { from: source, to: destination, name };
      }

      let existing = null;
      try {
        existing = await lstatOrNull(destination);
      } catch (error) {
        throw mapFsError(error);
      }
      if (existing && !isCaseOnlyRename(source, destination)) {
        throw codedError('Something with that name already exists in this folder.', 409, 'destination_exists');
      }

      try {
        await fsp.rename(source, destination);
      } catch (error) {
        throw mapFsError(error);
      }

      return { from: source, to: destination, name };
    });
  }

  function moveEntry(payload = {}) {
    return withMutationLock(async () => {
      const conflict = payload.conflict === undefined ? 'error' : payload.conflict;
      if (conflict !== 'error' && conflict !== 'rename') {
        throw codedError("conflict must be 'error' or 'rename'.", 400, 'invalid_request');
      }

      const source = normalizeAbsolutePath(payload.source);
      const destInput = normalizeAbsolutePath(payload.destinationDir);

      if (isDriveRoot(source)) {
        throw codedError("A drive root can't be moved.", 400, 'invalid_path');
      }

      let destRealRaw;
      try {
        destRealRaw = await fsp.realpath(destInput);
      } catch (error) {
        throw mapFsError(error);
      }
      const destDir = normalizeAbsolutePath(stripLongPrefix(destRealRaw));

      let destStat;
      try {
        destStat = await fsp.stat(destDir);
      } catch (error) {
        throw mapFsError(error);
      }
      if (!destStat.isDirectory()) {
        throw codedError("The destination isn't a folder.", 400, 'not_a_directory');
      }

      let sourceStat;
      try {
        sourceStat = await fsp.lstat(source);
      } catch (error) {
        throw mapFsError(error);
      }
      const isDirectory = sourceStat.isDirectory();
      if (!isDirectory && !sourceStat.isFile()) {
        throw codedError("That item can't be moved.", 400, 'invalid_path');
      }
      const type = isDirectory ? 'folder' : 'file';

      const sourceParent = dirname(source);
      if (destDir.toLowerCase() === sourceParent.toLowerCase()) {
        throw codedError('The item is already in that folder. Use Rename to give it a new name.', 400, 'same_location');
      }

      if (isDirectory) {
        let sourceRealRaw;
        try {
          sourceRealRaw = await fsp.realpath(source);
        } catch (error) {
          throw mapFsError(error);
        }
        const sourceReal = normalizeAbsolutePath(stripLongPrefix(sourceRealRaw));
        if (isSameOrInside(destDir, sourceReal)) {
          throw codedError("A folder can't be moved into itself or one of its subfolders.", 409, 'move_into_self');
        }
      }

      const originalName = basename(source);
      let target = normalizeAbsolutePath(childPath(destDir, originalName));

      let existing;
      try {
        existing = await lstatOrNull(target);
      } catch (error) {
        throw mapFsError(error);
      }

      if (existing) {
        if (conflict === 'error') {
          throw codedError(
            'Something with that name already exists in the destination folder.',
            409,
            'destination_exists',
          );
        }
        let found = null;
        for (let attempt = 2; attempt < NAME_CONFLICT_ATTEMPTS + 2; attempt += 1) {
          const candidateName = autoRenameCandidate(originalName, isDirectory, attempt);
          const candidate = normalizeAbsolutePath(childPath(destDir, candidateName));
          const candidateStat = await lstatOrNull(candidate).catch((error) => {
            throw mapFsError(error);
          });
          if (!candidateStat) {
            found = candidate;
            break;
          }
        }
        if (!found) {
          throw codedError(
            'Could not find an unused name in the destination folder.',
            409,
            'destination_exists',
          );
        }
        target = found;
      }

      try {
        await fsp.rename(source, target);
      } catch (error) {
        if (error && error.code === 'EXDEV') {
          throw codedError(
            "Moving between drives isn't supported yet. Move the item to a folder on the same drive.",
            409,
            'cross_device',
          );
        }
        if (error && (error.code === 'EEXIST' || error.code === 'EPERM')) {
          const nowExisting = await lstatOrNull(target).catch(() => null);
          if (nowExisting) {
            throw codedError(
              'Something with that name already exists in the destination folder.',
              409,
              'destination_exists',
            );
          }
        }
        throw mapFsError(error);
      }

      return {
        from: source,
        to: target,
        type,
        name: basename(target),
      };
    });
  }

  async function openStream(inputPath, rangeHeader, { head = false, download = false } = {}) {
    const filePath = normalizeAbsolutePath(inputPath);
    const name = basename(filePath);

    let handle;
    try {
      handle = await fsp.open(filePath, 'r');
    } catch (error) {
      throw mapFsError(error, 'Could not open that file.');
    }

    try {
      let stat;
      try {
        stat = await handle.stat();
      } catch (error) {
        throw mapFsError(error, 'Could not open that file.');
      }

      if (!stat.isFile()) {
        throw codedError("That path isn't a file.", 400, 'not_a_file');
      }

      const size = stat.size;
      const parsed = parseRange(rangeHeader, size);
      const mime = contentTypeForFile(name);
      const lastModified = stat.mtime ? stat.mtime.toUTCString() : null;

      if (parsed.status === 416) {
        await handle.close().catch(() => {});
        handle = null;
        return {
          meta: {
            status: 416,
            headers: buildStreamHeaders({ status: 416, size, name, download }),
          },
          stream: null,
        };
      }

      const status = parsed.status;
      const headers = buildStreamHeaders({
        status,
        size,
        start: parsed.start,
        end: parsed.end,
        mime,
        name,
        download: download === true,
        lastModified,
      });

      if (head || size === 0) {
        await handle.close().catch(() => {});
        handle = null;
        return { meta: { status, headers }, stream: null };
      }

      const stream = handle.createReadStream({
        start: parsed.start,
        end: parsed.end,
        autoClose: true,
      });
      handle = null; // The stream now owns the file handle.
      return { meta: { status, headers }, stream };
    } catch (error) {
      if (handle) {
        await handle.close().catch(() => {});
      }
      throw mapFsError(error, 'Could not open that file.');
    }
  }

  return {
    listRoots,
    listDirectory,
    statFile,
    readText,
    renameEntry,
    moveEntry,
    openStream,
    log,
  };
}

module.exports = {
  createFileManager,
  MAX_PATH_CHARS,
  MAX_NAME_CHARS,
  MAX_DIRECTORY_ENTRIES,
  MAX_TEXT_BYTES,
  NAME_CONFLICT_ATTEMPTS,
  LIST_STAT_CONCURRENCY,
};
