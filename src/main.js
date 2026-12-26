// б.space code — настольное приложение (Electron) вокруг нашей веб-IDE.
// Бренд (название, сайт, значок, разрешённые адреса) — brand.json рядом с этим файлом (кладёт scripts/build.js
// из brands/<id>.json); в разработке — переменная BRAND (bspace по умолчанию).
// Безопасность: страница сайта не получает доступа к Node (contextIsolation, sandbox); всё, что приложению
// позволено делать на ПК, — только через preload.js (window.bcode) и проверки здесь.
'use strict';

const { app, BrowserWindow, Menu, shell, session, ipcMain, dialog, nativeTheme, systemPreferences } = require('electron');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

function loadBrand() {
  const built = path.join(__dirname, 'brand.json');
  if (fs.existsSync(built)) return JSON.parse(fs.readFileSync(built, 'utf8'));
  const id = process.env.BRAND || 'bspace';
  return JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'brands', `${id}.json`), 'utf8'));
}

const brand = loadBrand();
const SITE = process.env.BCODE_SITE || brand.site;          // для проверки на копии сайта: BCODE_SITE=http://127.0.0.1:8011
const SITE_ORIGIN = new URL(SITE).origin;
const STATE_FILE = () => path.join(app.getPath('userData'), 'window-state.json');

app.setName(brand.productName);
app.userAgentFallback = chromeLikeUA();          // и для всех запросов окон до setUserAgent (капча, вход Яндекса)
if (process.platform === 'win32') app.setAppUserModelId(brand.appId);

// Одна копия приложения: второй запуск (или ссылка bspace://…) отдаётся уже открытому окну
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    const win = mainWin;
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
      const link = argv.find(a => a.startsWith(`${brand.protocol}://`));
      if (link) openDeepLink(win, link);
    }
  });
}
app.setAsDefaultProtocolClient(brand.protocol);

// macOS передаёт ссылку bspace://… не в аргументах запуска, а событием open-url (и до готовности приложения тоже)
let pendingLink = null;
app.on('open-url', (event, link) => {
  event.preventDefault();
  const win = mainWin;
  if (!win) { pendingLink = link; return; }
  if (win.isMinimized()) win.restore();
  win.focus();
  openDeepLink(win, link);
});

function hostAllowed(url) {
  try {
    const u = new URL(url);
    if (u.origin === SITE_ORIGIN) return true;
    if (u.protocol !== 'https:') return false;
    return (brand.allowInApp || []).some(h => u.hostname === h || u.hostname.endsWith('.' + h));
  } catch (e) {
    return false;
  }
}

// 14.12: вход через браузер (капча Cloudflare внутри приложения не проходит). Кнопка «Войти через браузер» на странице
// входа → случайный state (только в памяти) → браузер открывает сайт/app/connect?state=… → человек входит как обычно →
// ссылка bspace://auth?code=…&state=… → сверяем state (чужая ссылка с чужим кодом не пройдёт) → /api/app/exchange
// ставит cookie сессии в окне приложения. Сервер — backend/desktop_app.py.
let loginState = null;
const LOGIN_TTL = 15 * 60 * 1000;

function startBrowserLogin() {
  loginState = { state: crypto.randomBytes(24).toString('base64url'), at: Date.now() };
  shell.openExternal(new URL(`/app/connect?state=${loginState.state}`, SITE).toString());
}

function finishBrowserLogin(win, u) {
  const code = u.searchParams.get('code') || '', state = u.searchParams.get('state') || '';
  const ok = loginState && Date.now() - loginState.at < LOGIN_TTL && state.length === loginState.state.length &&
    crypto.timingSafeEqual(Buffer.from(state), Buffer.from(loginState.state));
  if (!ok || !code) {
    const ru = brand.lang === 'ru';
    dialog.showMessageBox(win, { type: 'warning', message: ru ? 'Ссылка входа устарела' : 'Sign-in link expired',
      detail: ru ? 'Нажмите «Войти через браузер» в приложении ещё раз.' : 'Click “Sign in with browser” in the app again.', buttons: ['OK'] });
    return;
  }
  loginState = null;
  const target = new URL('/api/app/exchange', SITE);
  target.searchParams.set('code', code);
  target.searchParams.set('state', state);
  win.loadURL(target.toString());
}

