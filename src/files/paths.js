'use strict';

const path = require('node:path');

const win = path.win32;

const MAX_PATH_CHARS = 4096;
const MAX_NAME_CHARS = 255;

const RESERVED_DEVICE = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/;
const ILLEGAL_NAME_CHARS = /[<>:"|?*\\/]/;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

function codedError(message, statusCode, code) {
  const error = new Error(message);
  error.statusCode = statusCode;
  error.code = code;
  return error;
}

function invalidPath(message) {
  return codedError(message || 'That path is not a valid local drive path.', 400, 'invalid_path');
}

function stripLongPrefix(value) {
  if (typeof value !== 'string') return value;
  if (value.startsWith('\\\\?\\UNC\\')) return '\\\\' + value.slice(8);
  if (value.startsWith('\\\\?\\')) return value.slice(4);
  return value;
}

/**
 * Validate and normalize a Windows absolute local-drive path.
 * Rejects relative paths, bare drives, UNC paths and device paths.
 */
function normalizeAbsolutePath(input) {
  if (typeof input !== 'string') throw invalidPath();
  if (input.length === 0 || input.length > MAX_PATH_CHARS) throw invalidPath();
  if (CONTROL_CHARS.test(input)) throw invalidPath();
  // Reject UNC (\\server\share or //server/share) and device paths (\\?\ / \\.\).
  if (input.startsWith('\\\\') || input.startsWith('//')) throw invalidPath();
  if (!/^[A-Za-z]:[\\/]/.test(input)) throw invalidPath();

  let normalized = win.normalize(input.replace(/\//g, '\\'));
  normalized = normalized[0].toUpperCase() + normalized.slice(1);

  // Remove a trailing backslash unless this is a drive root ("C:\").
  if (normalized.length > 3 && normalized.endsWith('\\')) {
    normalized = normalized.replace(/\\+$/, '');
  }
  if (normalized.length > MAX_PATH_CHARS) throw invalidPath();
  return normalized;
}

function isDriveRoot(inputPath) {
  try {
    const normalized = normalizeAbsolutePath(inputPath);
    return win.parse(normalized).root.toLowerCase() === normalized.toLowerCase();
  } catch {
    return false;
  }
}

function childPath(dir, name) {
  return win.join(dir, name);
}

function dirname(inputPath) {
  return win.dirname(inputPath);
}

function basename(inputPath) {
  return win.basename(inputPath);
}

function isSameOrInside(candidate, dir) {
  const c = String(candidate || '').toLowerCase();
  const d = String(dir || '').toLowerCase();
  if (!c || !d) return false;
  if (c === d) return true;
  const prefix = d.endsWith('\\') ? d : d + '\\';
  return c.startsWith(prefix);
}

function validateEntryName(inputName) {
  if (typeof inputName !== 'string') {
    throw codedError('Enter a name.', 400, 'invalid_name');
  }
  const name = inputName;
  if (name.length === 0 || name.length > MAX_NAME_CHARS) {
    throw codedError('Names must be between 1 and 255 characters.', 400, 'invalid_name');
  }
  if (name === '.' || name === '..') {
    throw codedError('That name is not allowed.', 400, 'invalid_name');
  }
  if (CONTROL_CHARS.test(name) || ILLEGAL_NAME_CHARS.test(name)) {
    throw codedError('A name cannot contain \\ / : * ? " < > | or control characters.', 400, 'invalid_name');
  }
  if (name.endsWith('.') || name.endsWith(' ')) {
    throw codedError('A name cannot end with a dot or a space.', 400, 'invalid_name');
  }
  const deviceBase = name.split('.')[0].toUpperCase();
  if (RESERVED_DEVICE.test(deviceBase)) {
    throw codedError('That name is reserved by Windows.', 400, 'invalid_name');
  }
  return name;
}

function autoRenameCandidate(originalName, isDirectory, attempt) {
  const suffix = ` (${attempt})`;
  let stem = originalName;
  let ext = '';

  if (!isDirectory) {
    const dot = originalName.lastIndexOf('.');
    if (dot > 0) {
      stem = originalName.slice(0, dot);
      ext = originalName.slice(dot);
    }
  }

  const maxStemChars = MAX_NAME_CHARS - suffix.length - ext.length;
  if (maxStemChars < 1) {
    return `${suffix.trim()}${ext}`.slice(0, MAX_NAME_CHARS);
  }
  if (stem.length > maxStemChars) {
    // Avoid cutting a surrogate pair in half.
    let cut = maxStemChars;
    const code = stem.charCodeAt(cut - 1);
    if (code >= 0xd800 && code <= 0xdbff && cut > 1) cut -= 1;
    stem = stem.slice(0, cut);
  }
  return `${stem}${suffix}${ext}`;
}

function isCaseOnlyRename(oldPath, newPath) {
  return oldPath !== newPath && oldPath.toLowerCase() === newPath.toLowerCase();
}

module.exports = {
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
};
