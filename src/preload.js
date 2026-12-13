// Мост между страницей сайта и приложением. Страница видит только window.bcode — без доступа к Node и файлам.
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('bcode', {
  info: () => ipcRenderer.invoke('bcode:info'),
  pickFolder: () => ipcRenderer.invoke('bcode:pick-folder'),
  openExternal: (url) => ipcRenderer.invoke('bcode:open-external', url),
});
