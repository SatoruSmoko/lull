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
  tabTimer: document.getElementById('tab-timer'),
  tabProcesses: document.getElementById('tab-processes'),
  timerView: document.getElementById('timer-view'),
  processView: document.getElementById('process-view'),
  processSearch: document.getElementById('process-search'),
  processRefresh: document.getElementById('process-refresh'),
  processSummary: document.getElementById('process-summary'),
  processList: document.getElementById('process-list'),
  processEmpty: document.getElementById('process-empty'),
  processEmptyTitle: document.getElementById('process-empty-title'),
  processEmptySub: document.getElementById('process-empty-sub'),
  processError: document.getElementById('process-error'),
  sortButtons: Array.from(document.querySelectorAll('.sort-btn')),
  detailOverlay: document.getElementById('detail-overlay'),
  detailTitle: document.getElementById('detail-title'),
  detailSubtitle: document.getElementById('detail-subtitle'),
  detailClose: document.getElementById('detail-close'),
  detailBody: document.getElementById('detail-body'),
  detailError: document.getElementById('detail-error'),
  detailActions: document.getElementById('detail-actions'),
  detailEnd: document.getElementById('detail-end'),
  detailCloseBtn: document.getElementById('detail-close-btn'),
  detailConfirm: document.getElementById('detail-confirm'),
  detailConfirmText: document.getElementById('detail-confirm-text'),
  detailConfirmNo: document.getElementById('detail-confirm-no'),
  detailConfirmYes: document.getElementById('detail-confirm-yes'),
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
  displayState: 'unknown',
  displayStateAt: null,
};

let remoteInfo = null;
let remoteCopyUrl = null;
let remoteInfoRequest = 0;
let copyResetTimer = null;

const PROCESS_REFRESH_MS = 4000;

