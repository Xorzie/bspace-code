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
  // «Мой компьютер» — локальная разработка (local-agent.js): IDE сайта работает с папкой на этом компьютере
  localAgent: {
    state: () => ipcRenderer.invoke('bcode:la-state'),
    pickFolder: (sid) => ipcRenderer.invoke('bcode:la-pick', sid || null),
    add: (o) => ipcRenderer.invoke('bcode:la-add', o),
    remove: (sid) => ipcRenderer.invoke('bcode:la-remove', sid),
    onChange: (cb) => { if (typeof cb === 'function') ipcRenderer.on('bcode:la-changed', () => cb()); },
    // 0.1.7: терминал прямо на этом компьютере (без сервера): open → {tid} | {error}; вывод — onTerm({op, tid, d})
    // 0.1.8: list / read / stat в папке проекта напрямую → {ok, …} | {error, code}
    op: (o) => ipcRenderer.invoke('bcode:la-op', o),
    termOpen: (o) => ipcRenderer.invoke('bcode:lt-open', o),
    termInput: (tid, d) => ipcRenderer.send('bcode:lt-in', tid, d),
    termResize: (tid, cols, rows) => ipcRenderer.send('bcode:lt-resize', tid, cols, rows),
    termClose: (tid) => ipcRenderer.send('bcode:lt-close', tid),
    onTerm: (cb) => { if (typeof cb === 'function') ipcRenderer.on('bcode:lt', (_e, txt) => { try { cb(JSON.parse(txt)); } catch (e) { /* не JSON */ } }); },
  },
  // 20.12 (0.1.8): резервные копии несохранённых файлов IDE (backups.js) — как «hot exit» в VS Code
  backups: {
    put: (e) => ipcRenderer.invoke('bcode:bk-put', e),
    list: (q) => ipcRenderer.invoke('bcode:bk-list', q),
    flushSync: (list) => ipcRenderer.sendSync('bcode:bk-flush-sync', list),
    onFlush: (cb) => { if (typeof cb === 'function') ipcRenderer.on('bcode:bk-flush', () => cb()); },
  },
  // 25.12 (0.1.12): Live-агент — голос и экран (live/)
  live: {
    state: () => ipcRenderer.invoke('bcode:live-state'),
    install: () => ipcRenderer.invoke('bcode:live-install'),
    cancel: () => ipcRenderer.invoke('bcode:live-cancel'),
    start: () => ipcRenderer.invoke('bcode:live-start'),
    stop: () => ipcRenderer.invoke('bcode:live-stop'),
    set: (o) => ipcRenderer.invoke('bcode:live-set', o),
    remove: () => ipcRenderer.invoke('bcode:live-remove'),
    onChange: (cb) => { if (typeof cb === 'function') ipcRenderer.on('bcode:live-changed', () => cb()); },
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
