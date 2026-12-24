'use strict';

const api = window.lull;

const els = {
  root: document.documentElement,
  chipDisplay: document.getElementById('chip-display'),
  chipDisplayLabel: document.getElementById('chip-display-label'),
  ringProgress: document.getElementById('ring-progress'),
  dialIcon: document.getElementById('dial-icon'),
  dialTime: document.getElementById('dial-time'),
  dialState: document.getElementById('dial-state'),
  dialSub: document.getElementById('dial-sub'),
  caption: document.getElementById('caption'),
  toast: document.getElementById('toast'),
  panelSetup: document.getElementById('panel-setup'),
  panelActive: document.getElementById('panel-active'),
  setupLabel: document.getElementById('setup-label'),
  activeLabel: document.getElementById('active-label'),
  btnOffAgain: document.getElementById('btn-off-again'),
  btnOffNow: document.getElementById('btn-off-now'),
  btnExtend: document.getElementById('btn-extend'),
  btnPause: document.getElementById('btn-pause'),
  btnCancel: document.getElementById('btn-cancel'),
  btnMinimize: document.getElementById('btn-minimize'),
  btnHide: document.getElementById('btn-hide'),
  btnQuit: document.getElementById('btn-quit'),
  customForm: document.getElementById('custom-form'),
  customHours: document.getElementById('custom-hours'),
  customMinutes: document.getElementById('custom-minutes'),
  btnStart: document.getElementById('btn-start'),
  presets: document.getElementById('presets'),
  btnPhone: document.getElementById('btn-phone'),
  remoteOverlay: document.getElementById('remote-overlay'),
  remoteClose: document.getElementById('remote-close'),
  remoteSubtitle: document.getElementById('remote-subtitle'),
  remoteNote: document.getElementById('remote-note'),
  remoteQr: document.getElementById('remote-qr'),
  remoteQrPlaceholder: document.getElementById('remote-qr-placeholder'),
  remoteCode: document.getElementById('remote-code'),
  remoteUrl: document.getElementById('remote-url'),
  remoteWarning: document.getElementById('remote-warning'),
  btnCopyLink: document.getElementById('btn-copy-link'),
};

const RING_RADIUS = 102;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
const ICON_SHOWING_MODES = new Set(['idle', 'off']);

let current = {
  mode: 'idle',
  totalMs: 0,
  remainingMs: 0,
  endAt: null,
  error: null,
};

let remoteInfo = null;
let remoteCopyUrl = null;
let remoteInfoRequest = 0;
let copyResetTimer = null;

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

  const day = target.toLocaleDateString([], { weekday: 'long' });
  return `Displays turn off at ${time} on ${day}.`;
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

function render(state) {
  current = state;
  const mode = state.mode;
  const running = mode === 'running';
  const paused = mode === 'paused';
  const off = mode === 'off';

  els.root.dataset.mode = mode;

  // Status chips
  els.chipDisplay.classList.toggle('is-off', off);
  setText(els.chipDisplayLabel, off ? 'Displays off' : 'Displays on');

  // Ring progress
  els.ringProgress.style.strokeDasharray = String(RING_CIRCUMFERENCE);
  let fraction = 0;
  if ((running || paused) && state.totalMs > 0) {
    fraction = clamp(state.remainingMs / state.totalMs, 0, 1);
  }
  els.ringProgress.style.strokeDashoffset = String(RING_CIRCUMFERENCE * (1 - fraction));

  // Dial center
  const showIcon = ICON_SHOWING_MODES.has(mode);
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

  // Panels
  els.panelSetup.hidden = running || paused;
  els.panelActive.hidden = !(running || paused);
  els.btnOffAgain.hidden = !off;
  setText(els.setupLabel, off ? 'Or start a new timer' : 'Set a timer');
  setText(els.activeLabel, paused ? 'Timer paused' : 'Timer running');
  setText(els.btnPause, paused ? 'Resume' : 'Pause');

  // Error toast
  els.toast.hidden = !state.error;
  if (state.error) setText(els.toast, state.error);

  document.title = running ? `Lull — ${formatClock(state.remainingMs)}` : 'Lull';
  els.btnExtend.disabled = false;
}

// ---------------------------------------------------------------------------
// Custom duration fields
// ---------------------------------------------------------------------------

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

