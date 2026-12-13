// Мост между страницей сайта и приложением. Страница видит только window.bcode — без доступа к Node и файлам.
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('bcode', {
  info: () => ipcRenderer.invoke('bcode:info'),
  pickFolder: () => ipcRenderer.invoke('bcode:pick-folder'),
  openExternal: (url) => ipcRenderer.invoke('bcode:open-external', url),
  // Локальное автодополнение кода (модель на этом компьютере, local-complete.js)
  localComplete: {
    state: () => ipcRenderer.invoke('bcode:lc-state'),
    install: (model) => ipcRenderer.invoke('bcode:lc-install', model),
    cancel: () => ipcRenderer.invoke('bcode:lc-cancel'),
    set: (o) => ipcRenderer.invoke('bcode:lc-set', o),
    remove: () => ipcRenderer.invoke('bcode:lc-remove'),
    complete: (req) => ipcRenderer.invoke('bcode:lc-complete', req),
  },
});
