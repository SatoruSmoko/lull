'use strict';

const TOKEN_KEY = 'lull.remote.token';
const POLL_MS = 1000;
const RING_RADIUS = 102;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

const els = {
  root: document.documentElement,
  pairView: document.getElementById('pair-view'),
  appView: document.getElementById('app-view'),
  quitView: document.getElementById('quit-view'),
  pairForm: document.getElementById('pair-form'),
  pairCode: document.getElementById('pair-code'),
  pairError: document.getElementById('pair-error'),
  pairSubmit: document.getElementById('pair-submit'),
  connection: document.getElementById('connection'),
  connectionLabel: document.getElementById('connection-label'),
  chipDisplay: document.getElementById('chip-display'),
  chipDisplayLabel: document.getElementById('chip-display-label'),
  ringProgress: document.getElementById('ring-progress'),
  dialIcon: document.getElementById('dial-icon'),
  dialTime: document.getElementById('dial-time'),
  dialState: document.getElementById('dial-state'),
  dialSub: document.getElementById('dial-sub'),
  caption: document.getElementById('caption'),
  panelSetup: document.getElementById('panel-setup'),
  panelActive: document.getElementById('panel-active'),
  lullActions: document.getElementById('lull-actions'),
  idleOffRow: document.getElementById('idle-off-row'),
  setupLabel: document.getElementById('setup-label'),
  activeLabel: document.getElementById('active-label'),
  btnWake: document.getElementById('btn-wake'),
  btnOffAgain: document.getElementById('btn-off-again'),
  btnOffIdle: document.getElementById('btn-off-idle'),
  btnOffNow: document.getElementById('btn-off-now'),
  btnExtend: document.getElementById('btn-extend'),
  btnPause: document.getElementById('btn-pause'),
  btnCancel: document.getElementById('btn-cancel'),
  btnWakeUtility: document.getElementById('btn-wake-utility'),
  btnShow: document.getElementById('btn-show'),
  btnQuit: document.getElementById('btn-quit'),
  btnRetry: document.getElementById('btn-retry'),
  presets: document.getElementById('presets'),
  customForm: document.getElementById('custom-form'),
  customHours: document.getElementById('custom-hours'),
  customMinutes: document.getElementById('custom-minutes'),
  btnStart: document.getElementById('btn-start'),
  toast: document.getElementById('toast'),
};

let token = null;
let activeView = 'pair';
let current = null;
let pollTimer = null;
let refreshing = false;
let pairing = false;
let toastTimer = null;
let lastErrorSeen = null;

// ---------------------------------------------------------------------------
// Storage
// ---------------------------------------------------------------------------

