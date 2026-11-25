'use strict';
// Sandboxed preload: the ONLY bridge between the UI and the back-end.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('bt', {
  invoke: (channel, payload, token) => ipcRenderer.invoke('bt:invoke', { channel, payload, token }),
  print: (req) => ipcRenderer.invoke('bt:print', req),
  printers: (token) => ipcRenderer.invoke('bt:printers', { token }),
  openFile: (req) => ipcRenderer.invoke('bt:openFile', req),
  saveFile: (req) => ipcRenderer.invoke('bt:saveFile', req),
  savePdf: (req) => ipcRenderer.invoke('bt:savePdf', req),
  relaunch: (token) => ipcRenderer.invoke('bt:relaunch', { token }),
  platform: process.platform,
});
