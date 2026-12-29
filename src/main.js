'use strict';

const {
  app,
  BrowserWindow,
  Menu,
  Tray,
  ipcMain,
  nativeImage,
  powerMonitor,
  powerSaveBlocker,
  clipboard,
} = require('electron');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const QRCode = require('qrcode');
const { createRemoteControl } = require('./remote');
const { createCloudAgent } = require('./cloud');
const processManager = require('./processes');
const { createAppManager } = require('./apps');
const { createInputController } = require('./input');
const { createFileManager } = require('./files');
const { createThumbnailService } = require('./thumbnails');
const { createVideoPreparer } = require('./video-prepare');
const { createDisplayStateMonitor } = require('./display-state');

const APP_NAME = 'Lull';
const MAX_SECONDS = 24 * 60 * 60;
const TICK_MS = 250;
const REMOTE_PORT = 43110;
const ASSETS_DIR = path.join(__dirname, '..', 'assets');
const HELPER_PATH = path.join(__dirname, '..', 'native', 'DisplayOff.exe');

let mainWindow = null;
let tray = null;
let remoteControl = null;
let remoteStartPromise = null;
let cloudAgent = null;
let appManager = null;
let fileManager = null;
let thumbnailService = null;
let videoPreparer = null;
let displayStateMonitor = null;
let cloudQrCache = { text: null, dataUrl: null };
let isQuitting = false;
let execBlockerId = null;
let displayBlockerId = null;
let tickHandle = null;
let lastBroadcastSecond = null;
let displayOffToken = 0;
let wakeInFlight = false;
const inputController = createInputController({ log: console });

/**
 * Timer state owned by the main process so it keeps running while the
 * window is hidden in the tray.
 */
const state = {
  mode: 'idle', // 'idle' | 'running' | 'paused' | 'off' (Lull mode)
  totalMs: 0,
  remainingMs: 0,
  endAt: null,
  error: null,
  displayState: 'unknown', // reported by DisplayState.exe: 'on' | 'off' | 'dimmed'
  displayStateAt: null,
};

// ---------------------------------------------------------------------------
// Power management
// ---------------------------------------------------------------------------

function stopBlocker(id) {
  if (id === null) return;
  try {
    if (powerSaveBlocker.isStarted(id)) powerSaveBlocker.stop(id);
  } catch {
    // The blocker may already have been released by the OS.
  }
}

/**
 * We hold two independent requests while Lull runs:
 *
 *  - prevent-app-suspension (always, even when the displays are off):
 *    tells Windows not to put the PC to sleep, so local servers keep serving.
 *  - prevent-display-sleep (only while a timer is counting down):
 *    keeps the monitors on until the timer actually ends.
 */
function syncPowerRequests(force = false) {
  // Execution request: held for the whole lifetime of the app.
  if (force || execBlockerId === null || !powerSaveBlocker.isStarted(execBlockerId)) {
    stopBlocker(execBlockerId);
    execBlockerId = null;
    try {
      execBlockerId = powerSaveBlocker.start('prevent-app-suspension');
    } catch (error) {
      console.error('[lull] Failed to start app-suspension blocker:', error);
    }
  }

  // Display request: held only while the timer is actively counting down.
  const wantDisplay = state.mode === 'running';
  if (wantDisplay) {
    if (force || displayBlockerId === null || !powerSaveBlocker.isStarted(displayBlockerId)) {
      stopBlocker(displayBlockerId);
      displayBlockerId = null;
      try {
        displayBlockerId = powerSaveBlocker.start('prevent-display-sleep');
      } catch (error) {
        console.error('[lull] Failed to start display-sleep blocker:', error);
      }
    }
  } else {
    stopBlocker(displayBlockerId);
    displayBlockerId = null;
  }
}

// ---------------------------------------------------------------------------
// Timer logic
// ---------------------------------------------------------------------------

