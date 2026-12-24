'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('lull', {
  getState: () => ipcRenderer.invoke('lull:get-state'),
  start: (seconds) => ipcRenderer.invoke('lull:start', seconds),
  pause: () => ipcRenderer.invoke('lull:pause'),
  resume: () => ipcRenderer.invoke('lull:resume'),
  cancel: () => ipcRenderer.invoke('lull:cancel'),
  extend: (seconds) => ipcRenderer.invoke('lull:extend', seconds),
  displaysOff: () => ipcRenderer.invoke('lull:displays-off'),
  wake: () => ipcRenderer.invoke('lull:wake'),
  getRemoteInfo: () => ipcRenderer.invoke('remote:get-info'),
  copyText: (text) => ipcRenderer.invoke('clipboard:write', text),
  listProcesses: () => ipcRenderer.invoke('processes:list'),
  getProcessDetail: (pid) => ipcRenderer.invoke('processes:detail', pid),
  endProcess: (pid) => ipcRenderer.invoke('processes:end', pid),
  minimize: () => ipcRenderer.send('window:minimize'),
  hide: () => ipcRenderer.send('window:hide'),
  quit: () => ipcRenderer.send('app:quit'),
  onState: (callback) => {
    ipcRenderer.on('lull:state', (_event, state) => callback(state));
  },
});