// bspace://open/ide/12 → https://сайт/ide/12 (только пути нашего сайта); bspace://auth?… — вход через браузер
function openDeepLink(win, link) {
  try {
    const u = new URL(link);
    if (u.host === 'auth') { finishBrowserLogin(win, u); return; }
    const p = (u.host ? '/' + u.host : '') + u.pathname;
    const target = new URL(p.replace(/^\/open/, '') || brand.start, SITE);
    if (target.origin === SITE_ORIGIN) win.loadURL(target.toString());
  } catch (e) { /* неверная ссылка — молчим */ }
}

function chromeLikeUA() {
  const os = process.platform === 'win32' ? 'Windows NT 10.0; Win64; x64'
    : process.platform === 'darwin' ? 'Macintosh; Intel Mac OS X 10_15_7' : 'X11; Linux x86_64';
  const chrome = (process.versions.chrome || '140.0.0.0').split('.')[0] + '.0.0.0';     // как у Chrome: только мажорная версия
  return `Mozilla/5.0 (${os}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chrome} Safari/537.36 ` +
    `bcode/${app.getVersion()} (${brand.id}; ${process.platform}; ${process.arch})`;
}

function readState() {
  try { return JSON.parse(fs.readFileSync(STATE_FILE(), 'utf8')); } catch (e) { return {}; }
}

function saveState(win) {
  try {
    const b = win.getNormalBounds();
    fs.writeFileSync(STATE_FILE(), JSON.stringify({ ...b, maximized: win.isMaximized() }));
  } catch (e) { /* не страшно */ }
}

// 19.12 (0.1.6): на Windows значок окна (он же в панели задач) — с узкими полями, крупнее (scripts/build.js)
function appIcon() {
  const win = path.join(__dirname, 'icon-win.png');
  return process.platform === 'win32' && fs.existsSync(win) ? win : path.join(__dirname, 'icon.png');
}

let mainWin = null;                                // окно сайта (кроме него бывают окна обновления и кружок Live)
function createWindow() {
  const st = readState();
  const win = mainWin = new BrowserWindow({
    width: st.width || 1400, height: st.height || 900, x: st.x, y: st.y, minWidth: 760, minHeight: 500,
    title: brand.productName, backgroundColor: brand.background, show: false,
    icon: appIcon(),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      partition: `persist:${brand.id}`,       // вход на сайт сохраняется между запусками
      contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false,
      // 0.1.7: свёрнутое окно не «засыпает» — таймеры IDE (опрос подключения, автодополнение) работают как обычно
      backgroundThrottling: false,
    },
  });
  if (st.maximized) win.maximize();
  // Название окна — всегда «б.space code», а не заголовок страницы сайта (просьба Ильи 13.12)
  win.on('page-title-updated', (e) => e.preventDefault());
  win.once('ready-to-show', () => win.show());
  ['resize', 'move', 'close'].forEach(ev => win.on(ev, () => saveState(win)));

  const wc = win.webContents;
  // Сайт узнаёт, что он внутри приложения (по User-Agent): «Открыть папку на компьютере» и т.п.
  // 13.12: из строки Electron убираем «Electron/x» и название приложения («б.space code/x» — не латиница и пробел, такой
  // заголовок недопустим): капча Cloudflare на нём долго думала и писала «Сбой проверки». Остаётся обычный Chrome + метка
  wc.setUserAgent(chromeLikeUA());

  // Внутри приложения — только наш сайт и вход / оплата из brand.allowInApp; остальное — в обычном браузере
  wc.on('will-navigate', (event, url) => {
    if (!hostAllowed(url)) {
      event.preventDefault();
      if (/^https?:/.test(url)) shell.openExternal(url);
    }
  });
  wc.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  // 19.12 (0.1.7): Ctrl+= увеличивает, как Ctrl++ (Ctrl+Shift+=) — роль zoomIn ловит только «+»
  wc.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || input.alt || input.shift || !(input.control || input.meta)) return;
    if (input.key === '=' || input.code === 'Equal' || input.code === 'NumpadAdd') {
      event.preventDefault();
      wc.setZoomLevel(Math.min(wc.getZoomLevel() + 0.5, 9));
    }
  });
  // 20.12 (0.1.8): Windows завершает работу (в т.ч. кнопкой питания) — просим страницу сразу сохранить копии
  // несохранённых вкладок (backups.js). Страница отвечает синхронно (bcode:bk-flush-sync), пока окно ещё живо.
  const flushBackups = () => { try { wc.send('bcode:bk-flush'); } catch (e) { /* уже закрыто */ } };
  win.on('query-session-end', flushBackups);
  win.on('session-end', flushBackups);
  // Нет связи — своя страница с кнопкой «Повторить»
  wc.on('did-fail-load', (_e, code, desc, url, isMain) => {
    if (isMain && code !== -3) win.loadFile(path.join(__dirname, 'offline.html'), { query: { url: url || SITE, desc } });
  });

  const link = pendingLink || process.argv.find(a => a.startsWith(`${brand.protocol}://`));
  pendingLink = null;
  if (link) openDeepLink(win, link);
  else win.loadURL(new URL(brand.start, SITE).toString());
  return win;
}