let activeView = 'timer';
let processList = [];
let processMeta = null;
let processSort = 'memory';
let processQuery = '';
let processListLoading = false;
let processRequestSeq = 0;
let processPollHandle = null;
let selectedPid = null;
let selectedProcess = null;
let detailBusy = false;
let toastTimer = null;
let lastStateErrorSeen = null;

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
      if (state.displayState === 'on') {
        return 'Lull mode: the displays are on right now. Your PC stays awake.';
      }
      if (state.displayState === 'dimmed') {
        return 'Lull mode: the displays are dimmed. Your PC stays awake.';
      }
      if (state.displayState === 'off') {
        return 'Lull mode: displays are off and your PC stays awake.';
      }
      return 'Lull mode: displays off requested; your PC stays awake.';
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
  const reportedDisplay = state.displayState || 'unknown';
  const hasDisplayReport = reportedDisplay === 'on' || reportedDisplay === 'off' || reportedDisplay === 'dimmed';
  // The chip and subtitles follow the real Windows display report when we
  // have one; only fall back to the commanded mode if the helper is missing.
  const displaysOff = hasDisplayReport ? reportedDisplay === 'off' : off;
  const displaysDimmed = hasDisplayReport && reportedDisplay === 'dimmed';

  els.root.dataset.mode = mode;
  els.root.dataset.display = reportedDisplay;

  // Status chips
  els.chipDisplay.classList.toggle('is-off', displaysOff);
  els.chipDisplay.classList.toggle('is-dimmed', displaysDimmed);
  setText(els.chipDisplayLabel, displaysOff ? 'Displays off' : displaysDimmed ? 'Displays dimmed' : 'Displays on');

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
    if (displaysOff) setText(els.dialSub, 'Displays off · PC awake');
    else if (displaysDimmed) setText(els.dialSub, 'Displays dimmed · PC awake');
    else setText(els.dialSub, 'Displays on · PC awake');
  } else {
    setText(els.dialState, 'No timer set');
    if (displaysOff) setText(els.dialSub, 'Displays off');
    else if (displaysDimmed) setText(els.dialSub, 'Displays are dimmed');
    else setText(els.dialSub, 'Displays are on');
  }

  setText(els.caption, captionFor(state));

  // Panels
  els.panelSetup.hidden = running || paused;
  els.panelActive.hidden = !(running || paused);
  els.btnOffAgain.hidden = !off;
  setText(els.setupLabel, off ? 'Or start a new timer' : 'Set a timer');
  setText(els.activeLabel, paused ? 'Timer paused' : 'Timer running');
  setText(els.btnPause, paused ? 'Resume' : 'Pause');

  if (state.error) {
    if (state.error !== lastStateErrorSeen) {
      lastStateErrorSeen = state.error;
      showToast(state.error, 'error', 6500);
    }
  } else {
    lastStateErrorSeen = null;
  }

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
  if (event.key !== 'Escape') return;
  if (!els.remoteOverlay.hidden) {
    event.preventDefault();
    closeRemotePanel();
    return;
  }
  if (!els.detailOverlay.hidden) {
    event.preventDefault();
    if (!els.detailConfirm.hidden) hideDetailConfirm();
    else closeProcessDetail();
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

function showToast(message, kind = 'info', duration = 3600) {
  if (toastTimer) clearTimeout(toastTimer);
  els.toast.classList.toggle('is-error', kind === 'error');
  els.toast.classList.toggle('is-success', kind === 'success');
  els.toast.textContent = message;
  els.toast.hidden = false;
  toastTimer = setTimeout(() => {
    els.toast.hidden = true;
  }, duration);
}

function showUnexpectedError(error) {
  showToast(`Something went wrong: ${error && error.message ? error.message : 'unknown error'}`, 'error', 5000);
}

// ---------------------------------------------------------------------------
// Views: Timer / Processes
// ---------------------------------------------------------------------------

function setActiveView(view) {
  if (view !== 'timer' && view !== 'processes') return;
  activeView = view;
  const isProcesses = view === 'processes';

  els.timerView.hidden = isProcesses;
  els.processView.hidden = !isProcesses;
  els.tabTimer.classList.toggle('is-active', !isProcesses);
  els.tabProcesses.classList.toggle('is-active', isProcesses);
  els.tabTimer.setAttribute('aria-selected', String(!isProcesses));
  els.tabProcesses.setAttribute('aria-selected', String(isProcesses));

  if (isProcesses) {
    refreshProcesses({ silent: processList.length > 0 });
    scheduleProcessPolling();
  } else {
    stopProcessPolling();
  }
}

function stopProcessPolling() {
  if (processPollHandle) {
    clearInterval(processPollHandle);
    processPollHandle = null;
  }
}

function scheduleProcessPolling() {
  stopProcessPolling();
  processPollHandle = setInterval(() => {
    if (activeView !== 'processes' || document.hidden || !els.detailOverlay.hidden) return;
    refreshProcesses({ silent: true });
  }, PROCESS_REFRESH_MS);
}

els.tabTimer.addEventListener('click', () => setActiveView('timer'));
els.tabProcesses.addEventListener('click', () => setActiveView('processes'));

function formatBytes(bytes) {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value <= 0) return '0 MB';
  if (value >= 1024 ** 3) return `${(value / 1024 ** 3).toFixed(2)} GB`;
  if (value >= 1024 ** 2) {
    const mb = value / 1024 ** 2;
    return `${mb >= 100 ? mb.toFixed(0) : mb.toFixed(1)} MB`;
  }
  if (value >= 1024) return `${Math.round(value / 1024)} KB`;
  return `${value} B`;
}

function formatCpu(value) {
  const n = Math.max(0, Number(value) || 0);
  return `${n >= 10 ? n.toFixed(0) : n.toFixed(1)}%`;
}