[els.customHours, els.customMinutes].forEach((input) => {
  input.addEventListener('input', () => {
    sanitizeField(input);
    updateCustomState();
  });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      const max = input === els.customHours ? 23 : 59;
      const currentValue = input.value === '' ? 0 : parseInt(input.value, 10) || 0;
      const next = clamp(currentValue + (event.key === 'ArrowUp' ? 1 : -1), 0, max);
      input.value = next > 0 ? String(next) : '';
      updateCustomState();
    }
  });
});

els.customHours.addEventListener('blur', () => commitField(els.customHours, 23));
els.customMinutes.addEventListener('blur', () => commitField(els.customMinutes, 59));

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

els.presets.addEventListener('click', (event) => {
  const button = event.target.closest('.preset');
  if (!button) return;
  const seconds = Number(button.dataset.seconds);
  if (Number.isFinite(seconds) && seconds > 0) {
    api.start(seconds).then(render).catch(showUnexpectedError);
  }
});

els.customForm.addEventListener('submit', (event) => {
  event.preventDefault();
  commitField(els.customHours, 23);
  commitField(els.customMinutes, 59);
  const seconds = readCustomSeconds();
  if (seconds > 0) {
    api.start(seconds).then(render).catch(showUnexpectedError);
  }
});

els.btnPause.addEventListener('click', () => {
  const action = current.mode === 'paused' ? api.resume : api.pause;
  action().then(render).catch(showUnexpectedError);
});

els.btnCancel.addEventListener('click', () => {
  api.cancel().then(render).catch(showUnexpectedError);
});

els.btnExtend.addEventListener('click', () => {
  api.extend(300).then(render).catch(showUnexpectedError);
});

function requestDisplaysOff() {
  api.displaysOff().then(render).catch(showUnexpectedError);
}

els.btnOffAgain.addEventListener('click', requestDisplaysOff);
els.btnOffNow.addEventListener('click', requestDisplaysOff);

els.btnMinimize.addEventListener('click', () => api.minimize());
els.btnHide.addEventListener('click', () => api.hide());
els.btnQuit.addEventListener('click', () => api.quit());

// ---------------------------------------------------------------------------
// Phone access panel
// ---------------------------------------------------------------------------

function renderRemoteInfo(info) {
  remoteInfo = info;
  remoteCopyUrl = null;

  els.remoteSubtitle.textContent = 'Same Wi-Fi as this PC';
  els.remoteNote.textContent =
    'Scan the QR code with your phone camera. Keep the QR/link private: it controls Lull while Lull is running.';
  els.remoteUrl.title = '';
  els.btnCopyLink.textContent = 'Copy link';

  const cloud =
    info && info.cloud && info.cloud.configured && info.cloud.connected && info.cloud.pairUrl && info.cloud.qrDataUrl
      ? info.cloud
      : null;

  if (cloud) {
    remoteCopyUrl = cloud.pairUrl;
    els.remoteSubtitle.textContent = 'Works anywhere via cloud relay';
    els.remoteCode.textContent = info.pairCode || '—';
    els.remoteUrl.textContent = cloud.url;
    els.remoteUrl.title = cloud.url;
    els.remoteWarning.hidden = true;
    els.remoteQr.src = cloud.qrDataUrl;
    els.remoteQr.hidden = false;
    els.remoteQrPlaceholder.hidden = true;
    els.btnCopyLink.disabled = false;
    const lanHint = info.baseUrl ? ` On the same Wi-Fi you can also use ${info.baseUrl}.` : '';
    els.remoteNote.textContent = `Scan with your phone camera.${lanHint} Keep this link private: it controls Lull while Lull is running.`;
    return;
  }

  const cloudNote =
    info && info.cloud && info.cloud.configured && !info.cloud.connected
      ? `Cloud relay ${info.cloud.url || ''} is configured but not connected${
          info.cloud.error ? `: ${info.cloud.error}` : '.'
        } Showing the same-Wi-Fi link instead.`
      : null;

  if (!info || !info.running) {
    els.remoteQr.hidden = true;
    els.remoteQr.removeAttribute('src');
    els.remoteQrPlaceholder.hidden = false;
    els.remoteQrPlaceholder.textContent = 'Phone access is unavailable.';
    els.remoteWarning.textContent =
      cloudNote || (info && (info.error || info.warning)) || 'The phone access server is not running.';
    els.remoteWarning.hidden = false;
    els.btnCopyLink.disabled = true;
    return;
  }

  if (info.pairCode) els.remoteCode.textContent = info.pairCode;
  if (info.baseUrl) {
    els.remoteUrl.textContent = info.baseUrl;
    els.remoteUrl.title = info.baseUrl;
  }

  if (info.warning || cloudNote) {
    els.remoteWarning.textContent = cloudNote || info.warning;
    els.remoteWarning.hidden = false;
  } else {
    els.remoteWarning.hidden = true;
  }

  if (info.qrDataUrl) {
    els.remoteQr.src = info.qrDataUrl;
    els.remoteQr.hidden = false;
    els.remoteQrPlaceholder.hidden = true;
  } else {
    els.remoteQr.hidden = true;
    els.remoteQrPlaceholder.hidden = false;
    els.remoteQrPlaceholder.textContent = 'QR code unavailable';
  }

  remoteCopyUrl = info.directUrl || null;
  els.btnCopyLink.disabled = !remoteCopyUrl;
}

