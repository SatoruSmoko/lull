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
  mTabTimer: document.getElementById('m-tab-timer'),
  mTabProcesses: document.getElementById('m-tab-processes'),
  mTabMouse: document.getElementById('m-tab-mouse'),
  timerView: document.getElementById('timer-view'),
  processView: document.getElementById('process-view'),
  mouseView: document.getElementById('mouse-view'),
  mousePad: document.getElementById('mouse-pad'),
  mousePadLabel: document.getElementById('mouse-pad-label'),
  mousePadDrag: document.getElementById('mouse-pad-drag'),
  mouseDragToggle: document.getElementById('mouse-drag-toggle'),
  mouseClickButtons: Array.from(document.querySelectorAll('.mouse-key[data-button]')),
  mouseWheelButtons: Array.from(document.querySelectorAll('.mouse-key[data-wheel]')),
  mouseText: document.getElementById('mouse-text'),
  mouseSend: document.getElementById('mouse-send'),
  mouseQuickKeys: Array.from(document.querySelectorAll('.quick-key')),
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
};

let token = null;
let activeView = 'pair';
let current = null;
let pollTimer = null;
let refreshing = false;
let pairing = false;
let toastTimer = null;
let lastErrorSeen = null;

const PROCESS_REFRESH_MS = 5000;
let mobileView = 'timer';
let processList = [];
let processMeta = null;
let processSort = 'memory';
let processQuery = '';
let processListLoading = false;
let processRequestSeq = 0;
let processPollTimer = null;
let detailPid = null;
let detailProcess = null;
let detailBusy = false;

const MOUSE_MOVE_SCALE = 1.5;
const MOUSE_TAP_MAX_TRAVEL = 10;
const MOUSE_TAP_MAX_MS = 380;
const MOUSE_WHEEL_PIXELS_PER_NOTCH = 24;
const MOUSE_DRAG_IDLE_MS = 30000;
const WHEEL_DELTA = 120;
const inputQueue = [];
let inputInFlight = false;
let lastInputErrorAt = 0;
let mouseDragActive = false;
let dragIdleTimer = null;
let padPointers = new Map();
let padGesture = null;
let padFlushTimer = null;
let padMoveAccumX = 0;
let padMoveAccumY = 0;
let padWheelAccum = 0;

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
      return 'Lull mode: displays are off and your PC stays awake.';
    default:
      return 'Pick a duration and Lull will turn your displays off when the timer ends.';
  }
}

function showToast(message, kind = 'info', duration = 3200) {
  if (toastTimer) clearTimeout(toastTimer);
  els.toast.textContent = message;
  els.toast.classList.toggle('is-error', kind === 'error');
  els.toast.classList.toggle('is-success', kind === 'success');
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
  stopProcessPolling();
  pauseMouseControl({ releaseButtons: false });
  hideMobileDetail({ refresh: false });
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
  stopProcessPolling();
  pauseMouseControl({ releaseButtons: false });
  hideMobileDetail({ refresh: false });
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
  setMobileView('timer');
  setConnection('connecting');
  await refreshState();
  if (activeView === 'app' && token) schedulePoll(200);
}

// ---------------------------------------------------------------------------
// Phone views: Timer / Processes / Mouse
// ---------------------------------------------------------------------------

function stopProcessPolling() {
  if (processPollTimer) {
    clearTimeout(processPollTimer);
    processPollTimer = null;
  }
}

function scheduleProcessPolling(delay = PROCESS_REFRESH_MS) {
  stopProcessPolling();
  if (document.hidden || !token || activeView !== 'app' || mobileView !== 'processes') return;
  processPollTimer = setTimeout(async () => {
    processPollTimer = null;
    if (mobileView !== 'processes' || document.hidden || activeView !== 'app') return;
    if (els.detailOverlay.hidden) await refreshProcesses({ silent: true });
    scheduleProcessPolling();
  }, delay);
}

