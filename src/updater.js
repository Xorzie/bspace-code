// Обновления б.space code (13.12, просьба Ильи: автообновления + ручные + через меню приложения).
// Windows (установщик NSIS) и Linux AppImage — сами: electron-updater проверяет latest.yml / latest-linux*.yml на нашем
// сайте (/download/<бренд>/, адрес вшит сборкой — build.js publish), качает в фоне, сверяет SHA-512, ставит при выходе
// или по «Перезапустить». macOS (приложение без подписи Apple — само обновиться не может) и пакет .deb — только
// сообщаем о новой версии и открываем страницу загрузки (версию берём из /api/code/release сайта).
// «Обновлять автоматически» выключили — ничего не качаем сами, только спрашиваем.
'use strict';

const { app, dialog, shell, BrowserWindow } = require('electron');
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

async function ask(message, detail, buttons) {
  const r = await dialog.showMessageBox(win(), { type: 'info', message, detail, buttons, defaultId: 0, cancelId: buttons.length - 1, noLink: true });
  return r.response;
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
        tr(`Сейчас у вас ${app.getVersion()}. Скачать и установить?`, `You have ${app.getVersion()}. Download and install?`),
        [tr('Скачать', 'Download'), tr('Позже', 'Later')]);
      if (r === 0) { set({ status: 'downloading' }); updater.downloadUpdate().catch(e => set({ status: 'error', error: String(e.message || e) })); }
    } else if (manualCheck) {
      manualCheck = false;
      await ask(tr(`Скачиваем версию ${info.version}`, `Downloading version ${info.version}`),
        tr('Когда скачается, предложим перезапустить приложение.', 'We will offer a restart when it is ready.'), ['OK']);
    }
  });
  updater.on('download-progress', (p) => set({ status: 'downloading', percent: Math.round(p.percent || 0) }));
  updater.on('update-downloaded', async (info) => {
    set({ status: 'ready', version: info.version, percent: 100 });
    const r = await ask(tr(`Версия ${info.version} готова`, `Version ${info.version} is ready`),
      tr('Перезапустить приложение и обновиться? Если позже — обновление установится при следующем выходе.',
        'Restart the app to update? If later, the update installs the next time you quit.'),
      [tr('Перезапустить', 'Restart'), tr('Позже', 'Later')]);
    if (r === 0) installNow();
    else updater.autoInstallOnAppQuit = true;      // «Позже» — поставим при выходе, даже если сами не качаем
  });
  updater.on('error', async (e) => {
    set({ status: 'error', error: String((e && e.message) || e).slice(0, 300) });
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
          [tr('Открыть страницу', 'Open the page'), tr('Позже', 'Later')]);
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
    if (manual) await ask(tr(`Скачиваем версию ${st.version}: ${st.percent}%`, `Downloading version ${st.version}: ${st.percent}%`), '', ['OK']);
    return;
  }
  if (st.status === 'ready') { if (manual) installNowAsk(); return; }
  if (!selfUpdating()) return checkBySite(manual);
  manualCheck = manual;
  try { await updater.checkForUpdates(); } catch (e) { /* придёт событием error */ }
}

async function installNowAsk() {
  const r = await ask(tr(`Версия ${st.version} готова`, `Version ${st.version} is ready`), tr('Перезапустить и обновиться?', 'Restart to update?'),
    [tr('Перезапустить', 'Restart'), tr('Позже', 'Later')]);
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