function formatClock(ms) {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const pad = (value) => String(value).padStart(2, '0');
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${pad(minutes)}:${pad(seconds)}`;
}

function remainingMs() {
  if (state.mode === 'running' && state.endAt) {
    return Math.max(0, state.endAt - Date.now());
  }
  return Math.max(0, state.remainingMs);
}

function publicState() {
  return {
    mode: state.mode,
    totalMs: state.totalMs,
    remainingMs: remainingMs(),
    endAt: state.endAt,
    error: state.error,
    displayState: state.displayState,
    displayStateAt: state.displayStateAt,
  };
}

function handleDisplayStateChange(displayState, reportedAt) {
  if (state.displayState === displayState && state.displayStateAt === reportedAt) return;
  state.displayState = displayState;
  state.displayStateAt = reportedAt;
  publish();
}

function publish() {
  const snapshot = publicState();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('lull:state', snapshot);
  }
  updateTray(snapshot);
  if (cloudAgent) cloudAgent.pushState(snapshot);
}

function stopTicking() {
  if (tickHandle !== null) {
    clearInterval(tickHandle);
    tickHandle = null;
  }
}

function startTicking() {
  stopTicking();
  lastBroadcastSecond = null;
  tick();
  if (state.mode === 'running') {
    tickHandle = setInterval(tick, TICK_MS);
  }
}

function tick() {
  if (state.mode !== 'running' || !state.endAt) return;

  const left = state.endAt - Date.now();
  if (left <= 0) {
    turnDisplaysOff();
    return;
  }

  state.remainingMs = left;
  const second = Math.ceil(left / 1000);
  if (second !== lastBroadcastSecond) {
    lastBroadcastSecond = second;
    publish();
  }
}

function startTimer(inputSeconds) {
  const seconds = Number(inputSeconds);
  if (!Number.isFinite(seconds) || seconds <= 0) return publicState();

  displayOffToken += 1;
  const ms = Math.min(Math.round(seconds * 1000), MAX_SECONDS * 1000);
  stopTicking();

  state.mode = 'running';
  state.totalMs = ms;
  state.remainingMs = ms;
  state.endAt = Date.now() + ms;
  state.error = null;

  syncPowerRequests();
  startTicking();
  return publicState();
}

function pauseTimer() {
  if (state.mode !== 'running') return publicState();

  displayOffToken += 1;
  const left = state.endAt ? state.endAt - Date.now() : 0;
  stopTicking();

  if (left <= 0) {
    turnDisplaysOff();
    return publicState();
  }

  state.remainingMs = left;
  state.endAt = null;
  state.mode = 'paused';
  state.error = null;

  syncPowerRequests();
  publish();
  return publicState();
}

function resumeTimer() {
  if (state.mode !== 'paused') return publicState();

  displayOffToken += 1;
  if (state.remainingMs <= 0) {
    turnDisplaysOff();
    return publicState();
  }

  state.mode = 'running';
  state.endAt = Date.now() + state.remainingMs;
  state.error = null;

  syncPowerRequests();
  startTicking();
  return publicState();
}

function cancelTimer() {
  displayOffToken += 1;
  stopTicking();

  state.mode = 'idle';
  state.totalMs = 0;
  state.remainingMs = 0;
  state.endAt = null;
  state.error = null;

  syncPowerRequests();
  publish();
  return publicState();
}

function extendTimer(inputSeconds) {
  const seconds = Number(inputSeconds);
  if (!Number.isFinite(seconds) || seconds <= 0) return publicState();

  const extra = Math.min(Math.round(seconds * 1000), 6 * 60 * 60 * 1000);

  if (state.mode === 'running' && state.endAt) {
    state.endAt += extra;
    state.totalMs += extra;
    state.remainingMs = state.endAt - Date.now();
    publish();
  } else if (state.mode === 'paused') {
    state.remainingMs += extra;
    state.totalMs += extra;
    publish();
  }

  return publicState();
}

/**
 * Cancel any timer, release the display blocker and ask Windows to power off
 * the monitors. The app-suspension blocker stays held so the PC stays awake.
 */
function turnDisplaysOff() {
  const token = ++displayOffToken;
  stopTicking();

  state.mode = 'off';
  state.totalMs = 0;
  state.remainingMs = 0;
  state.endAt = null;
  state.error = null;

  syncPowerRequests();
  publish();

  runDisplayHelper([], 'turn off the displays').then((errorMessage) => {
    if (errorMessage && token === displayOffToken && state.mode === 'off') {
      state.mode = 'idle';
      state.error = errorMessage;
      publish();
    }
  });
}

/**
 * Wake the monitors. In Lull mode this wakes the displays and leaves Lull
 * mode (back to idle: PC still awake, no timer). In
 * other modes it simply nudges the monitors back on without changing state.
 */
async function wakeDisplays() {
  if (wakeInFlight) return publicState();
  wakeInFlight = true;

  const startedInLullMode = state.mode === 'off';
  const token = displayOffToken;

  try {
    const errorMessage = await runDisplayHelper(['--wake'], 'wake the displays');
    if (errorMessage) {
      if (token === displayOffToken) {
        state.error = errorMessage;
        publish();
      }
      return publicState();
    }

    if (startedInLullMode && state.mode === 'off' && token === displayOffToken) {
      displayOffToken += 1;
      stopTicking();
      state.mode = 'idle';
      state.totalMs = 0;
      state.remainingMs = 0;
      state.endAt = null;
      state.error = null;
      syncPowerRequests();
      publish();
    }

    return publicState();
  } finally {
    wakeInFlight = false;
  }
}

function runDisplayHelper(args = [], actionDescription = 'turn off the displays') {
  return new Promise((resolve) => {
    if (!fs.existsSync(HELPER_PATH)) {
      resolve('The display helper is missing. Rebuild it with "npm run build:helper".');
      return;
    }

    let settled = false;
    const finish = (message) => {
      if (settled) return;
      settled = true;
      resolve(message);
    };

    let child;
    try {
      child = spawn(HELPER_PATH, args, { windowsHide: true, stdio: 'ignore' });
    } catch (error) {
      finish(`Couldn't ${actionDescription}: ${error.message}`);
      return;
    }

    child.once('error', (error) => {
      finish(`Couldn't ${actionDescription}: ${error.message}`);
    });
    child.once('exit', (code) => {
      if (code === 0) {
        finish(null);
      } else if (code === null) {
        finish('The display helper was interrupted before it could finish.');
      } else {
        finish(`The display helper couldn't ${actionDescription} (code ${code}).`);
      }
    });
  });
}