function setMobileView(view) {
  if (view !== 'timer' && view !== 'processes' && view !== 'mouse') return;
  const previous = mobileView;
  if (previous === 'mouse' && view !== 'mouse') {
    pauseMouseControl({ releaseButtons: true });
  }
  mobileView = view;
  const isTimer = view === 'timer';
  const isProcesses = view === 'processes';
  const isMouse = view === 'mouse';

  els.timerView.hidden = !isTimer;
  els.processView.hidden = !isProcesses;
  els.mouseView.hidden = !isMouse;
  els.appView.classList.toggle('is-processes', isProcesses);
  els.appView.classList.toggle('is-mouse', isMouse);
  els.mTabTimer.classList.toggle('is-active', isTimer);
  els.mTabProcesses.classList.toggle('is-active', isProcesses);
  els.mTabMouse.classList.toggle('is-active', isMouse);
  els.mTabTimer.setAttribute('aria-selected', String(isTimer));
  els.mTabProcesses.setAttribute('aria-selected', String(isProcesses));
  els.mTabMouse.setAttribute('aria-selected', String(isMouse));

  if (isProcesses) {
    refreshProcesses({ silent: processList.length > 0 });
    scheduleProcessPolling();
  } else {
    stopProcessPolling();
    hideMobileDetail({ refresh: false });
  }
  window.scrollTo(0, 0);
}

els.mTabTimer.addEventListener('click', () => setMobileView('timer'));
els.mTabProcesses.addEventListener('click', () => setMobileView('processes'));
els.mTabMouse.addEventListener('click', () => setMobileView('mouse'));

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