function readStoredToken() {
  try {
    return window.localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

function writeStoredToken(value) {
  try {
    if (value) window.localStorage.setItem(TOKEN_KEY, value);
    else window.localStorage.removeItem(TOKEN_KEY);
  } catch {
    // Storage may be unavailable in private modes; keep the in-memory token.
  }
}

function consumeUrlAuth() {
  try {
    const url = new URL(window.location.href);
    const tokenValue = url.searchParams.get('t');
    const codeValue = url.searchParams.get('c');
    if (!tokenValue && !codeValue) return {};
    url.searchParams.delete('t');
    url.searchParams.delete('c');
    const cleaned = url.pathname + (url.search ? url.search : '') + url.hash;
    window.history.replaceState(null, '', cleaned);
    return { token: tokenValue || null, code: codeValue || null };
  } catch {
    return {};
  }
}

// ---------------------------------------------------------------------------
// UI helpers
// ---------------------------------------------------------------------------

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function setText(element, text) {
  if (element.textContent !== text) element.textContent = text;
}

function formatClock(ms) {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const pad = (value) => String(value).padStart(2, '0');
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${pad(minutes)}:${pad(seconds)}`;
}

function formatOffTime(endAt) {
  if (!endAt) return '';
  const target = new Date(endAt);
  const now = new Date();
  const time = target.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const startOfDay = (date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const dayDelta = Math.round((startOfDay(target) - startOfDay(now)) / 86400000);

  if (dayDelta === 0) return `Displays turn off at ${time}.`;
  if (dayDelta === 1) return `Displays turn off at ${time} tomorrow.`;
  return `Displays turn off at ${time} on ${target.toLocaleDateString([], { weekday: 'long' })}.`;
}

function captionFor(state) {
  switch (state.mode) {
    case 'running':
      return formatOffTime(state.endAt);
    case 'paused':
      return 'Paused. Your PC stays awake while the displays follow their normal timeout.';
    case 'off':
      return 'Lull mode: displays are off, your PC stays awake, and Firefox is closed if it starts.';
    default:
      return 'Pick a duration and Lull will turn your displays off when the timer ends.';
  }
}

function showToast(message, kind = 'info', duration = 3200) {
  if (toastTimer) clearTimeout(toastTimer);
  els.toast.textContent = message;
  els.toast.classList.toggle('is-error', kind === 'error');
  els.toast.hidden = false;
  toastTimer = setTimeout(() => {
    els.toast.hidden = true;
  }, duration);
}

function setConnection(status) {
  const online = status === 'online';
  els.connection.classList.toggle('is-online', online);
  setText(els.connectionLabel, online ? 'Live' : status === 'connecting' ? 'Connecting…' : 'Reconnecting…');
}

function showPair(message) {
  activeView = 'pair';
  token = null;
  writeStoredToken(null);
  stopPolling();
  els.appView.hidden = true;
  els.quitView.hidden = true;
  els.pairView.hidden = false;
  setPairBusy(false);
  if (message) {
    els.pairError.textContent = message;
    els.pairError.hidden = false;
  } else {
    els.pairError.hidden = true;
  }
  setTimeout(() => {
    if (activeView === 'pair') els.pairCode.focus();
  }, 60);
}

function showQuit() {
  activeView = 'quit';
  stopPolling();
  els.appView.hidden = true;
  els.pairView.hidden = true;
  els.quitView.hidden = false;
}

function stopPolling() {
  if (pollTimer) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
}

function setPairBusy(busy) {
  els.pairSubmit.disabled = busy;
  els.pairSubmit.textContent = busy ? 'Connecting…' : 'Connect';
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function render(state) {
  current = state;
  const mode = state.mode;
  const running = mode === 'running';
  const paused = mode === 'paused';
  const off = mode === 'off';

  els.root.dataset.mode = mode;

  if (state.error) {
    if (state.error !== lastErrorSeen) {
      lastErrorSeen = state.error;
      showToast(state.error, 'error', 7000);
    }
  } else {
    lastErrorSeen = null;
  }

  els.chipDisplay.classList.toggle('is-off', off);
  setText(els.chipDisplayLabel, off ? 'Displays off' : 'Displays on');

  els.ringProgress.style.strokeDasharray = String(RING_CIRCUMFERENCE);
  let fraction = 0;
  if ((running || paused) && state.totalMs > 0) {
    fraction = clamp(state.remainingMs / state.totalMs, 0, 1);
  }
  els.ringProgress.style.strokeDashoffset = String(RING_CIRCUMFERENCE * (1 - fraction));

  const showIcon = mode === 'idle' || off;
  els.dialIcon.hidden = !showIcon;
  els.dialTime.hidden = showIcon;
  els.dialState.hidden = !showIcon;
  els.dialSub.hidden = false;

  if (running || paused) {
    setText(els.dialTime, formatClock(state.remainingMs));
    setText(els.dialSub, running ? 'until displays sleep' : 'paused');
  } else if (off) {
    setText(els.dialState, 'Lull mode');
    setText(els.dialSub, 'Displays off · PC awake');
  } else {
    setText(els.dialState, 'No timer set');
    setText(els.dialSub, 'Displays are on');
  }

  setText(els.caption, captionFor(state));

  els.panelSetup.hidden = running || paused;
  els.panelActive.hidden = !(running || paused);
  els.lullActions.hidden = !off;
  els.idleOffRow.hidden = off;
  setText(els.setupLabel, off ? 'Or start a new timer' : 'Set a timer');
  setText(els.activeLabel, paused ? 'Timer paused' : 'Timer running');
  setText(els.btnPause, paused ? 'Resume' : 'Pause');

  document.title = running ? `Lull — ${formatClock(state.remainingMs)}` : 'Lull';
}

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------

function apiHeaders(extra) {
  return Object.assign({ 'X-Lull-Token': token || '' }, extra || {});
}

async function refreshState() {
  if (!token || refreshing) return;
  refreshing = true;
  try {
    const response = await fetch('/api/state', {
      method: 'GET',
      headers: apiHeaders(),
      cache: 'no-store',
    });
    if (response.status === 401) {
      handleUnauthorized();
      return;
    }
    const data = await response.json().catch(() => null);
    if (!response.ok || !data || !data.ok || !data.state) {
      throw new Error('Bad state response');
    }
    setConnection('online');
    render(data.state);
  } catch {
    if (activeView === 'app') setConnection('offline');
  } finally {
    refreshing = false;
  }
}

function schedulePoll(delay = POLL_MS) {
  stopPolling();
  if (document.hidden || !token || activeView !== 'app') return;
  pollTimer = setTimeout(async () => {
    pollTimer = null;
    await refreshState();
    schedulePoll();
  }, delay);
}

function handleUnauthorized() {
  showPair('That access is no longer valid. Enter the code shown in Lull on your PC.');
}

async function sendCommand(path, body) {
  if (!token) return null;
  try {
    const response = await fetch(path, {
      method: 'POST',
      headers: apiHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(body || {}),
      cache: 'no-store',
    });
    if (response.status === 401) {
      handleUnauthorized();
      return null;
    }
    const data = await response.json().catch(() => null);
    setConnection('online');
    if (!response.ok || !data || data.ok !== true) {
      showToast((data && data.error) || 'The command failed. Try again.', 'error');
      return null;
    }
    if (data.state) render(data.state);
    return data;
  } catch {
    setConnection('offline');
    showToast("Couldn't reach your PC. Check the Wi-Fi and try again.", 'error');
    return null;
  }
}

async function startApp() {
  if (!token) {
    showPair();
    return;
  }
  activeView = 'app';
  els.pairView.hidden = true;
  els.quitView.hidden = true;
  els.appView.hidden = false;
  setConnection('connecting');
  await refreshState();
  if (activeView === 'app' && token) schedulePoll(200);
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

async function startTimer(seconds) {
  await sendCommand('/api/start', { seconds });
}

els.presets.addEventListener('click', (event) => {
  const button = event.target.closest('.preset');
  if (!button) return;
  const seconds = Number(button.dataset.seconds);
  if (Number.isFinite(seconds) && seconds > 0) startTimer(seconds);
});

function readCustomSeconds() {
  const rawHours = els.customHours.value.replace(/\D+/g, '');
  const rawMinutes = els.customMinutes.value.replace(/\D+/g, '');
  const hours = clamp(rawHours === '' ? 0 : parseInt(rawHours, 10), 0, 23);
  const minutes = clamp(rawMinutes === '' ? 0 : parseInt(rawMinutes, 10), 0, 59);
  return hours * 3600 + minutes * 60;
}

function updateCustomState() {
  els.btnStart.disabled = readCustomSeconds() <= 0;
}

function sanitizeField(input) {
  const digits = input.value.replace(/\D+/g, '').slice(0, 2);
  if (input.value !== digits) input.value = digits;
}

function commitField(input, max) {
  sanitizeField(input);
  const value = input.value === '' ? 0 : parseInt(input.value, 10);
  const clamped = clamp(Number.isFinite(value) ? value : 0, 0, max);
  input.value = clamped > 0 ? String(clamped) : '';
  updateCustomState();
}

[els.customHours, els.customMinutes].forEach((input, index) => {
  const max = index === 0 ? 23 : 59;
  input.addEventListener('input', () => {
    sanitizeField(input);
    updateCustomState();
  });
  input.addEventListener('blur', () => commitField(input, max));
});

els.customForm.addEventListener('submit', (event) => {
  event.preventDefault();
  commitField(els.customHours, 23);
  commitField(els.customMinutes, 59);
  const seconds = readCustomSeconds();
  if (seconds > 0) startTimer(seconds);
});

els.btnPause.addEventListener('click', () => {
  const path = current && current.mode === 'paused' ? '/api/resume' : '/api/pause';
  sendCommand(path);
});

els.btnCancel.addEventListener('click', () => {
  sendCommand('/api/cancel');
});

els.btnExtend.addEventListener('click', () => {
  sendCommand('/api/extend', { seconds: 300 });
});

function displaysOff() {
  sendCommand('/api/displays-off');
}

els.btnOffAgain.addEventListener('click', displaysOff);
els.btnOffIdle.addEventListener('click', displaysOff);
els.btnOffNow.addEventListener('click', displaysOff);

async function wakeDisplays() {
  const data = await sendCommand('/api/wake');
  if (data && data.state && !data.state.error) {
    showToast('Displays woken.', 'info', 2600);
  }
}

els.btnWake.addEventListener('click', wakeDisplays);
els.btnWakeUtility.addEventListener('click', wakeDisplays);

els.btnShow.addEventListener('click', async () => {
  const data = await sendCommand('/api/show');
  if (data) showToast('Lull is up on your PC.', 'info', 2600);
});

els.btnQuit.addEventListener('click', async () => {
  const ok = window.confirm('Quit Lull on your PC? Windows will be allowed to sleep again.');
  if (!ok) return;
  const data = await sendCommand('/api/quit');
  if (data) showQuit();
});

els.btnRetry.addEventListener('click', () => {
  startApp();
});

// ---------------------------------------------------------------------------
// Pairing
// ---------------------------------------------------------------------------

function formatPairInput(raw) {
  const clean = raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
  return clean.length > 4 ? `${clean.slice(0, 4)}-${clean.slice(4)}` : clean;
}

els.pairCode.addEventListener('input', () => {
  const formatted = formatPairInput(els.pairCode.value);
  if (els.pairCode.value !== formatted) els.pairCode.value = formatted;
  els.pairError.hidden = true;
});

function showPairError(message) {
  els.pairError.textContent = message;
  els.pairError.hidden = false;
}

async function connectWithCode(rawValue) {
  if (pairing) return;
  const code = String(rawValue || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  if (code.length !== 8) {
    showPairError('Enter the 8-character code from your PC.');
    return;
  }

  pairing = true;
  setPairBusy(true);
  els.pairError.hidden = true;

  try {
    const response = await fetch('/api/pair', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }),
      cache: 'no-store',
    });
    const data = await response.json().catch(() => null);

    if (response.ok && data && data.ok && data.token) {
      token = data.token;
      writeStoredToken(token);
      els.pairCode.value = '';
      await startApp();
    } else if (response.status === 429) {
      showPairError('Too many attempts. Wait a few minutes and try again.');
    } else if (response.status === 503) {
      showPairError(
        (data && data.error) || "Lull on your PC hasn't connected yet. Make sure Lull is running and try again.",
      );
    } else {
      showPairError((data && data.error) || 'Incorrect code.');
    }
  } catch {
    showPairError("Couldn't reach the Lull relay. Check your connection and try again.");
  } finally {
    pairing = false;
    setPairBusy(false);
  }
}

els.pairForm.addEventListener('submit', (event) => {
  event.preventDefault();
  connectWithCode(els.pairCode.value);
});

// ---------------------------------------------------------------------------
// Startup
// ---------------------------------------------------------------------------

const urlAuth = consumeUrlAuth();
let autoPairCode = null;
if (urlAuth.token) {
  token = urlAuth.token;
  writeStoredToken(token);
} else if (urlAuth.code) {
  autoPairCode = urlAuth.code;
} else {
  token = readStoredToken();
}

updateCustomState();

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    stopPolling();
  } else if (activeView === 'app' && token) {
    refreshState().then(() => schedulePoll(200));
  }
});

if (autoPairCode) {
  showPair();
  els.pairCode.value = formatPairInput(autoPairCode);
  connectWithCode(autoPairCode);
} else if (token) {
  startApp();
} else {
  showPair();
}