async function openRemotePanel() {
  const requestId = ++remoteInfoRequest;
  remoteInfo = null;
  remoteCopyUrl = null;

  els.remoteOverlay.hidden = false;
  els.remoteSubtitle.textContent = 'Same Wi-Fi as this PC';
  els.remoteNote.textContent =
    'Scan the QR code with your phone camera. Keep the QR/link private: it controls Lull while Lull is running.';
  els.remoteQr.hidden = true;
  els.remoteQr.removeAttribute('src');
  els.remoteQrPlaceholder.hidden = false;
  els.remoteQrPlaceholder.textContent = 'Generating…';
  els.remoteCode.textContent = '—';
  els.remoteUrl.textContent = '—';
  els.remoteUrl.title = '';
  els.remoteWarning.hidden = true;
  els.btnCopyLink.disabled = true;
  els.btnCopyLink.textContent = 'Copy link';
  els.remoteClose.focus();

  try {
    const info = await api.getRemoteInfo();
    if (requestId !== remoteInfoRequest || els.remoteOverlay.hidden) return;
    renderRemoteInfo(info);
  } catch (error) {
    if (requestId !== remoteInfoRequest || els.remoteOverlay.hidden) return;
    els.remoteQrPlaceholder.textContent = "Couldn't load phone access.";
    els.remoteWarning.textContent =
      error && error.message ? error.message : "Couldn't load phone access.";
    els.remoteWarning.hidden = false;
  }
}

function closeRemotePanel() {
  if (els.remoteOverlay.hidden) return;
  remoteInfoRequest += 1;
  els.remoteOverlay.hidden = true;
  els.btnPhone.focus();
}

els.btnPhone.addEventListener('click', openRemotePanel);
els.remoteClose.addEventListener('click', closeRemotePanel);
els.remoteOverlay.addEventListener('click', (event) => {
  if (event.target === els.remoteOverlay) closeRemotePanel();
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !els.remoteOverlay.hidden) {
    event.preventDefault();
    closeRemotePanel();
  }
});

els.btnCopyLink.addEventListener('click', async () => {
  if (!remoteCopyUrl) return;
  try {
    const copied = await api.copyText(remoteCopyUrl);
    if (!copied) return;
    els.btnCopyLink.textContent = 'Copied';
    if (copyResetTimer) clearTimeout(copyResetTimer);
    copyResetTimer = setTimeout(() => {
      els.btnCopyLink.textContent = 'Copy link';
    }, 1600);
  } catch {
    // The link is still visible and selectable if clipboard access fails.
  }
});

function showUnexpectedError(error) {
  els.toast.hidden = false;
  els.toast.textContent = `Something went wrong: ${error && error.message ? error.message : 'unknown error'}`;
}

// ---------------------------------------------------------------------------
// Startup and state sync
// ---------------------------------------------------------------------------

api.onState(render);

api
  .getState()
  .then(render)
  .catch((error) => showUnexpectedError(error));

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    api.getState().then(render).catch(showUnexpectedError);
  }
});

updateCustomState();