function setupSession() {
  const ses = session.fromPartition(`persist:${brand.id}`);
  // Разрешения страницам: буфер обмена, уведомления и микрофон (0.1.13, голосовой ввод) — только нашему сайту; камера, геолокация и т.п. — нет
  ses.setPermissionRequestHandler(async (wc, permission, callback, details) => {
    const from = details.requestingUrl || '', ours = URL.canParse(from) && new URL(from).origin === SITE_ORIGIN, types = details.mediaTypes || [];
    if (permission === 'media') {
      if (!ours || !types.length || types.some(x => x !== 'audio')) return callback(false);
      return callback(process.platform !== 'darwin' || await systemPreferences.askForMediaAccess('microphone').catch(() => false));
    }
    callback(ours && ['clipboard-read', 'clipboard-sanitized-write', 'notifications', 'fullscreen'].includes(permission));
  });
}

const updater = require('./updater');

function setupMenu() {
  const ru = brand.lang === 'ru';
  const u = updater.state();
  // 13.12: обновления — «Справка» → «Проверить обновления…» и галочка «Обновлять автоматически» (updater.js)
  const upd = [
    { label: u.status === 'ready' ? (ru ? `Перезапустить и обновить до ${u.available}` : `Restart to update to ${u.available}`)
        : u.status === 'downloading' ? (ru ? `Скачивается обновление… ${u.percent}%` : `Downloading update… ${u.percent}%`)
        : (ru ? 'Проверить обновления…' : 'Check for Updates…'),
      click: () => (u.status === 'ready' ? updater.installNow() : updater.check(true)) },
    { label: ru ? 'Обновлять автоматически' : 'Update Automatically', type: 'checkbox', checked: u.auto, visible: u.self,
      click: (item) => updater.setAuto(item.checked) },
  ];
  const help = { label: ru ? 'Справка' : 'Help', submenu: [
    ...upd, { type: 'separator' },
    { label: ru ? 'Страница б.space code' : 'б.space code page', click: () => shell.openExternal(new URL('/code', SITE).toString()) },
    { label: ru ? 'О программе' : 'About', click: () => dialog.showMessageBox({ type: 'info', message: brand.productName,
        detail: `${ru ? 'Версия' : 'Version'} ${app.getVersion()}\n${process.platform} ${process.arch}\nElectron ${process.versions.electron}`, buttons: ['OK'] }) },
  ] };
  const template = [
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
    { label: ru ? 'Правка' : 'Edit', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
    { label: ru ? 'Вид' : 'View', submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }] },
    { label: ru ? 'Окно' : 'Window', submenu: [{ role: 'minimize' }, { role: 'close' }] },
    help,
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// --- Мост для страницы (preload.js → window.bcode). Каждый вызов проверяет, что его делает НАШ сайт. ---
function fromSite(event) {
  try { return new URL(event.senderFrame.url).origin === SITE_ORIGIN; } catch (e) { return false; }
}

ipcMain.handle('bcode:info', (event) => fromSite(event) ? {
  version: app.getVersion(), brand: brand.id, platform: process.platform, arch: process.arch,
  dark: nativeTheme.shouldUseDarkColors,
} : null);

// Выбор папки на компьютере (этап 2: локальная разработка — папка передаётся мосту local-agent.js)
ipcMain.handle('bcode:pick-folder', async (event) => {
  if (!fromSite(event)) return null;
  const r = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), { properties: ['openDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});

ipcMain.handle('bcode:login-browser', (event) => { if (fromSite(event)) startBrowserLogin(); return true; });

ipcMain.handle('bcode:open-external', (event, url) => {
  if (fromSite(event) && /^https:\/\//.test(String(url))) shell.openExternal(String(url));
});

// «Мой компьютер» — локальная разработка (local-agent.js): приложение — «сервер» для IDE сайта в выбранной папке
const localAgent = require('./local-agent');
ipcMain.handle('bcode:la-state', (event) => fromSite(event) ? localAgent.state() : null);
// Выбрать папку проекта (диалог системы). sid — сменить папку уже подключённого компьютера.
ipcMain.handle('bcode:la-pick', async (event, sid) => {
  if (!fromSite(event)) return null;
  const r = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), {
    properties: ['openDirectory', 'createDirectory'], title: brand.lang === 'ru' ? 'Папка проекта' : 'Project folder' });
  if (r.canceled || !r.filePaths[0]) return null;
  if (sid) return localAgent.setFolder(sid, r.filePaths[0]) ? { folder: path.basename(r.filePaths[0]), path: r.filePaths[0] } : null;
  return { folder: path.basename(r.filePaths[0]), path: r.filePaths[0] };
});
ipcMain.handle('bcode:la-add', (event, o) => fromSite(event) && o && typeof o === 'object' ? localAgent.add({
  sid: o.sid, token: String(o.token || ''), folder: String(o.folder || ''),
  // адрес веб-сокета — только нашего сайта (страница не может направить ключ на чужой сервер)
  wsUrl: (() => { try { const u = new URL(String(o.wsUrl)); return u.host === new URL(SITE).host ? u.toString() : ''; } catch (e) { return ''; } })(),
}) : false);
ipcMain.handle('bcode:la-remove', (event, sid) => fromSite(event) ? localAgent.remove(sid) : false);
// 0.1.7: терминалы «Моего компьютера» напрямую (без сервера) — вывод приходит событием bcode:lt
ipcMain.handle('bcode:lt-open', async (event, o) => {
  if (!fromSite(event) || !o || typeof o !== 'object') return { error: 'denied' };
  try { return await localAgent.directOpen(event.sender, o); } catch (e) { return { error: String(e.message || e), code: e.code || '' }; }
});
// 0.1.8: дерево и открытие файлов «Моего компьютера» напрямую (только чтение)
ipcMain.handle('bcode:la-op', async (event, o) => {
  if (!fromSite(event) || !o || typeof o !== 'object') return { error: 'denied' };
  try { return { ok: true, ...(await localAgent.directOp(o)) }; } catch (e) { return { error: String(e.message || e), code: e.code || '' }; }
});
ipcMain.on('bcode:lt-in', (event, tid, d) => { if (fromSite(event)) localAgent.directInput(tid, d); });
ipcMain.on('bcode:lt-resize', (event, tid, cols, rows) => { if (fromSite(event)) localAgent.directResize(tid, cols, rows); });
ipcMain.on('bcode:lt-close', (event, tid) => { if (fromSite(event)) localAgent.directClose(tid); });

// Локальное автодополнение (local-complete.js): модель на компьютере человека, код никуда не уходит
const localComplete = require('./local-complete');
ipcMain.handle('bcode:lc-state', (event) => fromSite(event) ? localComplete.state() : null);
ipcMain.handle('bcode:lc-install', (event, modelId) => {
  if (!fromSite(event)) return null;
  localComplete.install(typeof modelId === 'string' ? modelId : null).catch(() => { /* ошибка — в state().error */ });
  return true;
});
ipcMain.handle('bcode:lc-cancel', (event) => { if (fromSite(event)) localComplete.cancel(); });
ipcMain.handle('bcode:lc-set', (event, o) => fromSite(event) && o && typeof o === 'object'
  ? localComplete.setOptions({ enabled: o.enabled, model: typeof o.model === 'string' ? o.model : undefined }) : null);
ipcMain.handle('bcode:lc-remove', (event) => fromSite(event) ? localComplete.remove() : null);
ipcMain.handle('bcode:lc-complete', (event, req) => fromSite(event) && req && typeof req === 'object'
  ? localComplete.complete(req).catch(e => ({ text: '', error: String(e.message || e) })) : { text: '' });

// 25.12 (0.1.12): Live-агент — голос и экран (live/index.js). Окно сайта только включает, выключает и настраивает его
const live = require('./live');
const liveCall = (name, fn) => ipcMain.handle(`bcode:live-${name}`, async (event, o) => {
  if (!fromSite(event)) return null;
  try { return await fn(o); } catch (e) { return { error: String(e.message || e) }; }
});
liveCall('state', () => live.state());
liveCall('install', () => { live.install(); return true; });
liveCall('cancel', () => live.cancel());
liveCall('start', () => live.start());
liveCall('stop', () => live.stop());
liveCall('set', (o) => live.set(o && typeof o === 'object' ? o : {}));
liveCall('remove', () => live.remove());

// 20.12 (0.1.8): резервные копии несохранённых файлов IDE (backups.js)
const backups = require('./backups');
ipcMain.handle('bcode:bk-put', (event, x) => fromSite(event) ? backups.apply(x) : false);
ipcMain.handle('bcode:bk-list', (event, q) => fromSite(event) ? backups.list(q) : []);
// синхронно — из beforeunload и при завершении работы Windows (асинхронный ответ страница уже не дождётся)
ipcMain.on('bcode:bk-flush-sync', (event, list) => { event.returnValue = fromSite(event) ? backups.applyMany(list) : 0; });

// Обновления для IDE (пункт «Справка» → «Обновления приложения»): состояние, проверка, автообновление вкл / выкл
ipcMain.handle('bcode:update-state', (event) => fromSite(event) ? updater.state() : null);
ipcMain.handle('bcode:update-check', (event) => { if (fromSite(event)) updater.check(true); });
ipcMain.handle('bcode:update-auto', (event, on) => { if (fromSite(event)) updater.setAuto(!!on); return updater.state(); });

let menuTimer = null;
app.whenReady().then(() => {
  backups.init(app.getPath('userData'));
  // macOS / Linux: система выключается — та же просьба сохранить копии (на Windows — session-end у окна)
  try {
    require('electron').powerMonitor.on('shutdown', () => {
      for (const w of BrowserWindow.getAllWindows()) { try { w.webContents.send('bcode:bk-flush'); } catch (e) { /* закрыто */ } }
    });
  } catch (e) { /* нет powerMonitor */ }
  localComplete.init(process.env.BCODE_DL_SITE || brand.site);
  // состояние «Моего компьютера» меняется (подключился / отключился) — сообщаем открытым окнам сайта
  localAgent.init(app.getVersion(), () => {
    for (const w of BrowserWindow.getAllWindows()) { try { w.webContents.send('bcode:la-changed'); } catch (e) { /* закрыто */ } }
  });
  live.init({ brand, site: SITE, download: process.env.BCODE_DL_SITE || brand.site, mainWindow: () => mainWin && !mainWin.isDestroyed() ? mainWin : null,
    changed: () => { if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('bcode:live-changed'); } });
  // меню перестраиваем при смене состояния обновлений (не чаще раза в секунду — проценты загрузки)
  updater.init(brand.site, brand.lang === 'ru', () => { if (!menuTimer) menuTimer = setTimeout(() => { menuTimer = null; setupMenu(); }, 1000); });
  setupSession();
  setupMenu();
  createWindow();
  app.on('activate', () => { if (!mainWin || mainWin.isDestroyed()) createWindow(); });
});

// закрыли главное окно — кружок Live без него не остаётся (иначе приложение не закрылось бы)
app.on('browser-window-created', (_e, w) => w.on('closed', () => { if (w === mainWin) { mainWin = null; live.stop(); } }));
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('before-quit', () => { try { localAgent.shutdown(); } catch (e) { /* уже */ } });
