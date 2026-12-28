// Live-агент: часть приложения — загрузка моделей, окно с кружком, процесс слуха и голоса, связь с сайтом.
// Звук не покидает компьютер никогда. «Экономно»: на сайт уходит текст разговора и те кадры, которые модель попросила (talk.js →
// /api/live/turn). «Быстро» (выбор и согласие человека): кадры уходят на сайт без остановки и лежат там в памяти (FastUp).
'use strict';

const { app, BrowserWindow, desktopCapturer, globalShortcut, ipcMain, nativeImage, screen, session, shell, systemPreferences, utilityProcess } = require('electron');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { download, extract } = require('../local-complete');
const { Control } = require('./control');
const { Frames } = require('./frames');
const { noPics } = require('./helper');
const { Input } = require('./input');
const { Mine, parse } = require('./mine');
const { Talk } = require('./talk');
const { Talks } = require('./talks');

const W = 400, H = 620;                       // окно с запасом под панель; пустые места прозрачны и пропускают клики
const VOICES = ['gemini-lite', 'gemini', 'inworld', 'eleven', 'qwen', 'pc'];      // pc — голос на компьютере, бесплатно
const DEFAULTS = { voice: true, speaker: 'gemini-lite', sid: 6, speed: 1.05, pause: 5, maxSpeech: 6, keep: 30, terms: [], onlyMe: true, screen: true, model: '', effort: '', expert: true, control: true, early: true, mode: 'auto', fast: false, display: 0, x: null, y: null };
const MODES = ['ask', 'edits', 'plan', 'auto'];       // режимы агента, как в IDE: «Авто» — сам, об опасном спросит
let SITE = '', DL = '', brand = null, changed = () => {}, mainWindow = () => null;
const CAN_CONTROL = process.platform === 'win32';      // мышь и клавиатура — пока только Windows (input.js)
let talks = null, last = null;                         // last — последняя задача агенту IDE: продолжаем в том же диалоге, вопросы и ответы — голосом
let mine = null, gameFrames = null, input = null, control = null, border = null, lastFrame = 0;
let opts = { ...DEFAULTS }, manifest = null, job = null, win = null, engine = null, talk = null, frames = null, fastUp = null, project = null, phase = 'off', lastError = '';

const root = () => path.join(app.getPath('userData'), 'live');
const dir = () => path.join(root(), `v${manifest.version}`);
const file = (n) => path.join(root(), n);
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return d; } };
const writeJson = (f, x) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f + '.tmp', JSON.stringify(x)); fs.renameSync(f + '.tmp', f); };
const siteSession = () => session.fromPartition(`persist:${brand.id}`);

// --- модели: один раз ~340 МБ с нашего сервера, каждый файл сверяется по SHA-256 ---
async function getManifest() {
  if (manifest) return manifest;
  try {
    const r = await fetch(new URL('/download/live/manifest.json', DL), { cache: 'no-store' });
    if (!r.ok) throw new Error(`manifest ${r.status}`);
    manifest = await r.json();
    writeJson(file('manifest.json'), manifest);
  } catch (e) {
    manifest = readJson(file('manifest.json'), null);         // без сети работает то, что уже скачано
    if (!manifest) throw e;
  }
  return manifest;
}
const parts = (m) => [m.engine[`${process.platform}-${process.arch}`], ...m.models];
const has = (p) => fs.existsSync(path.join(dir(), p.id + '.ok'));

async function install() {
  if (job && !job.done) return;
  job = { done: false, cancel: false, got: 0, total: 0 };
  lastError = '';
  try {
    const m = await getManifest(), need = parts(m).filter(p => { if (!p) throw new Error('unsupported'); return !has(p); });
    job.total = need.reduce((n, p) => n + p.size, 0);
    let base = 0;
    for (const p of need) {
      const arc = path.join(root(), 'downloads', p.file);
      await download(new URL('/download/live/' + p.file, DL), arc, p.size, p.sha256, (n) => { job.got = base + n; }, () => job.cancel);
      base += p.size;
      fs.mkdirSync(dir(), { recursive: true });
      const name = `${p.id}.tar.gz`;
      fs.renameSync(arc, path.join(dir(), name));
      await extract(dir(), name);
      fs.rmSync(path.join(dir(), name), { force: true });
      fs.writeFileSync(path.join(dir(), p.id + '.ok'), p.sha256);
    }
    for (const d of fs.readdirSync(root())) if (/^v\d+$/.test(d) && d !== `v${m.version}`) fs.rmSync(path.join(root(), d), { recursive: true, force: true });
  } catch (e) { if (e.message !== 'cancelled') lastError = String(e.message || e); }
  job.done = true;
  changed();
}

async function state() {
  let m = null;
  try { m = await getManifest(); } catch (e) { /* нет сети и ничего не скачано */ }
  const all = m ? parts(m) : [];
  return { phase, supported: !m || !!all[0], installed: !!m && !!all[0] && all.every(has), size: all.filter(p => p && !has(p)).reduce((n, p) => n + p.size, 0),
    job: job && !job.done ? { got: job.got, total: job.total } : null, error: lastError, opts, knows: fs.existsSync(file('voice.json')), voices: 10, control: CAN_CONTROL,
    displays: screen.getAllDisplays().map((d, i) => ({ id: d.id, name: d.label || `${i + 1}`, w: d.size.width * d.scaleFactor | 0, h: d.size.height * d.scaleFactor | 0 })) };
}