function formatCpuTime(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const pad = (v) => String(v).padStart(2, '0');
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(secs)}` : `${minutes}:${pad(secs)}`;
}

function formatDateTime(iso) {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return String(iso);
  return date.toLocaleString([], {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
  });
}

function renderProcessList() {
  const total = processList.length;
  const query = processQuery.trim().toLowerCase();

  const filtered = processList.filter((p) => {
    if (!query) return true;
    const haystack = `${p.name || ''} ${p.pid} ${p.path || ''} ${p.protectedReason || ''}`.toLowerCase();
    return haystack.includes(query);
  });

  const sorted = filtered.slice().sort((a, b) => {
    if (processSort === 'cpu') {
      return (Number(b.cpuPercent) || 0) - (Number(a.cpuPercent) || 0) || (Number(b.memoryBytes) || 0) - (Number(a.memoryBytes) || 0);
    }
    if (processSort === 'name') {
      return String(a.name || '').localeCompare(String(b.name || ''), undefined, { sensitivity: 'base' }) || a.pid - b.pid;
    }
    return (Number(b.memoryBytes) || 0) - (Number(a.memoryBytes) || 0) || String(a.name || '').localeCompare(String(b.name || ''));
  });

  const fragment = document.createDocumentFragment();
  for (const p of sorted) {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'process-row';
    row.dataset.pid = String(p.pid);

    const main = document.createElement('span');
    main.className = 'process-main';

    const nameLine = document.createElement('span');
    nameLine.className = 'process-name-line';

    const name = document.createElement('span');
    name.className = 'process-name';
    name.textContent = p.name || 'unknown';
    nameLine.append(name);

    const pid = document.createElement('span');
    pid.className = 'process-pid';
    pid.textContent = `PID ${p.pid}`;
    nameLine.append(pid);

    if (p.isLull) {
      const tag = document.createElement('span');
      tag.className = 'process-tag tag-lull';
      tag.textContent = 'Lull';
      nameLine.append(tag);
    } else if (p.protected) {
      const tag = document.createElement('span');
      tag.className = 'process-tag tag-protected';
      tag.textContent = 'Protected';
      tag.title = p.protectedReason || 'Protected process';
      nameLine.append(tag);
    }

    main.append(nameLine);

    const sub = document.createElement('span');
    sub.className = 'process-sub';
    sub.textContent = p.path || (p.protected ? p.protectedReason || 'Protected process' : 'System process');
    main.append(sub);

    const stats = document.createElement('span');
    stats.className = 'process-stats';

    const mem = document.createElement('span');
    mem.className = 'process-mem';
    mem.textContent = formatBytes(p.memoryBytes);

    const cpu = document.createElement('span');
    const cpuValue = Number(p.cpuPercent) || 0;
    cpu.className = `process-cpu${cpuValue >= 1 ? ' is-hot' : ''}`;
    cpu.textContent = `CPU ${formatCpu(cpuValue)}`;

    stats.append(mem, cpu);
    row.append(main, stats);
    row.addEventListener('click', () => openProcessDetail(p.pid));
    fragment.append(row);
  }

  const previousScroll = els.processList.scrollTop;
  els.processList.replaceChildren(fragment);
  els.processList.scrollTop = previousScroll;

  const hasVisible = sorted.length > 0;
  els.processEmpty.hidden = hasVisible;
  if (!hasVisible) {
    els.processEmptyTitle.textContent = total > 0 ? 'No matching processes' : 'No processes found';
    els.processEmptySub.textContent = total > 0 ? 'Try a different search or PID.' : 'The process list came back empty.';
  }

  if (!processMeta) {
    els.processSummary.textContent = 'Loading processes…';
  } else if (query) {
    els.processSummary.textContent = `${filtered.length} of ${total} processes`;
  } else {
    els.processSummary.textContent = `${total} processes · ${processMeta.logicalProcessors} logical CPUs`;
  }
  els.processSummary.title = processMeta ? `Updated ${new Date(processMeta.sampledAt).toLocaleTimeString()}` : '';
}

async function refreshProcesses({ silent = false } = {}) {
  if (processListLoading) return;
  processListLoading = true;
  const seq = ++processRequestSeq;

  if (!silent || processList.length === 0) {
    els.processSummary.textContent = 'Loading processes…';
    if (processList.length === 0) els.processEmpty.hidden = true;
  }
  els.processRefresh.classList.add('is-spinning');

  try {
    const result = await api.listProcesses();
    if (seq !== processRequestSeq) return;

    if (!result || !result.ok) {
      els.processError.textContent = (result && result.error) || 'Could not list processes.';
      els.processError.hidden = false;
      els.processSummary.textContent = processList.length > 0 ? 'Refresh failed' : 'Couldn’t load processes';
      return;
    }

    processList = Array.isArray(result.data.processes) ? result.data.processes : [];
    processMeta = result.data;
    els.processError.hidden = true;
    renderProcessList();
  } catch (error) {
    if (seq !== processRequestSeq) return;
    els.processError.textContent = `Could not list processes: ${error && error.message ? error.message : 'unknown error'}`;
    els.processError.hidden = false;
  } finally {
    if (seq === processRequestSeq) {
      processListLoading = false;
      els.processRefresh.classList.remove('is-spinning');
    }
  }
}

els.processSearch.addEventListener('input', () => {
  processQuery = els.processSearch.value || '';
  renderProcessList();
});

els.processRefresh.addEventListener('click', () => {
  refreshProcesses({ silent: processList.length > 0 });
});

els.sortButtons.forEach((button) => {
  button.addEventListener('click', () => {
    const sort = button.dataset.sort;
    if (!sort) return;
    processSort = sort;
    els.sortButtons.forEach((b) => b.classList.toggle('is-active', b === button));
    renderProcessList();
  });
});

// ---------------------------------------------------------------------------
// Process details + ending a process
// ---------------------------------------------------------------------------

function showDetailError(message) {
  els.detailError.textContent = message;
  els.detailError.hidden = false;
}

function clearDetailError() {
  els.detailError.hidden = true;
  els.detailError.textContent = '';
}

function hideDetailConfirm() {
  els.detailConfirm.hidden = true;
  els.detailActions.hidden = false;
  if (selectedProcess) {
    els.detailEnd.disabled = Boolean(selectedProcess.protected) || detailBusy;
  }
}

function closeProcessDetail() {
  if (els.detailOverlay.hidden) return;
  selectedPid = null;
  selectedProcess = null;
  detailBusy = false;
  els.detailOverlay.hidden = true;
  els.detailActions.hidden = false;
  els.detailConfirm.hidden = true;
  els.detailError.hidden = true;
  els.detailEnd.classList.remove('is-busy');
  if (activeView === 'processes') {
    refreshProcesses({ silent: processList.length > 0 });
  }
  if (activeView === 'processes') els.tabProcesses.focus();
}

function makeDetailRow(label, value, options = {}) {
  const row = document.createElement('div');
  row.className = 'detail-row';

  const labelEl = document.createElement('div');
  labelEl.className = 'detail-label';
  labelEl.textContent = label;

  const valueEl = document.createElement('div');
  valueEl.className = 'detail-value';
  if (options.mono) valueEl.classList.add('mono');

  const hasValue = value !== null && value !== undefined && String(value).trim() !== '';
  if (hasValue) {
    valueEl.textContent = String(value);
  } else {
    valueEl.classList.add('muted');
    valueEl.textContent = options.missing || '—';
  }

  row.append(labelEl, valueEl);
  return row;
}

function makeDetailSection(title, rows) {
  const section = document.createElement('section');
  section.className = 'detail-section';

  const heading = document.createElement('h3');
  heading.className = 'detail-section-title';
  heading.textContent = title;

  const card = document.createElement('div');
  card.className = 'detail-card';
  rows.forEach((row) => card.append(row));

  section.append(heading, card);
  return section;
}

function renderProcessDetail(processInfo) {
  els.detailTitle.textContent = processInfo.name || 'Process';
  const subtitleBits = [`PID ${processInfo.pid}`];
  if (processInfo.user) subtitleBits.push(processInfo.user);
  els.detailSubtitle.textContent = subtitleBits.join(' · ');

  const fragment = document.createDocumentFragment();

  const badges = document.createElement('div');
  badges.className = 'detail-badges';
  if (processInfo.isLull) {
    const badge = document.createElement('span');
    badge.className = 'detail-badge badge-lull';
    badge.textContent = 'Lull process';
    badges.append(badge);
  }
  if (processInfo.protected) {
    const badge = document.createElement('span');
    badge.className = 'detail-badge badge-protected';
    badge.textContent = 'Protected';
    badge.title = processInfo.protectedReason || 'Protected process';
    badges.append(badge);
  }
  if (processInfo.responding === false) {
    const badge = document.createElement('span');
    badge.className = 'detail-badge badge-warn';
    badge.textContent = 'Not responding';
    badges.append(badge);
  }
  if (badges.children.length > 0) fragment.append(badges);

  if (processInfo.protected) {
    const note = document.createElement('p');
    note.className = 'detail-note';
    note.textContent = processInfo.protectedReason || 'This process is protected and cannot be ended here.';
    fragment.append(note);
  }

  const overviewRows = [
    makeDetailRow(
      'Parent process',
      processInfo.parentPid !== null && processInfo.parentPid !== undefined
        ? `${processInfo.parentName || 'Unknown'} (PID ${processInfo.parentPid})`
        : null,
    ),
    makeDetailRow('User', processInfo.user),
    makeDetailRow('Session', processInfo.sessionId !== null && processInfo.sessionId !== undefined ? String(processInfo.sessionId) : null),
    makeDetailRow('Started', formatDateTime(processInfo.startTime)),
    makeDetailRow('Path', processInfo.path, { mono: true }),
    makeDetailRow('Command line', processInfo.commandLine, {
      mono: true,
      missing: 'Not available (may require administrator access)',
    }),
    makeDetailRow('Description', processInfo.description),
    makeDetailRow('Company', processInfo.companyName),
    makeDetailRow('Product', processInfo.productName),
    makeDetailRow('File version', processInfo.fileVersion),
  ];

  const resourceRows = [
    makeDetailRow('CPU', formatCpu(processInfo.cpuPercent)),
    makeDetailRow('CPU time', formatCpuTime(processInfo.cpuSeconds)),
    makeDetailRow('Working set', formatBytes(processInfo.memoryBytes)),
    makeDetailRow('Private memory', formatBytes(processInfo.privateBytes)),
    makeDetailRow('Virtual memory', formatBytes(processInfo.virtualBytes)),
    makeDetailRow('Peak working set', formatBytes(processInfo.peakWorkingSetBytes)),
    makeDetailRow('Paged memory', formatBytes(processInfo.pagedMemoryBytes)),
    makeDetailRow('Threads', processInfo.threads !== null && processInfo.threads !== undefined ? String(processInfo.threads) : null),
    makeDetailRow('Handles', processInfo.handles !== null && processInfo.handles !== undefined ? String(processInfo.handles) : null),
    makeDetailRow(
      'Priority',
      processInfo.priority
        ? `${processInfo.priority}${processInfo.basePriority !== null && processInfo.basePriority !== undefined ? ` (base ${processInfo.basePriority})` : ''}`
        : null,
    ),
  ];
  if (processInfo.mainWindowTitle) {
    resourceRows.push(makeDetailRow('Window title', processInfo.mainWindowTitle));
  }
  if (processInfo.responding !== null && processInfo.responding !== undefined) {
    resourceRows.push(makeDetailRow('Responding', processInfo.responding ? 'Yes' : 'No'));
  }

  fragment.append(makeDetailSection('Overview', overviewRows), makeDetailSection('Resource usage', resourceRows));
  els.detailBody.replaceChildren(fragment);

  els.detailActions.hidden = false;
  els.detailConfirm.hidden = true;
  els.detailEnd.disabled = Boolean(processInfo.protected);
  els.detailEnd.textContent = processInfo.protected ? "Can't end process" : 'End process';
  els.detailEnd.title = processInfo.protected ? processInfo.protectedReason || 'Protected process' : '';
}

async function openProcessDetail(pid) {
  selectedPid = pid;
  selectedProcess = null;
  detailBusy = false;
  clearDetailError();

  els.detailOverlay.hidden = false;
  els.detailTitle.textContent = 'Process';
  els.detailSubtitle.textContent = `PID ${pid}`;
  els.detailActions.hidden = false;
  els.detailConfirm.hidden = true;
  els.detailEnd.disabled = true;
  els.detailEnd.textContent = 'End process';
  els.detailEnd.title = '';

  const loading = document.createElement('div');
  loading.className = 'detail-loading';
  loading.textContent = 'Loading process details…';
  els.detailBody.replaceChildren(loading);

  els.detailClose.focus();

  try {
    const result = await api.getProcessDetail(pid);
    if (selectedPid !== pid || els.detailOverlay.hidden) return;
    if (!result || !result.ok) {
      const message = document.createElement('div');
      message.className = 'detail-message';
      message.textContent = (result && result.error) || 'Could not load process details.';
      els.detailBody.replaceChildren(message);
      els.detailSubtitle.textContent = `PID ${pid} · unavailable`;
      return;
    }
    selectedProcess = result.data;
    renderProcessDetail(result.data);
  } catch (error) {
    if (selectedPid !== pid || els.detailOverlay.hidden) return;
    const message = document.createElement('div');
    message.className = 'detail-message';
    message.textContent = `Could not load process details: ${error && error.message ? error.message : 'unknown error'}`;
    els.detailBody.replaceChildren(message);
  }
}

async function endSelectedProcess() {
  if (!selectedProcess || detailBusy) return;
  const { pid, name } = selectedProcess;
  detailBusy = true;
  clearDetailError();
  els.detailConfirmYes.disabled = true;
  els.detailConfirmNo.disabled = true;
  els.detailConfirmYes.textContent = 'Ending…';

  let failed = false;
  try {
    const result = await api.endProcess(pid);
    if (selectedPid !== pid || els.detailOverlay.hidden) return;
    if (!result || !result.ok) {
      failed = true;
      showDetailError((result && result.error) || 'Could not end the process.');
      return;
    }
    closeProcessDetail();
    showToast(`Ended ${name || 'process'} (PID ${pid}).`, 'success');
  } catch (error) {
    failed = true;
    showDetailError(`Could not end the process: ${error && error.message ? error.message : 'unknown error'}`);
  } finally {
    detailBusy = false;
    els.detailConfirmYes.disabled = false;
    els.detailConfirmNo.disabled = false;
    els.detailConfirmYes.textContent = 'End process';
    if (failed) {
      els.detailConfirm.hidden = true;
      els.detailActions.hidden = false;
      els.detailEnd.disabled = Boolean(selectedProcess && selectedProcess.protected);
    }
  }
}

els.detailClose.addEventListener('click', closeProcessDetail);
els.detailCloseBtn.addEventListener('click', closeProcessDetail);
els.detailOverlay.addEventListener('click', (event) => {
  if (event.target === els.detailOverlay) closeProcessDetail();
});

els.detailEnd.addEventListener('click', () => {
  if (!selectedProcess || selectedProcess.protected || detailBusy) return;
  clearDetailError();
  els.detailConfirmText.textContent = `End ${selectedProcess.name || 'this process'} (PID ${selectedProcess.pid})? Unsaved work in this process may be lost.`;
  els.detailActions.hidden = true;
  els.detailConfirm.hidden = false;
  els.detailConfirmNo.focus();
});

els.detailConfirmNo.addEventListener('click', hideDetailConfirm);

els.detailConfirmYes.addEventListener('click', endSelectedProcess);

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
    if (activeView === 'processes') {
      refreshProcesses({ silent: processList.length > 0 });
      scheduleProcessPolling();
    }
  }
});

updateCustomState();
