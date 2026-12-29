'use strict';

/**
 * Parse a single-range Range header for a file of `size` bytes.
 *
 * Returns { status, start, end }:
 *  - 200: full representation (start 0, end size - 1; end is -1 for size 0)
 *  - 206: inclusive byte range
 *  - 416: unsatisfiable range (start/end null)
 *
 * Malformed headers, non-bytes units and multi-range headers are ignored
 * (full 200), matching what browsers need for simple media seeking.
 */
function parseRange(header, size) {
  const total = Number.isFinite(size) && size > 0 ? Math.floor(size) : 0;
  const full = () => ({ status: 200, start: 0, end: total - 1 });

  if (typeof header !== 'string' || header.trim() === '') return full();

  const match = /^bytes\s*=\s*(.+)$/i.exec(header.trim());
  if (!match) return full();

  const spec = match[1].trim();
  if (!spec || spec.includes(',')) return full(); // multi-range / empty: ignore
  const parts = /^(\d*)-(\d*)$/.exec(spec);
  if (!parts) return full();

  const [, startRaw, endRaw] = parts;
  if (startRaw === '' && endRaw === '') return full();
  if (total === 0) return { status: 416, start: null, end: null };

  if (startRaw === '') {
    const suffix = Number(endRaw);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) {
      return { status: 416, start: null, end: null };
    }
    return { status: 206, start: Math.max(0, total - suffix), end: total - 1 };
  }

  const start = Number(startRaw);
  if (!Number.isSafeInteger(start)) return full();
  if (start >= total) return { status: 416, start: null, end: null };

  let end;
  if (endRaw === '') {
    end = total - 1;
  } else {
    const parsed = Number(endRaw);
    if (!Number.isSafeInteger(parsed)) return full();
    end = Math.min(parsed, total - 1);
  }

  if (end < start) return { status: 416, start: null, end: null };
  return { status: 206, start, end };
}

function encodeRFC5987(value) {
  try {
    return encodeURIComponent(value).replace(/['()*]/g, (character) => {
      return `%${character.charCodeAt(0).toString(16).toUpperCase()}`;
    });
  } catch {
    return '';
  }
}

function contentDisposition(name, download) {
  const type = download ? 'attachment' : 'inline';
  let fallback = String(name == null ? '' : name)
    .replace(/[^\x20-\x7e]/g, '_')
    .replace(/["\\]/g, '_')
    .slice(0, 150);
  if (!fallback.trim()) fallback = 'file';
  const encoded = encodeRFC5987(String(name == null ? '' : name));
  if (!encoded) return `${type}; filename="${fallback}"`;
  return `${type}; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

/**
 * Build the StreamMeta headers for a 200, 206 or 416 response.
 */
function buildStreamHeaders({ status, size, start, end, mime, name, download = false, lastModified = null }) {
  const headers = { 'Accept-Ranges': 'bytes' };

  if (status === 416) {
    headers['Content-Length'] = '0';
    headers['Content-Range'] = `bytes */${size}`;
    return headers;
  }

  headers['Content-Type'] = mime || 'application/octet-stream';
  headers['Content-Disposition'] = contentDisposition(name, download);
  if (lastModified) headers['Last-Modified'] = lastModified;

  if (status === 206) {
    headers['Content-Length'] = String(end - start + 1);
    headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
  } else {
    headers['Content-Length'] = String(size);
  }
  return headers;
}

module.exports = {
  parseRange,
  contentDisposition,
  buildStreamHeaders,
};
