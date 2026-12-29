'use strict';

const crypto = require('node:crypto');

const TICKET_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
const MAX_TICKETS = 500;
const TICKET_BYTES = 32;
const TICKET_PATTERN = /^[a-f0-9]{64}$/;

/**
 * In-memory bearer-ticket store for media/content URLs. HTML media elements
 * cannot send X-Lull-Token, so they authenticate with an unguessable ticket
 * scoped to one path.
 */
function createTicketStore({
  ttlMs = TICKET_TTL_MS,
  max = MAX_TICKETS,
  now = Date.now,
  randomBytes = crypto.randomBytes,
} = {}) {
  const tickets = new Map();

  function prune(currentTime) {
    for (const [ticket, record] of tickets) {
      if (record.expiresAtMs <= currentTime) tickets.delete(ticket);
    }
  }

  function issue({ path, download = false } = {}) {
    const currentTime = now();
    prune(currentTime);
    while (tickets.size >= max) {
      const oldest = tickets.keys().next().value;
      if (oldest === undefined) break;
      tickets.delete(oldest);
    }

    let ticket = '';
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const candidate = randomBytes(TICKET_BYTES).toString('hex');
      if (TICKET_PATTERN.test(candidate) && !tickets.has(candidate)) {
        ticket = candidate;
        break;
      }
    }
    if (!ticket) {
      // Extremely unlikely; fall back to a fresh random value without retry.
      ticket = randomBytes(TICKET_BYTES).toString('hex');
    }

    const expiresAtMs = currentTime + ttlMs;
    tickets.set(ticket, {
      path,
      download: download === true,
      expiresAtMs,
    });

    return { ticket, expiresAt: new Date(expiresAtMs).toISOString() };
  }

  function get(ticket) {
    if (typeof ticket !== 'string' || !TICKET_PATTERN.test(ticket)) return null;
    const record = tickets.get(ticket);
    if (!record) return null;
    if (record.expiresAtMs <= now()) {
      tickets.delete(ticket);
      return null;
    }
    return { path: record.path, download: record.download };
  }

  function clear() {
    tickets.clear();
  }

  function size() {
    return tickets.size;
  }

  return { issue, get, clear, size };
}

module.exports = {
  TICKET_TTL_MS,
  MAX_TICKETS,
  TICKET_BYTES,
  createTicketStore,
};
