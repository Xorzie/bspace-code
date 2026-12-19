// Обновления б.space code (13.12, просьба Ильи: автообновления + ручные + через меню приложения).
// Windows (установщик NSIS) и Linux AppImage — сами: electron-updater проверяет latest.yml / latest-linux*.yml на нашем
// сайте (/download/<бренд>/, адрес вшит сборкой — build.js publish), качает в фоне, сверяет SHA-512, ставит при выходе
// или по «Перезапустить». macOS (приложение без подписи Apple — само обновиться не может) и пакет .deb — только
// сообщаем о новой версии и открываем страницу загрузки (версию берём из /api/code/release сайта).
// «Обновлять автоматически» выключили — ничего не качаем сами, только спрашиваем.
'use strict';

const { app, shell, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');

const CHECK_EVERY_MS = 4 * 60 * 60 * 1000;
const FIRST_CHECK_MS = 15 * 1000;

let SITE = '', RU = true, onChange = () => {};
let updater = null;
const st = { auto: true, status: 'idle', version: null, percent: 0, error: null, asked: null };
let manualCheck = false;

const cfgFile = () => path.join(app.getPath('userData'), 'update.json');
function loadCfg() { try { Object.assign(st, { auto: JSON.parse(fs.readFileSync(cfgFile(), 'utf8')).auto !== false }); } catch (e) { /* по умолчанию — сами */ } }
function saveCfg() { try { fs.writeFileSync(cfgFile(), JSON.stringify({ auto: st.auto })); } catch (e) { /* не страшно */ } }

// Может ли приложение обновиться само: Windows-установщик или AppImage (и только собранное приложение, не «npm start»)
function selfUpdating() {
  if (!app.isPackaged || !updater) return false;
  return process.platform === 'win32' || (process.platform === 'linux' && !!process.env.APPIMAGE);
}

function win() { return BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0] || null; }
function tr(ru, en) { return RU ? ru : en; }
function newer(a, b) {             // a > b (x.y.z)
  const pa = String(a || '0').split('.').map(Number), pb = String(b || '0').split('.').map(Number);
  for (let i = 0; i < 3; i++) { if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0); }
  return false;
}
function set(s) { Object.assign(st, s); onChange(); }

// 14.12: своё окно (update.html) вместо системного MessageBox — значок, версия, «что нового», полоса загрузки.
// ask() ждёт кнопку (Esc / закрытие = последняя кнопка). progress: true — окно ещё и показывает загрузку.
const dialogs = new Map();            // webContents.id → { resolve, w, last, progress }
let progressDlg = null;

