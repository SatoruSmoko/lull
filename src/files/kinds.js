'use strict';

const KIND_BY_EXTENSION = {
  // Video
  '.mp4': { kind: 'video', mime: 'video/mp4' },
  '.m4v': { kind: 'video', mime: 'video/x-m4v' },
  '.webm': { kind: 'video', mime: 'video/webm' },
  '.mov': { kind: 'video', mime: 'video/quicktime' },
  '.mkv': { kind: 'video', mime: 'video/x-matroska' },
  '.ogv': { kind: 'video', mime: 'video/ogg' },
  '.3gp': { kind: 'video', mime: 'video/3gpp' },

  // Audio
  '.mp3': { kind: 'audio', mime: 'audio/mpeg' },
  '.m4a': { kind: 'audio', mime: 'audio/mp4' },
  '.aac': { kind: 'audio', mime: 'audio/aac' },
  '.wav': { kind: 'audio', mime: 'audio/wav' },
  '.ogg': { kind: 'audio', mime: 'audio/ogg' },
  '.oga': { kind: 'audio', mime: 'audio/ogg' },
  '.opus': { kind: 'audio', mime: 'audio/ogg' },
  '.flac': { kind: 'audio', mime: 'audio/flac' },

  // Images
  '.jpg': { kind: 'image', mime: 'image/jpeg' },
  '.jpeg': { kind: 'image', mime: 'image/jpeg' },
  '.png': { kind: 'image', mime: 'image/png' },
  '.gif': { kind: 'image', mime: 'image/gif' },
  '.webp': { kind: 'image', mime: 'image/webp' },
  '.bmp': { kind: 'image', mime: 'image/bmp' },
  '.avif': { kind: 'image', mime: 'image/avif' },

  // PDF
  '.pdf': { kind: 'pdf', mime: 'application/pdf' },
};

const TEXT_EXTENSIONS = [
  '.txt', '.md', '.markdown', '.json', '.csv', '.tsv', '.log', '.ini', '.cfg', '.conf',
  '.yml', '.yaml', '.xml', '.html', '.htm', '.css', '.js', '.mjs', '.cjs', '.jsx', '.ts',
  '.tsx', '.py', '.ps1', '.psm1', '.sh', '.bat', '.cmd', '.c', '.h', '.cpp', '.hpp',
  '.cs', '.java', '.go', '.rs', '.sql', '.env', '.gitignore', '.svg',
];

for (const extension of TEXT_EXTENSIONS) {
  KIND_BY_EXTENSION[extension] = { kind: 'text', mime: 'text/plain; charset=utf-8' };
}

function extensionOf(name) {
  const base = String(name || '');
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return '';
  return base.slice(dot).toLowerCase();
}

function classifyFile(name) {
  const entry = KIND_BY_EXTENSION[extensionOf(name)];
  if (entry) return { kind: entry.kind, mime: entry.mime };
  return { kind: 'other', mime: 'application/octet-stream' };
}

/**
 * MIME type used when actually serving bytes. Text-like files (including HTML,
 * SVG and JS) are always served as plain text so they can never be executed
 * in the remote page's origin.
 */
function contentTypeForFile(name) {
  const { kind, mime } = classifyFile(name);
  if (kind === 'text') return 'text/plain; charset=utf-8';
  return mime;
}

function isTextKind(kind) {
  return kind === 'text';
}

module.exports = {
  TEXT_EXTENSIONS,
  KIND_BY_EXTENSION,
  classifyFile,
  contentTypeForFile,
  isTextKind,
};
