'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('live', { send: (m) => ipcRenderer.send('live', m), on: (cb) => ipcRenderer.on('live', (_e, m) => cb(m)) });
