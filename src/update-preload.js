// Мост окна обновлений (update.html): только получить данные и ответить кнопкой. Без Node и без доступа к сайту.
'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('upd', {
  onData: (cb) => ipcRenderer.on('upd:data', (_e, d) => cb(d)),
  onProgress: (cb) => ipcRenderer.on('upd:progress', (_e, p) => cb(p)),
  choose: (i) => ipcRenderer.send('upd:choose', i),
  height: (h) => ipcRenderer.send('upd:height', h),
});
