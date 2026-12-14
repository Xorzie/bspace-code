// Мост между страницей сайта и приложением. Страница видит только window.bcode — без доступа к Node и файлам.
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('bcode', {
  info: () => ipcRenderer.invoke('bcode:info'),
  pickFolder: () => ipcRenderer.invoke('bcode:pick-folder'),
  openExternal: (url) => ipcRenderer.invoke('bcode:open-external', url),
  // Вход через обычный браузер (капча внутри приложения не проходит): сайт → bspace://auth → окно приложения
  loginViaBrowser: () => ipcRenderer.invoke('bcode:login-browser'),
  // Обновления приложения (updater.js): state() — версия, есть ли новая, %; check() — проверить с окном; auto(on)
  updates: {
    state: () => ipcRenderer.invoke('bcode:update-state'),
    check: () => ipcRenderer.invoke('bcode:update-check'),
    auto: (on) => ipcRenderer.invoke('bcode:update-auto', on),
  },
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