// --- сайт: запросы от имени вошедшего человека (его cookie в окне приложения) ---
async function site(url, body, signal) {
  const r = await siteSession().fetch(new URL(url, SITE).toString(), { method: body === undefined ? 'GET' : 'POST', credentials: 'include', signal,
    headers: { Origin: new URL(SITE).origin, 'User-Agent': app.userAgentFallback, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  if (r.ok) return r;
  const d = await r.json().catch(() => ({}));
  throw Object.assign(new Error(typeof d.detail === 'string' ? d.detail : `Сайт ответил ошибкой ${r.status}`), { status: r.status, code: r.headers.get('x-bspace-ai') || (r.status === 401 ? 'login' : '') });
}

// Картинка едет на сайт один раз, дальше — только её отпечаток (backend/live_pics.py)
const uploaded = new Set();
const sha = (p) => p.sha || (p.sha = crypto.createHash('sha256').update(p.image_url.url).digest('hex').slice(0, 32));
const pics = (messages) => messages.flatMap(m => (Array.isArray(m.content) ? m.content.filter(p => p.type === 'image_url') : []));
const light = (m) => (Array.isArray(m.content) ? { ...m, content: m.content.map(p => (p.type !== 'image_url' ? p : uploaded.has(sha(p)) ? { type: 'image_ref', sha: sha(p) } : { type: 'image_url', image_url: p.image_url })) } : m);
async function turn(body, on, signal) {
  const helper = body.role === 'helper', act = CAN_CONTROL && opts.control;
  const send = async () => site('/api/live/turn', { ...body, messages: body.messages.map(light), model: body.model || opts.model, effort: helper ? body.effort : opts.effort, expert: opts.expert, control: helper ? body.control && act : act, size: act ? actSize() : [], terms: opts.terms.map(t => t.split('=').pop().trim()), project: project ? project.name : '', screen: !!frames, past: true, fast: fastUp && !helper ? fastUp.id : '' }, signal);
  let r;
  try { r = await send(); } catch (e) {
    if (e.code !== 'live-pics') throw e;                      // сайт забыл картинки (перезапуск, долгая тишина) — отправляем их частями и повторяем
    uploaded.clear();
    let part = [], size = 0;
    const go = async () => { if (part.length) await site('/api/live/pics', { images: part.map(p => p.image_url.url) }, signal); part.forEach(p => uploaded.add(sha(p))); part = []; size = 0; };
    for (const p of pics(body.messages)) { if (size + p.image_url.url.length > 7e6) await go(); part.push(p); size += p.image_url.url.length; }
    await go();
    r = await send();
  }
  pics(body.messages).forEach(p => uploaded.add(sha(p)));
  const rd = r.body.getReader(), dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { done, value } = await rd.read();
    if (done) return;
    buf += dec.decode(value, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop();
    for (const l of lines) if (l.startsWith('data: ')) on(JSON.parse(l.slice(6)));
  }
}

// «Быстро»: кадры экрана — на сервер, как только экран поменялся. В пути всегда один, ждёт только самый новый: медленный интернет
// просто пропускает промежуточные. Не вышло (нет денег, места, согласия) — говорим и отвечаем как в «Экономно».
class FastUp {
  constructor() { this.keep = opts.keep; this.id = ''; this.next = null; this.busy = false; this.dead = false; this.beat = setInterval(() => this.push(0, null), 20000); this.open(); }
  async open() {
    try {
      const d = await (await site('/api/live/fast/open', { keep: this.keep })).json();
      if (this.dead) { site(`/api/live/fast/${d.id}/close`, {}).catch(() => {}); return; }
      this.id = d.id;
      const last = frames && frames.list[frames.list.length - 1];
      if (last && last.buf && !this.next) this.push(last.id, last.buf); else this.pump();
    } catch (e) { if (!this.dead) { this.stop(); fastUp = null; ui({ t: 'toast', text: `«Быстро» не включилось: ${e.message}` }); } }
  }
  push(id, jpeg) { if (jpeg || !this.next) this.next = { id, jpeg }; this.pump(); }
  async pump() {
    if (this.busy || !this.id || this.dead) return;
    this.busy = true;
    while (this.next && this.id && !this.dead) {
      const f = this.next, t0 = Date.now(); this.next = null;
      try {
        const r = await siteSession().fetch(new URL(`/api/live/fast/${this.id}/frame/${f.id}`, SITE).toString(), { method: 'POST', credentials: 'include', signal: AbortSignal.timeout(15000),
          headers: { Origin: new URL(SITE).origin, 'User-Agent': app.userAgentFallback, 'Content-Type': 'image/jpeg' }, body: f.jpeg ? frames.resize(f.jpeg, opts.control ? { width: 1568 } : { height: 1080 }).b : '' });
        if (r.status === 404) { this.id = ''; setTimeout(() => { if (!this.dead) this.open(); }, 2000); }      // сайт перезапустили
      } catch (e) { await new Promise(res => setTimeout(res, 2000)); }                                       // нет сети — следующий кадр
      await new Promise(res => setTimeout(res, Math.max(0, 500 - (Date.now() - t0))));
    }
    this.busy = false;
  }
  stop() { this.dead = true; clearInterval(this.beat); if (this.id) site(`/api/live/fast/${this.id}/close`, {}).catch(() => {}); this.id = ''; }
}
function fastSync() {                                        // включить или выключить по настройкам
  const want = phase !== 'off' && opts.fast && !!frames;
  if (fastUp && (!want || fastUp.keep !== opts.keep)) { fastUp.stop(); fastUp = null; }      // другая длина буфера — другая память и цена
  if (want && !fastUp) fastUp = new FastUp();
}

// Проект, открытый в IDE (или единственный «Мой компьютер»): туда уходят поручения агенту
async function findProject() {
  const w = mainWindow();
  const inUrl = w && /\/ide\/(\d+)/.exec(new URL(w.webContents.getURL() || SITE).pathname);
  const machines = require('../local-agent').state().machines || [];
  const sid = inUrl ? +inUrl[1] : machines.length === 1 ? +machines[0].sid : 0;
  if (!sid) { project = null; return; }
  if (project && project.sid === sid && Date.now() - project.at < 60000) return;
  try {
    const d = await (await site(`/api/ide/${sid}`)).json(), local = d.service.category === 'local';
    const saved = w ? await w.webContents.executeJavaScript(`localStorage.getItem('ide-root-${sid}')`).catch(() => '') : '';
    project = { sid, at: Date.now(), root: local ? '/' : saved || '', name: local ? (d.local && d.local.folder) || d.service.name : d.service.name };
    if (!project.root) project = null;                        // на сервере не открыта папка — поручать некуда
  } catch (e) { project = null; }
}

// Показать диалог в IDE (27.12, Илья: «думал, он сам перейдёт в IDE»): окно приложения — на виду, но фокус остаётся у человека
function showIde(sid, chat) {
  const w = mainWindow();
  if (!w) return;
  if (w.isMinimized()) w.restore();
  if (!w.isFocused()) { w.showInactive(); w.moveTop(); }
  w.webContents.executeJavaScript(`window.flyGo ? flyGo(${+sid}, ${+chat}) : 0`).catch(() => {});
}
// Поручение агенту IDE: режим — из настроек Live (по умолчанию «Авто»). Продолжение — в том же диалоге. Итог и вопросы — обратно в разговор
async function task(title, text, on, same) {
  await findProject();
  if (!project) throw new Error('в приложении не открыт проект');
  const { sid } = project, base = `/api/ide/${sid}/ai`, was = same && last && last.sid === sid ? last : null;
  let id = was && was.chat;
  if (was && !was.done) { await site(`${base}/job/${was.jid}/queue`, { text }); showIde(sid, id); return `Агент ещё работает над «${was.title}» — передал ему это как дополнение.`; }
  if (!id) {
    const chat = (await (await site(`${base}/chats`, {})).json()).chat;
    id = chat && (chat.id || chat);
    await site(`${base}/chats/${id}`, { title }).catch(() => {});
  }
  const { job: jid } = await (await site(`${base}/send`, { text, model: 'auto', mode: opts.mode, root: project.root, chat: id })).json();
  if (!jid) throw new Error('агент не начал работу');
  const me = last = { sid, chat: id, jid, base: `${base}/job/${jid}`, title, done: false, ask: null };
  showIde(sid, id);
  (async () => {
    let after = 0, said = '', files = new Set(), fails = 0;
    for (;;) {
      await new Promise(r => setTimeout(r, 1500));
      let d;
      try { d = await (await site(`${base}/job/${jid}?after=${after}`)).json(); fails = 0; } catch (e) { if (++fails > 20) { on({ text: `[Задача «${title}»: связь с сайтом пропала, итог смотри в IDE]`, title }); me.done = true; return; } continue; }
      for (const e of d.events || []) {
        after++;
        if (e.type === 'text' && !e.summary && e.text) said = e.text;
        else if (e.type === 'edit' && e.path) files.add(e.path);
        else if (e.type === 'error') said = `Ошибка: ${e.text}`;
        else if (e.type === 'confirm' || e.type === 'question') {
          const what = e.type === 'question' ? e.question : (e.args && (e.args.description || e.args.command || e.args.path)) || e.tool;
          me.ask = { id: e.id, question: e.type === 'question' };
          on({ title, text: `[Задача «${title}» ждёт ответа человека: ${String(what).slice(0, 300)}${(e.options || []).length ? `. Варианты: ${e.options.map(o => o.label || o).join('; ')}` : ''}. Спроси его вслух и передай ответ через task_reply. Сам за него не решай]`,
            ask: { base: `${base}/job/${jid}`, id: e.id, what: String(what).slice(0, 300), question: e.type === 'question', options: e.options || [] } });
        }
      }
      if (d.done) { me.done = true; me.ask = null; on({ title, done: true, text: `[Задача «${title}» закончена${files.size ? `, изменено файлов: ${files.size}` : ''}]\n${said.slice(0, 1500)}` }); return; }
    }
  })();
  return `Агент начал работу в проекте «${project.name}», его диалог открыт в IDE.`;
}
// Ответ агенту IDE голосом: на его вопрос, на разрешение или просто уточнение, пока он работает
async function answerTask({ text, approve }) {
  const t = last;
  if (!t) return 'Задач агенту IDE в этом разговоре не было: поручи через run_task.';
  if (t.ask) {
    const a = t.ask;
    if (!a.question && typeof approve !== 'boolean') return 'Агент ждёт разрешения: укажи approve — true или false, как сказал человек.';
    t.ask = null;
    await site(`${t.base}/${a.question ? 'answer' : 'confirm'}`, a.question ? { id: a.id, answer: text || (approve === false ? 'Нет' : 'Да') } : { id: a.id, approve, feedback: approve ? '' : text });
    ui({ t: 'asked' });
    return 'Передано, агент продолжает.';
  }
  if (t.done) return 'Агент уже закончил. Продолжить можно через run_task: он откроет тот же диалог.';
  if (!text) return 'Нечего передать: напиши text.';
  await site(`${t.base}/queue`, { text });
  return 'Передано: он прочитает перед следующим действием.';
}

// --- управление компьютером: координаты снимка → точки монитора, рамка вокруг экрана, пока мышь у агента ---
const theDisplay = () => screen.getAllDisplays().find(d => d.id === opts.display) || screen.getPrimaryDisplay();
function actSize() { const d = theDisplay(), w = d.size.width * d.scaleFactor, h = d.size.height * d.scaleFactor, k = Math.min(1, 1568 / w); return [Math.round(w * k), Math.round(h * k)]; }
function newControl() {
  input = new Input(root(), (kind) => { if (control && control.holder) control.touched(kind); });
  return new Control({
    allowed: () => CAN_CONTROL && opts.control && phase === 'on', input: (lines) => input.run(lines), cancel: () => { if (input) input.cancel(); }, mode: (real, own) => { const m = real ? 'real' : own ? 'game' : 'work'; if (m === hands) return; hands = m; islandSay(); borderWake(4000); if (border && !border.isDestroyed()) border.webContents.executeJavaScript(`flash(${m === 'work'})`).catch(() => {}); }, clip: (a, b, own) => { if (!own) return frames ? frames.clip(a, b) : []; if (!gameFrames) return []; const l = gameFrames.clip(gameFrames.num() - (frames ? frames.num() : b) + a, gameFrames.num()); return l.map((s, i) => ({ ...s, fid: undefined, name: `[окно игры${i < l.length - 1 ? ', по ходу' : ', сейчас'} · ${s.w}×${s.h}]` })); },
    inside: async (name) => {                                 // игра на Java — помощник внутри неё; не вышло — обычным способом
      const l = parse((await input.run(['i ' + Buffer.from(name, 'utf8').toString('base64')]))[0]);
      if (!l || !frames || !Mine.fits(l)) return null;
      if (!mine || mine.dead || mine.look.pid !== l.pid) { if (mine) mine.stop(); mine = null; try { mine = await new Mine(l, root(), (kind) => { if (control && control.holder) control.touched(kind); }).start(); } catch (e) { console.error('[Live] игра:', e.message); return null; } }
      mine.look = l; const k = Math.min(1, 1568 / l.frame[2]); mine.shot = { w: Math.round(l.frame[2] * k), h: Math.round(l.frame[3] * k) };
      if (gameFrames) gameFrames.clear();
      gameFrames = newFrames('game'); ui({ t: 'game', id: `window:${l.hwnd}:0` });
      for (let i = 0; i < 40 && gameFrames && !gameFrames.list.length; i++) await new Promise(r => setTimeout(r, 100));
      if (!gameFrames || !gameFrames.list.length) { gameOff(); return null; }        // окно не снимается — играть вслепую нельзя
      return mine;
    },
    display: () => { const d = theDisplay(), r = screen.dipToScreenRect(null, d.bounds), [w, h] = actSize(); return { x: r.x, y: r.y, w: r.width, h: r.height, act: { w, h } }; },
    work: (name) => { place0 = name; ui({ t: 'slow', on: !!name }); islandSay(); }, settle: async () => { const t0 = Date.now(); for (;;) { await new Promise(r => setTimeout(r, 60)); const n = Date.now(), l = frames && frames.list[frames.list.length - 1]; if (n - t0 > 1400 || (n - t0 > 330 && (!l || n - l.from > 260))) return; } },      // ждём, пока экран перестанет меняться
    num: () => (frames ? frames.num() : 0), pointer: (p) => { borderWake(2500); const d = screen.screenToDipPoint(p), b = theDisplay().bounds; if (border && !border.isDestroyed()) border.webContents.executeJavaScript(`go(${d.x - b.x},${d.y - b.y})`).catch(() => {}); },
    look: () => (frames ? frames.get([], 'act').shots[0] : null),
    show: (name) => { if (!name) { place0 = ''; gameOff(); if (input && input.p) input.run(['r']).catch(() => {}); } ui({ t: 'control', on: !!name }); borderShow(!!name); ui({ t: 'slow', on: false }); } });
}
const STOP_KEYS = 'Control+Alt+S';

// Островок: кто сейчас работает мышью и «Стоп». Его можно передвинуть и свернуть в точку — место и вид запоминаются. Фокус не забирает
const HANDS = { work: 'fly работает своей мышью, ваша свободна', game: 'fly играет в фоне, мышь ваша', real: 'fly играет вашей мышью — двиньте её, и отдаст' };
let place0 = '';                                            // название окна, в котором он сейчас работает
let island = null, hands = 'work';
function islandPlace(w, h) {
  const at = opts.island || {}, d = theDisplay().workArea, cx = at.x == null ? d.x + d.width / 2 : at.x, y = at.y == null ? d.y + 6 : at.y;      // x — середина: сворачивается к ней же
  return { x: Math.round(Math.max(d.x, Math.min(d.x + d.width - w, cx - w / 2))), y: Math.round(Math.max(d.y, Math.min(d.y + d.height - h, y))), width: w, height: h };
}
const islandSay = () => { if (island && !island.isDestroyed()) island.webContents.send('live', { t: 'island', text: hands === 'work' && place0 ? `fly работает в окне «${place0.length > 34 ? place0.slice(0, 33) + '…' : place0}»` : HANDS[hands], real: hands === 'real', min: !!(opts.island && opts.island.min) }); };
function islandShow(on) {
  if (island) { const w = island; island = null; if (!w.isDestroyed()) w.destroy(); }
  if (!on) { hands = 'work'; return; }
  const w = island = new BrowserWindow({ ...islandPlace(380, 50), frame: false, transparent: true, resizable: false, maximizable: false, minimizable: false, fullscreenable: false, focusable: false, skipTaskbar: true, hasShadow: false, show: false,
    alwaysOnTop: true, title: 'fly', webPreferences: { preload: path.join(__dirname, 'preload.js'), sandbox: true, contextIsolation: true } });
  w.setAlwaysOnTop(true, 'screen-saver');
  w.setContentProtection(true);
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  w.on('moved', () => { if (island !== w || w.sizing) return; const b = w.getBounds(); opts.island = { ...opts.island, x: b.x + b.width / 2, y: b.y }; writeJson(file('settings.json'), opts); });
  w.loadFile(path.join(__dirname, 'island.html'));
}
function islandMessage(m) {
  if (m.op === 'island-ready') islandSay();
  else if (m.op === 'island-size') { island.sizing = true; island.setBounds(islandPlace(Math.min(700, Math.max(20, +m.w | 0)), Math.min(80, Math.max(20, +m.h | 0)))); island.sizing = false; if (!island.isVisible()) island.showInactive(); }
  else if (m.op === 'island-min') { opts.island = { ...opts.island, min: !!m.on }; writeJson(file('settings.json'), opts); }
  else if (m.op === 'stop' && talk && control && control.holder) talk.halt();
}
function borderShow(on) {                    // на снимки экрана рамка не попадает; старые Windows так не умеют — там без неё
  islandShow(on);
  if (border) { const b = border; border = null; if (!b.isDestroyed()) b.destroy(); }
  if (on) globalShortcut.register(STOP_KEYS, () => { if (talk && control && control.holder) talk.halt(); }); else if (globalShortcut.isRegistered(STOP_KEYS)) globalShortcut.unregister(STOP_KEYS);
  if (!on || +os.release().split('.')[2] < 19041) return;
  const b = border = new BrowserWindow({ ...theDisplay().bounds, frame: false, transparent: true, resizable: false, movable: false, focusable: false, skipTaskbar: true, hasShadow: false, show: false, alwaysOnTop: true,
    webPreferences: { sandbox: true, contextIsolation: true } });
  b.setAlwaysOnTop(true, 'screen-saver');
  b.setIgnoreMouseEvents(true);
  b.setContentProtection(true);
  b.once('ready-to-show', () => { if (border === b) borderWake(4000); });
  b.loadFile(path.join(__dirname, 'control.html'));
}
// Прозрачное окно во весь экран мешает Windows показывать программы напрямую, даже когда в нём пусто. Нужна рамка или курсор агента — показали, дальше прячем
let borderTimer = null;
function borderWake(ms) {
  const b = border;
  if (!b || b.isDestroyed()) return;
  if (!b.isVisible()) b.showInactive();
  clearTimeout(borderTimer);
  borderTimer = setTimeout(() => { if (border === b && !b.isDestroyed()) b.hide(); }, ms);
}
// Картинка с диска для отчёта второго агента: только сами картинки, уменьшенные до 1080p
async function image(p) {
  if (!path.isAbsolute(p) || !/\.(png|jpe?g|webp|bmp)$/i.test(p) || (await fs.promises.stat(p)).size > 40e6) return null;
  const i = nativeImage.createFromBuffer(await fs.promises.readFile(p));
  if (i.isEmpty()) return null;
  const s = i.getSize(), k = s.height > 1080 ? i.resize({ height: 1080, quality: 'good' }) : i, z = k.getSize();
  return { w: z.width, h: z.height, url: 'data:image/jpeg;base64,' + k.toJPEG(82).toString('base64') };
}

// Голос из облака (backend/live_voice.py): уходит только текст ответа. Первая фраза — сразу; пока она готовится, следующие копятся и идут одним
// куском: так интонация и паузы между ними естественные. Не вышло — эту фразу договаривает голос на компьютере
class Cloud {
  constructor() { this.queue = []; this.busy = null; this.said = false; }
  say(id, text, lang) { this.queue.push({ id, text, lang }); this.pump(); }
  hush() { this.queue = []; if (this.busy) this.busy.abort(); this.busy = null; }
  async pump() {
    if (this.busy || !this.queue.length) return;
    const ac = this.busy = new AbortController(), part = [this.queue.shift()];
    while (this.queue.length && part.reduce((n, x) => n + x.text.length, 0) + this.queue[0].text.length < 500) part.push(this.queue.shift());
    const { id } = part[part.length - 1], send = (samples, more) => { if (this.busy === ac && talk) talk.onAudio({ t: 'audio', id, samples, rate: 24000, more }); };
    let got = 0, probe = this.known === opts.speaker ? null : [];      // первые секунды голоса — образцом слуху, чтобы он не принимал его отзвук за хозяина
    const learn = (x) => { if (!probe) return; probe.push(x); const n = probe.reduce((k, y) => k + y.length, 0); if (n < 24000 * 2) return; const all = new Float32Array(n); probe.reduce((k, y) => { all.set(y, k); return k + y.length; }, 0); probe = null; this.known = opts.speaker; if (engine) engine.postMessage({ op: 'bot', key: opts.speaker, samples: all, rate: 24000 }); };
    try {
      const r = await site('/api/live/say', { text: part.map(x => x.text).join(' '), voice: opts.speaker }, ac.signal), rd = r.body.getReader();
      let rest = Buffer.alloc(0);
      for (;;) {
        const { done, value } = await rd.read();
        if (value) rest = Buffer.concat([rest, Buffer.from(value)]);
        const n = done ? rest.length & ~1 : rest.length >= 14400 ? rest.length & ~1 : 0;                      // куски не короче 0,3 с
        if (n) { const x = new Float32Array(n / 2); for (let i = 0; i < x.length; i++) x[i] = rest.readInt16LE(i * 2) / 32768; rest = rest.subarray(n); got += n; learn(x); send(x, true); }
        if (done) break;
      }
      send(new Float32Array(0), false);
    } catch (e) {
      if (this.busy !== ac) return;                             // перебили
      if (!this.said) { this.said = true; ui({ t: 'toast', text: `Облачный голос не ответил (${e.message}) — говорю голосом с компьютера` }); }
      if (got) send(new Float32Array(0), false); else part.forEach((x, i) => { if (engine) engine.postMessage({ op: 'say', id: x.id, text: x.text, lang: x.lang, first: !i, sid: opts.sid, speed: opts.speed }); });
    }
    if (this.busy === ac) { this.busy = null; this.pump(); }
  }
}
const cloud = new Cloud();

// --- окно с кружком ---
// Окно прозрачное и пропускает мышь, но должно знать, когда курсор над кружком. forward на Windows ставит перехватчик мыши на ВСЮ систему, и
// каждое движение ждёт главный процесс приложения; пока он готовит снимок, курсор человека дёргается (27.12: «пк сильно лагает»). Поэтому сами
// смотрим, где курсор, и говорим окну, только когда он в его пределах
const FORWARD = process.platform === 'darwin' ? { forward: true } : undefined;
let mouseTimer = null;
function watchMouse() {
  clearInterval(mouseTimer);
  if (FORWARD) return;
  let was = '';
  mouseTimer = setInterval(() => {
    if (!win || win.isDestroyed()) { clearInterval(mouseTimer); return; }
    const p = screen.getCursorScreenPoint(), b = win.getBounds(), x = p.x - b.x, y = p.y - b.y, now = x >= 0 && y >= 0 && x < b.width && y < b.height ? `${x},${y}` : '';
    if (now !== was) { was = now; ui({ t: 'mouse', x: now ? x : -1, y: now ? y : -1 }); }
  }, 40);
}
const ui = (e) => { if (win && !win.isDestroyed()) win.webContents.send('live', e); };
function place() {
  const d = screen.getDisplayNearestPoint(opts.x == null ? screen.getCursorScreenPoint() : { x: opts.x + W, y: opts.y + H }).workArea;
  const x = Math.min(Math.max(opts.x == null ? d.x + d.width - W - 8 : opts.x, d.x + 100 - W), d.x + d.width - W), y = Math.min(Math.max(opts.y == null ? d.y + d.height - H - 8 : opts.y, d.y + 100 - H), d.y + d.height - H);
  return { x, y };
}
function openWindow() {
  const ses = session.fromPartition('live');                  // своя сессия без cookie сайта: микрофон и экран — только этому окну
  ses.setPermissionRequestHandler((wc, what, cb) => cb(!!win && wc === win.webContents && (what === 'media' || what === 'display-capture')));
  ses.setPermissionCheckHandler((wc, what) => what === 'media' || what === 'display-capture');
  ses.setDisplayMediaRequestHandler(async (_req, cb) => {
    const list = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
    const want = String(opts.display || screen.getPrimaryDisplay().id);
    cb({ video: list.find(s => s.display_id === want) || list[0] });
  });
  win = new BrowserWindow({ width: W, height: H, ...place(), frame: false, transparent: true, resizable: false, maximizable: false, minimizable: false, fullscreenable: false,
    skipTaskbar: true, hasShadow: false, show: false, alwaysOnTop: true, title: 'fly', backgroundColor: '#00000000',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), session: ses, contextIsolation: true, sandbox: true, backgroundThrottling: false } });
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.setContentProtection(true);                             // самого кружка на снимках экрана нет
  win.setIgnoreMouseEvents(true, FORWARD);
  watchMouse();
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.once('ready-to-show', () => win && win.showInactive());
  win.on('closed', () => { win = null; if (phase !== 'off') stop(); });
  win.loadFile(path.join(__dirname, 'ui.html'));
}

function startEngine() {
  cloud.known = '';
  const e = utilityProcess.fork(path.join(__dirname, 'engine.js'), [], { cwd: dir(), serviceName: 'bspace-live', stdio: 'ignore' });
  engine = e;
  e.postMessage({ op: 'init', ear: { onlyMe: opts.onlyMe, own: readJson(file('voice.json'), null) }, enginePath: path.join(dir(), 'node_modules', 'sherpa-onnx-node'), threads: Math.max(2, Math.min(4, os.cpus().length >> 1)) });
  e.on('message', (m) => {
    if (engine !== e) return;
    if (m.t === 'ready') { phase = 'on'; ui({ t: 'on' }); talk.idle(); changed(); }
    else if (m.t === 'speech') talk.onSpeech();
    else if (m.t === 'quiet') talk.onQuiet();
    else if (m.t === 'phrase') talk.onPhrase(m);
    else if (m.t === 'around') talk.onAround(m);
    else if (m.t === 'voice') { writeJson(file('voice.json'), m.own); if (m.how === 'learned') { ui({ t: 'learned' }); changed(); } }      // голос хозяина — только на этом компьютере
    else if (m.t === 'audio') { if (talk) talk.onAudio(m); }
    else if (m.t === 'nothing') talk.onPlayed(m.id);
    else if (m.t === 'error') { console.error('[Live]', m.text); if (m.fatal) fail(`Не запустилось распознавание: ${m.text}`); }
  });
  e.on('exit', (code) => { if (engine === e && phase !== 'off') fail(`Распознавание остановилось (${code})`); });
}
function fail(text) { lastError = text; ui({ t: 'error', text, fatal: true }); phase = 'error'; changed(); }

async function start() {
  if (phase !== 'off') { if (win) win.showInactive(); return state(); }
  const s = await state();
  if (!s.installed) throw new Error('not installed');
  if (process.platform === 'darwin' && !(await systemPreferences.askForMediaAccess('microphone'))) throw new Error('microphone');
  phase = 'loading'; lastError = '';
  talks = new Talks(root()); last = null;
  const saved = talks.begin();                                   // каждое включение — новый разговор (27.12)
  lastFrame = saved.frame;                                 // номера кадров продолжаются: старые метки в разговоре остаются верными
  frames = opts.screen ? newFrames() : null;
  control = newControl();
  talk = new Talk({ frames, turn: async (...a) => { await findProject(); return turn(...a); }, task, control, image, ui, opts: () => opts, count: saved.count, answerTask, past: (q) => talks.ask(q),
    save: (history, count) => talks.save(history.map(noPics), count, frames ? frames.num() : lastFrame),
    engine: { say: (id, text, lang, first) => (opts.speaker !== 'pc' ? cloud.say(id, text, lang) : engine && engine.postMessage({ op: 'say', id, text, lang, first, sid: opts.sid, speed: opts.speed })), hush: () => { cloud.hush(); if (engine) engine.postMessage({ op: 'hush' }); }, over: (on) => { if (engine) engine.postMessage({ op: 'ear', over: on }); } } });
  openWindow();
  startEngine();
  fastSync();
  changed();
  return state();
}
const gameOff = () => { if (gameFrames) { gameFrames.clear(); fs.rmSync(gameFrames.dir, { recursive: true, force: true }); gameFrames = null; ui({ t: 'game', id: '' }); } };
const newFrames = (game) => new Frames({ first: game ? 1 : lastFrame + 1, dir: path.join(app.getPath('temp'), `bspace-live-${process.pid}${game ? '-game' : ''}`), keepMs: opts.keep * 1000, warn: (text) => ui({ t: 'toast', text }), fresh: (id, b) => { if (fastUp && !game) fastUp.push(id, b); },
  resize: (b, to) => {
    const i = nativeImage.createFromBuffer(b), s = i.getSize();
    if (!to || (to.width ? s.width <= to.width : s.height <= to.height)) return { b, w: s.width, h: s.height };
    const k = i.resize({ ...to, quality: 'good' }), z = k.getSize();
    return { b: k.toJPEG(80), w: z.width, h: z.height };
  } });
const dropFrames = () => { if (!frames) return; lastFrame = frames.num(); fs.rmSync(frames.dir, { recursive: true, force: true }); frames = null; };

function stop() {
  phase = 'off';
  fastSync();
  if (talk) { talk.stop(); talk = null; }
  dropFrames();
  if (control) { control.release(); control = null; }
  gameOff();
  if (mine) { mine.stop(); mine = null; }
  if (input) { input.stop(); input = null; }
  borderShow(false);
  if (engine) { const e = engine; engine = null; e.kill(); }
  if (win) { const w = win; win = null; w.destroy(); }
  changed();
}

function set(o) {
  const n = (v, a, b, d) => (Number.isFinite(+v) ? Math.min(b, Math.max(a, +v)) : d);
  for (const k of ['voice', 'screen', 'fast', 'expert', 'control', 'early', 'onlyMe']) if (typeof o[k] === 'boolean') opts[k] = o[k];
  if (MODES.includes(o.mode)) opts.mode = o.mode;
  if (VOICES.includes(o.speaker)) { opts.speaker = o.speaker; cloud.said = false; }
  if ('pause' in o) opts.pause = n(o.pause, 1, 10, 5);
  if ('maxSpeech' in o) opts.maxSpeech = n(o.maxSpeech, 2, 10, 6);
  if ('keep' in o) opts.keep = n(o.keep, 10, 120, 30);
  if ('sid' in o) opts.sid = n(o.sid, 0, 9, 6) | 0;
  if ('speed' in o) opts.speed = n(o.speed, 0.8, 1.6, 1.1);
  if ('display' in o) opts.display = +o.display || 0;
  if (typeof o.model === 'string') { opts.model = o.model.slice(0, 200); if (talk) talk.model = ''; }
  if (typeof o.effort === 'string') opts.effort = /^[a-z]{0,10}$/.test(o.effort) ? o.effort : '';
  if (Array.isArray(o.terms)) opts.terms = o.terms.map(t => String(t).trim().slice(0, 80)).filter(Boolean).slice(0, 200);
  if (o.learn) { fs.rmSync(file('voice.json'), { force: true }); ui({ t: 'learn' }); }
  if (engine && ('onlyMe' in o || o.learn)) engine.postMessage({ op: 'ear', onlyMe: opts.onlyMe, learn: !!o.learn });
  if (!opts.control && control) control.halt('off');
  if (talk && 'screen' in o) {
    if (opts.screen && !frames) frames = newFrames(); else if (!opts.screen && frames) { frames.clear(); dropFrames(); }
    talk.frames = frames;
  } else if (frames && 'keep' in o) frames.keepMs = opts.keep * 1000;
  fastSync();
  writeJson(file('settings.json'), opts);
  ui({ t: 'opts', opts });
  changed();
  return state();
}

// --- окно → приложение (только от самого окна) ---
let drag = null;
ipcMain.on('live', (event, m) => {
  if (island && !island.isDestroyed() && m && event.sender === island.webContents) { islandMessage(m); return; }
  if (!win || event.sender !== win.webContents || !m) return;
  if (m.op === 'audio') { if (engine && phase === 'on') engine.postMessage({ op: 'audio', at: m.at, samples: m.samples }); }
  else if (m.op === 'frame') { if (frames) frames.add(Buffer.from(m.jpeg), Date.now()); }
  else if (m.op === 'game-frame') { if (gameFrames) gameFrames.add(Buffer.from(m.jpeg), Date.now()); }
  else if (m.op === 'mouse') win.setIgnoreMouseEvents(!m.on, FORWARD);
  else if (m.op === 'ready') ui({ t: 'opts', opts, on: phase === 'on', history: talk ? talk.history.filter(x => typeof x.content === 'string' && x.role !== 'tool' && x.content).slice(-20) : [] });
  else if (m.op === 'played') { if (talk) talk.onPlayed(m.id); }
  else if (m.op === 'send') { if (talk) talk.finish(); }
  else if (m.op === 'type') { if (talk && String(m.text || '').trim()) talk.type(String(m.text).trim().slice(0, 8000)); }
  else if (m.op === 'stop') { if (talk) { if (control && control.holder) talk.halt(); else talk.interrupt(); } }
  else if (m.op === 'fresh') { if (talk) { talks.begin(); last = null; talk.fresh(); } }
  else if (m.op === 'force') { if (talk) talk.force(); }
  else if (m.op === 'set') set(m.o || {});
  else if (m.op === 'close') stop();
  else if (m.op === 'open') { if (/^https:\/\//.test(String(m.url))) shell.openExternal(String(m.url)); }
  else if (m.op === 'app') { const w = mainWindow(); if (w) { if (w.isMinimized()) w.restore(); w.show(); w.focus(); if (m.path && /^\/[\w/?=-]*$/.test(m.path)) w.loadURL(new URL(m.path, SITE).toString()); } }
  else if (m.op === 'reply' && m.ask && m.ask.game) { if (talk && talk.asked) talk.asked(!!m.value); }
  else if (m.op === 'reply') site(`${m.ask.base}/${m.ask.question ? 'answer' : 'confirm'}`, m.ask.question ? { id: m.ask.id, answer: String(m.value) } : { id: m.ask.id, approve: !!m.value }).catch(e => ui({ t: 'toast', text: e.message }));
  else if (m.op === 'drag') {
    if (m.on) { const p = screen.getCursorScreenPoint(), b = win.getBounds(); drag = { dx: p.x - b.x, dy: p.y - b.y }; }
    else if (drag) { const b = win.getBounds(); opts.x = b.x; opts.y = b.y; drag = null; const p = place(); win.setBounds({ ...p, width: W, height: H }); writeJson(file('settings.json'), { ...opts, ...p }); }
  } else if (m.op === 'move' && drag) { const p = screen.getCursorScreenPoint(); win.setBounds({ x: p.x - drag.dx, y: p.y - drag.dy, width: W, height: H }); }
  else if (m.op === 'problem') { lastError = String(m.text).slice(0, 200); changed(); }
});

function init(o) {
  ({ brand, changed, mainWindow } = o);
  SITE = o.site; DL = o.download;
  opts = { ...DEFAULTS, ...readJson(file('settings.json'), {}) };
  if (!opts.v) { opts.v = 2; opts.control = true; }            // 27.12 (Илья): управление включено по умолчанию; без согласия сайт его всё равно не даст
  app.on('before-quit', () => { if (phase !== 'off') stop(); });
  screen.on('display-removed', () => { if (win) win.setBounds({ ...place(), width: W, height: H }); });
}

module.exports = { init, state, install, start, stop, set, cancel: () => { if (job) job.cancel = true; },
  remove: () => { stop(); if (job) job.cancel = true; manifest = null; fs.rmSync(root(), { recursive: true, force: true }); opts = { ...DEFAULTS }; changed(); return state(); } };