async function processFetch(path, { method = 'GET', body } = {}) {
  if (!token) return { ok: false, error: 'Not paired.' };
  try {
    const headers = apiHeaders(method === 'POST' ? { 'Content-Type': 'application/json' } : undefined);
    const response = await fetch(path, {
      method,
      headers,
      body: method === 'POST' ? JSON.stringify(body || {}) : undefined,
      cache: 'no-store',
    });
    if (response.status === 401) {
      handleUnauthorized();
      return { ok: false, unauthorized: true };
    }
    const data = await response.json().catch(() => null);
    setConnection('online');
    if (!response.ok || !data || data.ok !== true) {
      return { ok: false, error: (data && data.error) || 'The command failed on the PC.' };
    }
    return data;
  } catch {
    setConnection('offline');
    return { ok: false, error: "Couldn't reach your PC. Check the connection and try again." };
  }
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
    row.addEventListener('click', () => openMobileDetail(p.pid));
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
  if (processListLoading || !token) return;
  processListLoading = true;
  const seq = ++processRequestSeq;

  if (!silent || processList.length === 0) {
    els.processSummary.textContent = 'Loading processes…';
    if (processList.length === 0) els.processEmpty.hidden = true;
  }
  els.processRefresh.classList.add('is-spinning');

  try {
    const result = await processFetch('/api/processes');
    if (seq !== processRequestSeq) return;

    if (!result || !result.ok) {
      if (result && result.unauthorized) return;
      els.processError.textContent = (result && result.error) || 'Could not list processes.';
      els.processError.hidden = false;
      els.processSummary.textContent = processList.length > 0 ? 'Refresh failed' : 'Couldn’t load processes';
      return;
    }

    const data = result.data || {};
    processList = Array.isArray(data.processes) ? data.processes : [];
    processMeta = data;
    els.processError.hidden = true;
    renderProcessList();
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
// Phone process detail + end
// ---------------------------------------------------------------------------

function clearDetailError() {
  els.detailError.hidden = true;
  els.detailError.textContent = '';
}

function showDetailError(message) {
  els.detailError.textContent = message;
  els.detailError.hidden = false;
}

function hideDetailConfirm() {
  els.detailConfirm.hidden = true;
  els.detailActions.hidden = false;
  if (detailProcess) {
    els.detailEnd.disabled = Boolean(detailProcess.protected) || detailBusy;
  }
}

function hideMobileDetail({ refresh = true } = {}) {
  if (els.detailOverlay.hidden) return;
  detailPid = null;
  detailProcess = null;
  detailBusy = false;
  els.detailOverlay.hidden = true;
  els.detailActions.hidden = false;
  els.detailConfirm.hidden = true;
  els.detailError.hidden = true;
  els.detailEnd.classList.remove('is-busy');
  if (refresh && activeView === 'app' && mobileView === 'processes') {
    refreshProcesses({ silent: processList.length > 0 });
    scheduleProcessPolling();
  }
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

function renderMobileDetail(processInfo) {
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
}

async function openMobileDetail(pid) {
  detailPid = pid;
  detailProcess = null;
  detailBusy = false;
  clearDetailError();
  stopProcessPolling();

  els.detailOverlay.hidden = false;
  els.detailTitle.textContent = 'Process';
  els.detailSubtitle.textContent = `PID ${pid}`;
  els.detailActions.hidden = false;
  els.detailConfirm.hidden = true;
  els.detailEnd.disabled = true;
  els.detailEnd.textContent = 'End process';

  const loading = document.createElement('div');
  loading.className = 'detail-loading';
  loading.textContent = 'Loading process details…';
  els.detailBody.replaceChildren(loading);

  const result = await processFetch('/api/processes/detail', { method: 'POST', body: { pid } });
  if (detailPid !== pid || els.detailOverlay.hidden) return;

  if (!result || !result.ok) {
    if (result && result.unauthorized) return;
    const message = document.createElement('div');
    message.className = 'detail-message';
    message.textContent = (result && result.error) || 'Could not load process details.';
    els.detailBody.replaceChildren(message);
    els.detailSubtitle.textContent = `PID ${pid} · unavailable`;
    return;
  }

  detailProcess = result.data;
  renderMobileDetail(result.data);
}

async function endMobileProcess() {
  if (!detailProcess || detailBusy) return;
  const { pid, name } = detailProcess;
  detailBusy = true;
  clearDetailError();
  els.detailConfirmYes.disabled = true;
  els.detailConfirmNo.disabled = true;
  els.detailConfirmYes.textContent = 'Ending…';

  let failed = false;
  try {
    const result = await processFetch('/api/processes/end', { method: 'POST', body: { pid } });
    if (detailPid !== pid || els.detailOverlay.hidden) return;
    if (!result || !result.ok) {
      if (result && result.unauthorized) return;
      failed = true;
      showDetailError((result && result.error) || 'Could not end the process.');
      return;
    }
    hideMobileDetail();
    showToast(`Ended ${name || 'process'} (PID ${pid}).`, 'success', 3000);
  } finally {
    detailBusy = false;
    els.detailConfirmYes.disabled = false;
    els.detailConfirmNo.disabled = false;
    els.detailConfirmYes.textContent = 'End process';
    if (failed) {
      els.detailConfirm.hidden = true;
      els.detailActions.hidden = false;
      els.detailEnd.disabled = Boolean(detailProcess && detailProcess.protected);
    }
  }
}

els.detailClose.addEventListener('click', () => hideMobileDetail());
els.detailCloseBtn.addEventListener('click', () => hideMobileDetail());
els.detailOverlay.addEventListener('click', (event) => {
  if (event.target === els.detailOverlay) hideMobileDetail();
});

els.detailEnd.addEventListener('click', () => {
  if (!detailProcess || detailProcess.protected || detailBusy) return;
  clearDetailError();
  els.detailConfirmText.textContent = `End ${detailProcess.name || 'this process'} (PID ${detailProcess.pid})? Unsaved work in this process may be lost.`;
  els.detailActions.hidden = true;
  els.detailConfirm.hidden = false;
});

els.detailConfirmNo.addEventListener('click', hideDetailConfirm);
els.detailConfirmYes.addEventListener('click', endMobileProcess);

// ---------------------------------------------------------------------------
// Phone mouse + keyboard
// ---------------------------------------------------------------------------

function mergeInputPayload(last, next) {
  if (last.op === 'move' && next.op === 'move') {
    const dx = last.dx + next.dx;
    const dy = last.dy + next.dy;
    if (dx === 0 && dy === 0) inputQueue.pop();
    else {
      last.dx = dx;
      last.dy = dy;
    }
    return true;
  }
  if ((last.op === 'wheel' || last.op === 'hwheel') && last.op === next.op) {
    const delta = last.delta + next.delta;
    if (delta === 0) inputQueue.pop();
    else last.delta = delta;
    return true;
  }
  return false;
}

async function pumpInputQueue() {
  if (inputInFlight || inputQueue.length === 0 || !token || activeView !== 'app') return;
  const payload = inputQueue.shift();
  inputInFlight = true;
  try {
    const response = await fetch('/api/mouse', {
      method: 'POST',
      headers: apiHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(payload),
      cache: 'no-store',
      keepalive: true,
    });
    if (response.status === 401) {
      inputQueue.length = 0;
      handleUnauthorized();
      return;
    }
    const data = await response.json().catch(() => null);
    if (activeView === 'app') setConnection('online');
    if (!response.ok || !data || data.ok !== true) {
      const now = Date.now();
      if (now - lastInputErrorAt > 2500) {
        lastInputErrorAt = now;
        showToast((data && data.error) || 'Mouse control failed.', 'error');
      }
    }
  } catch {
    if (activeView === 'app') setConnection('offline');
    const now = Date.now();
    if (now - lastInputErrorAt > 2500) {
      lastInputErrorAt = now;
      showToast("Couldn't reach your PC. Check the connection and try again.", 'error');
    }
  } finally {
    inputInFlight = false;
    if (inputQueue.length > 0 && token && activeView === 'app') pumpInputQueue();
  }
}

function enqueueInput(payload) {
  if (!token || activeView !== 'app') return;
  const next = Object.assign({}, payload);
  const last = inputQueue.length > 0 ? inputQueue[inputQueue.length - 1] : null;
  if (last && mergeInputPayload(last, next)) {
    pumpInputQueue();
  } else {
    inputQueue.push(next);
    pumpInputQueue();
  }
  if (mouseDragActive && payload.op !== 'up') resetDragIdleTimer();
}

function clearDragIdleTimer() {
  if (dragIdleTimer !== null) {
    clearTimeout(dragIdleTimer);
    dragIdleTimer = null;
  }
}

function resetDragIdleTimer() {
  clearDragIdleTimer();
  if (!mouseDragActive) return;
  dragIdleTimer = setTimeout(() => {
    dragIdleTimer = null;
    if (!mouseDragActive) return;
    mouseDragActive = false;
    updateMouseDragUi();
  }, MOUSE_DRAG_IDLE_MS);
}

function setPadActive(active) {
  els.mousePad.classList.toggle('is-active', active);
}

function updateMouseDragUi() {
  els.mouseDragToggle.setAttribute('aria-pressed', String(mouseDragActive));
  els.mousePad.classList.toggle('is-dragging', mouseDragActive);
  els.mousePadDrag.hidden = !mouseDragActive;
  els.mousePadLabel.textContent = mouseDragActive ? 'Drag mode' : 'Touchpad';
}

function setMouseDrag(active) {
  if (mouseDragActive === active) return;
  if (active) {
    enqueueInput({ op: 'down', button: 'left' });
    mouseDragActive = true;
  } else {
    mouseDragActive = false;
    enqueueInput({ op: 'up', button: 'left' });
  }
  updateMouseDragUi();
  if (mouseDragActive) resetDragIdleTimer();
  else clearDragIdleTimer();
}

function stopPadFlush() {
  if (padFlushTimer !== null) {
    clearTimeout(padFlushTimer);
    padFlushTimer = null;
  }
  padMoveAccumX = 0;
  padMoveAccumY = 0;
  padWheelAccum = 0;
}

function flushPadInputs() {
  padFlushTimer = null;
  const dx = Math.trunc(padMoveAccumX);
  const dy = Math.trunc(padMoveAccumY);
  if (dx !== 0 || dy !== 0) {
    padMoveAccumX -= dx;
    padMoveAccumY -= dy;
    enqueueInput({ op: 'move', dx, dy });
  }
  if (Math.abs(padWheelAccum) >= WHEEL_DELTA) {
    const notches = Math.trunc(padWheelAccum / WHEEL_DELTA);
    padWheelAccum -= notches * WHEEL_DELTA;
    if (notches !== 0) enqueueInput({ op: 'wheel', delta: notches * WHEEL_DELTA });
  }
}

function schedulePadFlush() {
  if (padFlushTimer !== null) return;
  padFlushTimer = setTimeout(flushPadInputs, 16);
}

function pauseMouseControl({ releaseButtons = true } = {}) {
  const wasDragging = mouseDragActive;
  stopPadFlush();
  if (padPointers.size > 0) {
    for (const pointerId of Array.from(padPointers.keys())) {
      try {
        els.mousePad.releasePointerCapture(pointerId);
      } catch {
        // Ignore.
      }
    }
  }
  padPointers.clear();
  padGesture = null;
  setPadActive(false);
  inputQueue.length = 0;
  clearDragIdleTimer();
  if (wasDragging) {
    mouseDragActive = false;
    updateMouseDragUi();
    if (releaseButtons && token && activeView === 'app') {
      enqueueInput({ op: 'up', button: 'left' });
    }
  } else {
    updateMouseDragUi();
  }
}

function padMidpoint() {
  const pointers = Array.from(padPointers.values());
  if (pointers.length < 2) return null;
  return {
    x: (pointers[0].x + pointers[1].x) / 2,
    y: (pointers[0].y + pointers[1].y) / 2,
  };
}

function onPadPointerDown(event) {
  if (event.pointerType === 'mouse' && event.button !== 0) return;
  if (padPointers.has(event.pointerId)) return;
  event.preventDefault();

  if (padPointers.size === 0) {
    padGesture = {
      startedAt: performance.now(),
      multi: false,
      moved: false,
      travel: 0,
      lastMidX: 0,
      lastMidY: 0,
    };
  }

  padPointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  try {
    els.mousePad.setPointerCapture(event.pointerId);
  } catch {
    // Pointer capture is a nice-to-have; movement still works inside the pad.
  }

  if (padPointers.size === 2 && padGesture) {
    padGesture.multi = true;
    padGesture.moved = padGesture.travel > MOUSE_TAP_MAX_TRAVEL;
    padGesture.travel = 0;
    const mid = padMidpoint();
    if (mid) {
      padGesture.lastMidX = mid.x;
      padGesture.lastMidY = mid.y;
    }
  }

  setPadActive(true);
}

function onPadPointerMove(event) {
  const pointer = padPointers.get(event.pointerId);
  if (!pointer || !padGesture) return;
  event.preventDefault();

  const dx = event.clientX - pointer.x;
  const dy = event.clientY - pointer.y;
  pointer.x = event.clientX;
  pointer.y = event.clientY;

  if (padGesture.multi) {
    if (padPointers.size < 2) return;
    const mid = padMidpoint();
    if (!mid) return;
    const moveX = mid.x - padGesture.lastMidX;
    const moveY = mid.y - padGesture.lastMidY;
    padGesture.lastMidX = mid.x;
    padGesture.lastMidY = mid.y;
    if (moveX !== 0 || moveY !== 0) {
      padGesture.travel += Math.abs(moveX) + Math.abs(moveY);
      if (padGesture.travel > MOUSE_TAP_MAX_TRAVEL) padGesture.moved = true;
      padWheelAccum += moveY * (WHEEL_DELTA / MOUSE_WHEEL_PIXELS_PER_NOTCH);
      schedulePadFlush();
    }
    return;
  }

  if (dx !== 0 || dy !== 0) {
    padGesture.travel += Math.abs(dx) + Math.abs(dy);
    if (padGesture.travel > MOUSE_TAP_MAX_TRAVEL) padGesture.moved = true;
    padMoveAccumX += dx * MOUSE_MOVE_SCALE;
    padMoveAccumY += dy * MOUSE_MOVE_SCALE;
    schedulePadFlush();
  }
}

function onPadPointerEnd(event, cancelled) {
  if (!padPointers.has(event.pointerId)) return;
  if (event.preventDefault) event.preventDefault();
  padPointers.delete(event.pointerId);
  try {
    els.mousePad.releasePointerCapture(event.pointerId);
  } catch {
    // Ignore.
  }
  if (cancelled && padGesture) padGesture.moved = true;

  if (padPointers.size === 0) {
    const gesture = padGesture;
    padGesture = null;
    setPadActive(false);

    if (
      gesture &&
      !cancelled &&
      !gesture.moved &&
      performance.now() - gesture.startedAt <= MOUSE_TAP_MAX_MS
    ) {
      if (gesture.multi) {
        enqueueInput({ op: 'click', button: 'right', count: 1 });
      } else if (mouseDragActive) {
        setMouseDrag(false);
      } else {
        enqueueInput({ op: 'click', button: 'left', count: 1 });
      }
    }
    schedulePadFlush();
  }
}

els.mousePad.addEventListener('pointerdown', onPadPointerDown);
els.mousePad.addEventListener('pointermove', onPadPointerMove);
els.mousePad.addEventListener('pointerup', (event) => onPadPointerEnd(event, false));
els.mousePad.addEventListener('pointercancel', (event) => onPadPointerEnd(event, true));
els.mousePad.addEventListener('lostpointercapture', (event) => {
  if (padPointers.has(event.pointerId)) onPadPointerEnd(event, true);
});
els.mousePad.addEventListener('contextmenu', (event) => event.preventDefault());

els.mouseClickButtons.forEach((button) => {
  button.addEventListener('click', () => {
    const buttonName = button.dataset.button;
    if (!buttonName) return;
    const count = Number(button.dataset.count) || 1;
    if (mouseDragActive) setMouseDrag(false);
    enqueueInput({ op: 'click', button: buttonName, count });
  });
});

els.mouseWheelButtons.forEach((button) => {
  button.addEventListener('click', () => {
    const delta = Number(button.dataset.wheel);
    if (Number.isFinite(delta) && delta !== 0) enqueueInput({ op: 'wheel', delta });
  });
});

els.mouseDragToggle.addEventListener('click', () => {
  setMouseDrag(!mouseDragActive);
});

function sendMouseText() {
  const text = els.mouseText.value;
  if (!text) return;
  enqueueInput({ op: 'text', text });
  els.mouseText.value = '';
}

els.mouseSend.addEventListener('click', sendMouseText);
els.mouseText.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    event.preventDefault();
    sendMouseText();
  }
});

els.mouseQuickKeys.forEach((button) => {
  button.addEventListener('click', () => {
    const key = button.dataset.key;
    if (key) enqueueInput({ op: 'key', key });
  });
});

window.addEventListener('pagehide', () => {
  clearDragIdleTimer();
  if (!mouseDragActive || !token) return;
  mouseDragActive = false;
  updateMouseDragUi();
  try {
    fetch('/api/mouse', {
      method: 'POST',
      headers: apiHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ op: 'up', button: 'left' }),
      cache: 'no-store',
      keepalive: true,
    });
  } catch {
    // Nothing else we can do while the page is going away.
  }
});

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
    stopProcessPolling();
    if (mobileView === 'mouse' || mouseDragActive) {
      pauseMouseControl({ releaseButtons: true });
    }
  } else if (activeView === 'app' && token) {
    refreshState().then(() => schedulePoll(200));
    if (mobileView === 'processes' && els.detailOverlay.hidden) {
      refreshProcesses({ silent: processList.length > 0 });
      scheduleProcessPolling();
    }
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