// ---------------------------------------------------------------------------
// Window and tray
// ---------------------------------------------------------------------------

function showWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function quitApp() {
  isQuitting = true;
  app.quit();
}

function createWindow() {
  const icon = nativeImage.createFromPath(path.join(ASSETS_DIR, 'icon.ico'));

  mainWindow = new BrowserWindow({
    width: 420,
    height: 704,
    useContentSize: true,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    frame: false,
    show: false,
    backgroundColor: '#0a0d14',
    title: APP_NAME,
    icon,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      devTools: !app.isPackaged,
    },
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
    mainWindow.focus();
  });

  // Closing the window hides Lull to the tray; the PC stays awake.
  mainWindow.on('close', (event) => {
    if (isQuitting) return;
    event.preventDefault();
    mainWindow.hide();
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function updateTray(snapshot) {
  if (!tray || tray.isDestroyed()) return;

  const left = snapshot.remainingMs;
  const clock = formatClock(left);
  const items = [{ label: 'Open Lull', click: showWindow }, { type: 'separator' }];

  const reportedDisplay = snapshot.displayState;
  const displayText =
    reportedDisplay === 'on'
      ? 'Displays on'
      : reportedDisplay === 'dimmed'
        ? 'Displays dimmed'
        : reportedDisplay === 'off'
          ? 'Displays off'
          : snapshot.mode === 'off'
            ? 'Displays off'
            : null;

  if (snapshot.mode === 'running') {
    items.push({ label: `Displays off in ${clock}`, enabled: false });
    items.push({ label: 'Pause timer', click: pauseTimer });
    items.push({ label: 'Cancel timer', click: cancelTimer });
  } else if (snapshot.mode === 'paused') {
    items.push({ label: `Paused — ${clock} left`, enabled: false });
    items.push({ label: 'Resume timer', click: resumeTimer });
    items.push({ label: 'Cancel timer', click: cancelTimer });
  } else if (snapshot.mode === 'off') {
    items.push({
      label: displayText ? `${displayText} · PC awake` : 'Lull mode · PC awake',
      enabled: false,
    });
  } else {
    items.push({
      label: displayText ? `No timer set · ${displayText.toLowerCase()}` : 'No timer set · PC awake',
      enabled: false,
    });
  }

  items.push({ type: 'separator' });
  items.push({ label: 'Turn displays off now', click: turnDisplaysOff });
  items.push({ type: 'separator' });
  items.push({ label: 'Quit Lull (allow sleep)', click: quitApp });

  tray.setContextMenu(Menu.buildFromTemplate(items));

  let tooltip;
  if (snapshot.mode === 'running') tooltip = `Lull — displays off in ${clock}`;
  else if (snapshot.mode === 'paused') tooltip = `Lull — timer paused (${clock} left)`;
  else if (snapshot.mode === 'off') {
    tooltip =
      reportedDisplay === 'on'
        ? 'Lull — displays on, PC staying awake'
        : reportedDisplay === 'dimmed'
          ? 'Lull — displays dimmed, PC staying awake'
          : 'Lull — displays off, PC staying awake';
  } else {
    tooltip =
      reportedDisplay === 'off'
        ? 'Lull — displays off, PC staying awake'
        : reportedDisplay === 'dimmed'
          ? 'Lull — displays dimmed, PC staying awake'
          : 'Lull — PC staying awake';
  }
  tray.setToolTip(tooltip);
}

function createTray() {
  let image = nativeImage.createFromPath(path.join(ASSETS_DIR, 'tray.ico'));
  if (image.isEmpty()) {
    image = nativeImage.createFromPath(path.join(ASSETS_DIR, 'tray.png'));
  }

  tray = new Tray(image);
  tray.setToolTip('Lull — PC staying awake');
  tray.on('click', showWindow);
  tray.on('double-click', showWindow);
  updateTray(publicState());
}

// ---------------------------------------------------------------------------
// Phone access (local network HTTP server + web remote)
// ---------------------------------------------------------------------------

function setupRemoteServer() {
  const configuredPort = Number(process.env.LULL_REMOTE_PORT);
  const port =
    Number.isInteger(configuredPort) && configuredPort >= 0 && configuredPort <= 65535
      ? configuredPort
      : REMOTE_PORT;

  remoteControl = createRemoteControl({
    dataDir: app.getPath('userData'),
    port,
    getState: () => publicState(),
    actions: {
      start: (seconds) => startTimer(seconds),
      pause: () => pauseTimer(),
      resume: () => resumeTimer(),
      cancel: () => cancelTimer(),
      extend: (seconds) => extendTimer(seconds),
      displaysOff: () => {
        turnDisplaysOff();
        return publicState();
      },
      wake: () => wakeDisplays(),
      show: () => {
        showWindow();
        return publicState();
      },
      listProcesses: () => processManager.listProcesses(),
      processDetail: (pid) => processManager.getProcessDetail(pid),
      endProcess: (pid) => processManager.endProcess(pid),
      listApps: () => appManager.listApps(),
      listAppIcons: () => appManager.listAppIcons(),
      openApp: (id) => appManager.openApp(id),
      setAppPinned: (id, pinned) => appManager.setAppPinned(id, pinned),
      captureDesktop: () => appManager.captureDesktop(),
      filesRoots: () => fileManager.listRoots(),
      filesList: (path) => fileManager.listDirectory(path),
      filesStat: (path) => fileManager.statFile(path),
      filesText: (path) => fileManager.readText(path),
      filesRename: (path, name) => fileManager.renameEntry(path, name),
      filesMove: (payload) => fileManager.moveEntry(payload),
      filesThumbnails: (paths) => thumbnailService.getThumbnails(paths),
      filesPrepare: (path) => videoPreparer.prepare(path),
      filesOpenStream: (path, range, options) => fileManager.openStream(path, range, options),
      mouseInput: (payload) => inputController.handle(payload),
      quit: () => quitApp(),
    },
  });

  remoteStartPromise = remoteControl.start().then((result) => {
    if (result.ok) {
      console.log(`[lull] Phone access listening on port ${result.port}`);
    } else {
      console.error('[lull] Phone access server failed to start:', result.error);
    }
    return result;
  });
}

function loadCloudConfig() {
  const envUrl = String(process.env.LULL_CLOUD_URL || '').trim();
  const envKey = String(process.env.LULL_CLOUD_AGENT_KEY || '').trim();
  if (envUrl || envKey) return { url: envUrl, agentKey: envKey };

  try {
    const file = path.join(app.getPath('userData'), 'cloud.json');
    const raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(raw);
    if (parsed && (typeof parsed.url === 'string' || typeof parsed.agentKey === 'string')) {
      return { url: String(parsed.url || '').trim(), agentKey: String(parsed.agentKey || '').trim() };
    }
  } catch (error) {
    if (error && error.code !== 'ENOENT') {
      console.warn('[lull] Could not read cloud.json:', error.message);
    }
  }
  return null;
}

function setupCloudAgent() {
  const config = loadCloudConfig();
  if (!config) return;

  const pairCode = remoteControl
    ? remoteControl
        .getCredentials()
        .pairCode.replace(/[^A-Za-z0-9]/g, '')
        .toUpperCase()
    : '';

  cloudAgent = createCloudAgent({
    url: config.url,
    agentKey: config.agentKey,
    pairCode,
    getState: () => publicState(),
    actions: {
      start: (payload) => startTimer(payload.seconds),
      extend: (payload) => extendTimer(payload.seconds === undefined ? 300 : payload.seconds),
      pause: () => pauseTimer(),
      resume: () => resumeTimer(),
      cancel: () => cancelTimer(),
      displaysOff: () => turnDisplaysOff(),
      wake: () => wakeDisplays(),
      show: () => showWindow(),
      listProcesses: async () => ({ data: await processManager.listProcesses() }),
      processDetail: async (payload) => ({ data: await processManager.getProcessDetail(payload.pid) }),
      endProcess: async (payload) => ({ data: await processManager.endProcess(payload.pid) }),
      listApps: async () => ({ data: await appManager.listApps() }),
      listAppIcons: async () => ({ data: await appManager.listAppIcons() }),
      openApp: async (payload) => ({ data: await appManager.openApp(payload.id) }),
      setAppPinned: async (payload) => ({
        data: await appManager.setAppPinned(payload.id, payload.pinned),
      }),
      captureDesktop: async () => ({ data: await appManager.captureDesktop() }),
      filesRoots: async () => ({ data: await fileManager.listRoots() }),
      filesList: async (payload) => ({ data: await fileManager.listDirectory(payload.path) }),
      filesStat: async (payload) => ({ data: await fileManager.statFile(payload.path) }),
      filesText: async (payload) => ({ data: await fileManager.readText(payload.path) }),
      filesRename: async (payload) => ({ data: await fileManager.renameEntry(payload.path, payload.name) }),
      filesMove: async (payload) => ({ data: await fileManager.moveEntry(payload) }),
      filesThumbnails: async (payload) => ({ data: await thumbnailService.getThumbnails(payload.paths) }),
      filesPrepare: async (payload) => ({ data: await videoPreparer.prepare(payload.path) }),
      filesOpenStream: async (payload) => {
        const { meta, stream } = await fileManager.openStream(payload.path, payload.range, {
          head: payload.head === true,
          download: payload.download === true,
        });
        return { data: meta, stream };
      },
      mouseInput: (payload) => inputController.handle(payload),
      quit: () => quitApp(),
    },
  });

  const info = cloudAgent.getInfo();
  if (!info.configured) {
    console.warn('[lull] Cloud relay is not configured correctly:', info.error);
    return;
  }
  cloudAgent.start();
}

async function makeCloudQr(text) {
  if (cloudQrCache.text === text) return cloudQrCache.dataUrl;
  try {
    const dataUrl = await QRCode.toDataURL(text, {
      errorCorrectionLevel: 'M',
      margin: 1,
      width: 480,
      color: { dark: '#0a0d14', light: '#ffffff' },
    });
    cloudQrCache = { text, dataUrl };
    return dataUrl;
  } catch (error) {
    console.error('[lull] Could not generate cloud QR code:', error.message);
    return null;
  }
}

// ---------------------------------------------------------------------------
// IPC
// ---------------------------------------------------------------------------

function registerIpc() {
  ipcMain.handle('lull:get-state', () => publicState());
  ipcMain.handle('lull:start', (_event, seconds) => startTimer(seconds));
  ipcMain.handle('lull:pause', () => pauseTimer());
  ipcMain.handle('lull:resume', () => resumeTimer());
  ipcMain.handle('lull:cancel', () => cancelTimer());
  ipcMain.handle('lull:extend', (_event, seconds) => extendTimer(seconds));
  ipcMain.handle('lull:wake', () => wakeDisplays());
  ipcMain.handle('lull:displays-off', () => {
    turnDisplaysOff();
    return publicState();
  });

  ipcMain.handle('remote:get-info', async () => {
    let info;
    if (!remoteControl) {
      info = {
        running: false,
        error: 'Phone access is not available.',
        warning: null,
        urls: [],
        baseUrl: '',
        directUrl: '',
        pairCode: '',
        qrDataUrl: null,
      };
    } else {
      if (remoteStartPromise) await remoteStartPromise;
      info = await remoteControl.getInfo();
    }

    const cloud = cloudAgent
      ? cloudAgent.getInfo()
      : { configured: false, connected: false, url: '', error: null };
    const cloudInfo = {
      configured: Boolean(cloud.configured),
      connected: Boolean(cloud.connected),
      url: cloud.url || '',
      error: cloud.error || null,
    };

    if (cloudInfo.configured && cloudInfo.connected && cloudInfo.url && info.pairCode) {
      const code = info.pairCode.replace(/[^A-Za-z0-9]/g, '');
      const pairUrl = `${cloudInfo.url}/?c=${encodeURIComponent(code)}`;
      cloudInfo.pairUrl = pairUrl;
      cloudInfo.qrDataUrl = await makeCloudQr(pairUrl);
    }

    info.cloud = cloudInfo;
    return info;
  });

  ipcMain.handle('clipboard:write', (_event, text) => {
    if (typeof text !== 'string' || text.length > 4096) return false;
    clipboard.writeText(text);
    return true;
  });

  ipcMain.handle('processes:list', async () => {
    try {
      return { ok: true, data: await processManager.listProcesses() };
    } catch (error) {
      return { ok: false, error: error && error.message ? error.message : 'Could not list processes.' };
    }
  });

  ipcMain.handle('processes:detail', async (_event, pid) => {
    try {
      return { ok: true, data: await processManager.getProcessDetail(pid) };
    } catch (error) {
      return { ok: false, error: error && error.message ? error.message : 'Could not load process details.' };
    }
  });

  ipcMain.handle('processes:end', async (_event, pid) => {
    try {
      return { ok: true, data: await processManager.endProcess(pid) };
    } catch (error) {
      return { ok: false, error: error && error.message ? error.message : 'Could not end the process.' };
    }
  });

  ipcMain.on('window:minimize', () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.minimize();
  });
  ipcMain.on('window:hide', () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.hide();
  });
  ipcMain.on('app:quit', quitApp);
}