// 19.12 (0.1.6): extra.dim — главное окно затемняется (своё прозрачное окно поверх него, dim.html), окно вопроса — по центру
// главного; клик по затемнению = последняя кнопка («Позже»). Само не закрывается: ни по таймеру, ни при сворачивании —
// дочерние окна Windows сворачиваются и разворачиваются вместе с главным.
const PREFS = () => ({ preload: path.join(__dirname, 'update-preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false });

function mainWin() {
  return BrowserWindow.getAllWindows().find(x => !x.isDestroyed() && !x.getParentWindow() && !dialogsByWin(x)) || null;
}
function dialogsByWin(x) {
  for (const d of dialogs.values()) if (d.w === x || d.dim === x) return d;
  return null;
}
function centerOn(d) {
  if (!d.dim || d.w.isDestroyed() || !d.owner || d.owner.isDestroyed()) return;
  const pb = d.owner.getBounds(), [cw, ch] = d.w.getSize();
  d.w.setPosition(Math.round(pb.x + (pb.width - cw) / 2), Math.round(pb.y + (pb.height - ch) / 2));
}

function ask(message, detail, buttons, extra = {}) {
  return new Promise((resolve) => {
    const parent = extra.dim ? (mainWin() || win()) : win();
    let dim = null;
    if (extra.dim && parent && !parent.isDestroyed()) {
      dim = new BrowserWindow({
        ...parent.getBounds(), parent, frame: false, transparent: true, backgroundColor: '#00000000', resizable: false, movable: false,
        minimizable: false, maximizable: false, fullscreenable: false, skipTaskbar: true, hasShadow: false, show: false,
        title: app.getName(), webPreferences: PREFS(),
      });
      dim.loadFile(path.join(__dirname, 'dim.html'));
      dim.webContents.on('will-navigate', (e) => e.preventDefault());
      dim.once('ready-to-show', () => { if (!dim.isDestroyed()) dim.showInactive(); });
    }
    const w = new BrowserWindow({
      width: 460, height: 200, useContentSize: true, frame: false, resizable: false, minimizable: false, maximizable: false,
      fullscreenable: false, skipTaskbar: !!parent, parent: dim || parent || undefined, modal: !!parent && !dim, show: false,
      backgroundColor: '#121214', title: app.getName(), icon: path.join(__dirname, 'icon.png'), webPreferences: PREFS(),
    });
    const id = w.webContents.id;
    const d = { resolve, w, dim, owner: dim ? parent : null, last: buttons.length - 1, progress: !!extra.progress };
    dialogs.set(id, d);
    if (dim) {
      dialogs.set(dim.webContents.id, d);
      const follow = () => {
        if (dim.isDestroyed() || parent.isDestroyed()) return;
        dim.setBounds(parent.getBounds());
        centerOn(d);
      };
      const back = () => { if (!w.isDestroyed() && w.isVisible()) w.focus(); };     // развернули — окно вопроса снова впереди
      parent.on('move', follow); parent.on('resize', follow); parent.on('maximize', follow); parent.on('unmaximize', follow);
      parent.on('restore', back);
      d.unfollow = () => {
        for (const ev of ['move', 'resize', 'maximize', 'unmaximize']) parent.removeListener(ev, follow);
        parent.removeListener('restore', back);
      };
    }
    if (d.progress) progressDlg = d;
    w.webContents.on('will-navigate', (e) => e.preventDefault());
    w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    w.loadFile(path.join(__dirname, 'update.html'));
    w.webContents.once('did-finish-load', () => w.webContents.send('upd:data', {
      message, detail, buttons, ru: RU, progress: d.progress, notes: extra.notes || '',
      sub: extra.sub || `${app.getName()} · ${tr('сейчас', 'current')} ${app.getVersion()}`,
    }));
    if (d.progress) w.webContents.once('did-finish-load', () => w.webContents.send('upd:progress', { percent: st.percent, text: `${st.percent}%` }));
    w.on('closed', () => {
      if (progressDlg === d) progressDlg = null;
      const open = dialogs.has(id);
      forget(d);
      if (open) resolve(d.last);
    });
  });
}

// убрать окно вопроса из списка (и его затемнение)
function forget(d) {
  for (const [k, v] of dialogs) if (v === d) dialogs.delete(k);
  if (d.unfollow) { d.unfollow(); d.unfollow = null; }
  if (d.dim && !d.dim.isDestroyed()) d.dim.close();
}

ipcMain.on('upd:choose', (e, i) => {
  const d = dialogs.get(e.sender.id);
  if (!d) return;
  forget(d);
  d.resolve(Math.max(0, Math.min(d.last, Number(i) || 0)));
  if (!d.w.isDestroyed()) d.w.close();
});
ipcMain.on('upd:height', (e, h) => {
  const d = dialogs.get(e.sender.id);
  if (!d || d.w.isDestroyed() || e.sender.id !== d.w.webContents.id) return;
  d.w.setContentSize(460, Math.max(140, Math.min(520, Number(h) || 200)));
  centerOn(d);
  if (!d.w.isVisible()) d.w.show();
});

function closeProgress() {
  const d = progressDlg;
  progressDlg = null;
  if (d && !d.w.isDestroyed()) { forget(d); d.w.close(); }
}

function showProgress(version) {
  if (progressDlg) return;
  ask(tr(`Скачиваем версию ${version}`, `Downloading version ${version}`),
    tr('Можно работать дальше — когда скачается, предложим перезапустить.', 'Keep working — we will offer a restart when it is ready.'),
    [tr('Скрыть', 'Hide')], { progress: true, notes: notesCache.v === version ? notesCache.text : '' });
}

// «Что нового» — описание релиза (GitHub) через сайт: /api/code/release → notes
const notesCache = { v: null, text: '' };
async function fetchNotes(version) {
  if (notesCache.v === version) return notesCache.text;
  try {
    const r = await fetch(new URL('/api/code/release', SITE), { cache: 'no-store' });
    const d = r.ok ? await r.json() : {};
    if (d.version === version) Object.assign(notesCache, { v: version, text: String(d.notes || '').trim().slice(0, 3000) });
  } catch (e) { /* без заметок */ }
  return notesCache.v === version ? notesCache.text : '';
}

function setupUpdater() {
  try { ({ autoUpdater: updater } = require('electron-updater')); } catch (e) { updater = null; return; }
  updater.logger = null;
  updater.autoDownload = st.auto;
  updater.autoInstallOnAppQuit = st.auto;
  updater.on('checking-for-update', () => set({ status: 'checking', error: null }));
  updater.on('update-not-available', async () => {
    set({ status: 'none' });
    if (manualCheck) { manualCheck = false; await ask(tr('У вас последняя версия', 'You are up to date'), `${app.getName()} ${app.getVersion()}`, ['OK']); }
  });
  updater.on('update-available', async (info) => {
    set({ status: st.auto ? 'downloading' : 'available', version: info.version, percent: 0 });
    // сами не качаем (выключено «Обновлять автоматически») — спрашиваем: при ручной проверке всегда, иначе раз на версию
    if (!st.auto && (manualCheck || st.asked !== info.version)) {
      manualCheck = false;
      st.asked = info.version;
      const r = await ask(tr(`Доступна версия ${info.version}`, `Version ${info.version} is available`),
        tr('Скачать и установить?', 'Download and install?'),
        [tr('Скачать', 'Download'), tr('Позже', 'Later')], { notes: await fetchNotes(info.version) });
      if (r === 0) {
        set({ status: 'downloading' });
        showProgress(info.version);
        updater.downloadUpdate().catch(e => set({ status: 'error', error: String(e.message || e) }));
      }
    } else if (manualCheck) {
      manualCheck = false;
      await fetchNotes(info.version);
      showProgress(info.version);
    }
  });
  updater.on('download-progress', (p) => {
    set({ status: 'downloading', percent: Math.round(p.percent || 0) });
    const d = progressDlg;
    if (d && !d.w.isDestroyed()) {
      const mb = (n) => (n / 1048576).toFixed(1);
      d.w.webContents.send('upd:progress', { percent: p.percent,
        text: `${Math.round(p.percent || 0)}% · ${mb(p.transferred || 0)} / ${mb(p.total || 0)} ${tr('МБ', 'MB')}` +
          (p.bytesPerSecond ? ` · ${mb(p.bytesPerSecond)} ${tr('МБ/с', 'MB/s')}` : '') });
    }
  });
  updater.on('update-downloaded', async (info) => {
    set({ status: 'ready', version: info.version, percent: 100 });
    closeProgress();
    const r = await ask(tr(`Версия ${info.version} готова`, `Version ${info.version} is ready`),
      tr('Перезапустить приложение и обновиться? Если позже — обновление установится при следующем выходе.',
        'Restart the app to update? If later, the update installs the next time you quit.'),
      [tr('Перезапустить', 'Restart'), tr('Позже', 'Later')], { notes: await fetchNotes(info.version), dim: true });
    if (r === 0) installNow();
    else updater.autoInstallOnAppQuit = true;      // «Позже» — поставим при выходе, даже если сами не качаем
  });
  updater.on('error', async (e) => {
    set({ status: 'error', error: String((e && e.message) || e).slice(0, 300) });
    closeProgress();
    if (manualCheck) { manualCheck = false; await ask(tr('Не получилось проверить обновления', 'Could not check for updates'), st.error, ['OK']); }
  });
}

// macOS / .deb / разработка: версию узнаём у сайта, качать — со страницы /code
async function checkBySite(manual) {
  set({ status: 'checking', error: null });
  try {
    const r = await fetch(new URL('/api/code/release', SITE), { cache: 'no-store' });
    const d = r.ok ? await r.json() : {};
    if (d.version && newer(d.version, app.getVersion())) {
      set({ status: 'available', version: d.version });
      if (manual || st.asked !== d.version) {
        st.asked = d.version;
        const k = await ask(tr(`Доступна версия ${d.version}`, `Version ${d.version} is available`),
          tr(`Сейчас у вас ${app.getVersion()}. Откроем страницу загрузки — скачайте и установите поверх.`,
            `You have ${app.getVersion()}. We will open the download page — install it over this one.`),
          [tr('Открыть страницу', 'Open the page'), tr('Позже', 'Later')], { notes: String(d.notes || '').trim().slice(0, 3000) });
        if (k === 0) shell.openExternal(new URL('/code', SITE).toString());
      }
    } else {
      set({ status: 'none' });
      if (manual) await ask(tr('У вас последняя версия', 'You are up to date'), `${app.getName()} ${app.getVersion()}`, ['OK']);
    }
  } catch (e) {
    set({ status: 'error', error: String(e.message || e) });
    if (manual) await ask(tr('Не получилось проверить обновления', 'Could not check for updates'), st.error, ['OK']);
  }
}

async function check(manual = false) {
  if (st.status === 'downloading') {
    if (manual) showProgress(st.version);
    return;
  }
  if (st.status === 'ready') { if (manual) installNowAsk(); return; }
  if (!selfUpdating()) return checkBySite(manual);
  manualCheck = manual;
  try { await updater.checkForUpdates(); } catch (e) { /* придёт событием error */ }
}

async function installNowAsk() {
  const r = await ask(tr(`Версия ${st.version} готова`, `Version ${st.version} is ready`), tr('Перезапустить и обновиться?', 'Restart to update?'),
    [tr('Перезапустить', 'Restart'), tr('Позже', 'Later')], { dim: true });
  if (r === 0) installNow();
}

function installNow() {
  if (!updater || st.status !== 'ready') return;
  setImmediate(() => updater.quitAndInstall(false, true));     // окно установщика видно, после — запуск приложения
}

function setAuto(on) {
  st.auto = !!on;
  saveCfg();
  if (updater) { updater.autoDownload = st.auto; updater.autoInstallOnAppQuit = st.auto; }
  onChange();
  if (st.auto) check(false);
}

function state() {
  return { version: app.getVersion(), auto: st.auto, status: st.status, available: st.version, percent: st.percent,
           error: st.error, self: selfUpdating() };
}

function init(site, ru, changed) {
  SITE = site; RU = ru; onChange = changed || (() => {});
  loadCfg();
  setupUpdater();
  setTimeout(() => check(false), FIRST_CHECK_MS);
  setInterval(() => check(false), CHECK_EVERY_MS);
}

module.exports = { init, check, setAuto, state, installNow };