// ---------------------------------------------------------------------------
// App lifecycle
// ---------------------------------------------------------------------------

function handleResume() {
  // Re-assert the power requests after a manual sleep / wake cycle.
  syncPowerRequests(true);
  if (state.mode === 'running') {
    startTicking();
  } else {
    publish();
  }
}

function init() {
  app.setAppUserModelId('com.lull.sleep');
  Menu.setApplicationMenu(null);

  syncPowerRequests(true);
  appManager = createAppManager({ dataDir: app.getPath('userData'), log: console });
  fileManager = createFileManager({
    knownFolders: {
      home: app.getPath('home'),
      desktop: app.getPath('desktop'),
      documents: app.getPath('documents'),
      downloads: app.getPath('downloads'),
      music: app.getPath('music'),
      pictures: app.getPath('pictures'),
      videos: app.getPath('videos'),
    },
    log: console,
  });

  registerIpc();
  createWindow();
  createTray();
  thumbnailService = createThumbnailService({
    cacheDir: path.join(app.getPath('userData'), 'thumbnails'),
    log: console,
  });
  videoPreparer = createVideoPreparer({
    cacheDir: path.join(app.getPath('userData'), 'transcodes'),
    log: console,
  });
  displayStateMonitor = createDisplayStateMonitor({
    log: console,
    onChange: handleDisplayStateChange,
  });
  displayStateMonitor.start();
  setupRemoteServer();
  setupCloudAgent();

  powerMonitor.on('resume', handleResume);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', showWindow);

  app.whenReady().then(init).catch((error) => {
    console.error('[lull] Failed to start:', error);
    app.quit();
  });
}

app.on('before-quit', () => {
  isQuitting = true;
  stopTicking();
  if (videoPreparer) videoPreparer.stop();
  if (displayStateMonitor) displayStateMonitor.stop();
  inputController.stop();
  if (remoteControl) remoteControl.stop();
  if (cloudAgent) cloudAgent.stop();
});

app.on('will-quit', () => {
  stopBlocker(execBlockerId);
  stopBlocker(displayBlockerId);
  execBlockerId = null;
  displayBlockerId = null;
  if (tray && !tray.isDestroyed()) tray.destroy();
});

// Keep running in the tray even if the window is ever closed/destroyed.
app.on('window-all-closed', () => {});
