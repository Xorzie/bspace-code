// Локальное автодополнение кода (13.12, просьба Ильи «как в PyCharm, на ПК пользователя»).
// Маленькая открытая модель (Qwen2.5-Coder 0.5B / 1.5B, Apache-2.0) крутится на компьютере человека через llama.cpp
// (llama-server, MIT): код НЕ уходит ни к нам, ни куда-либо ещё — сервер слушает только 127.0.0.1, со своим ключом.
// Файлы движка и модели — с нашего сайта (/download/ai/manifest.json), каждый проверяется по SHA-256.
// Сайт (IDE) просит дополнение через window.bcode.localComplete (preload.js); main.js проверяет, что просит НАШ сайт.
'use strict';

const { app } = require('electron');
const { spawn, execFile } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

const IDLE_MS = 10 * 60 * 1000;            // без запросов 10 минут — выключаем (освобождаем память)
const START_TIMEOUT_MS = 90 * 1000;

let SITE = '';
const st = { enabled: false, model: 'fast', job: null, error: null, running: false };
let manifest = null;
let proc = null, port = 0, key = '', startPromise = null, idleTimer = null, inflight = null, timeouts = 0, slowRuns = 0;

const root = () => path.join(app.getPath('userData'), 'local-ai');
const cfgFile = () => path.join(root(), 'settings.json');
const platformKey = () => `${process.platform}-${process.arch}`;

function loadCfg() {
  try { Object.assign(st, JSON.parse(fs.readFileSync(cfgFile(), 'utf8'))); } catch (e) { /* первый запуск */ }
  st.job = null; st.error = null; st.running = false;
}
function saveCfg() {
  fs.mkdirSync(root(), { recursive: true });
  fs.writeFileSync(cfgFile(), JSON.stringify({ enabled: st.enabled, model: st.model }));
}

async function getManifest() {
  if (manifest) return manifest;
  const r = await fetch(new URL('/download/ai/manifest.json', SITE), { cache: 'no-store' });
  if (!r.ok) throw new Error(`manifest ${r.status}`);
  manifest = await r.json();
  return manifest;
}

function engineDir(m) { return path.join(root(), `engine-${m.engine.version}`); }
function modelPath(mm) { return path.join(root(), 'models', mm.file); }
function findModel(m, id) { return (m.models || []).find(x => x.id === id) || m.models[0]; }

function findServer(dir) {
  const name = process.platform === 'win32' ? 'llama-server.exe' : 'llama-server';
  const stack = [dir];
  while (stack.length) {
    const d = stack.pop();
    let items = [];
    try { items = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { continue; }
    for (const it of items) {
      const p = path.join(d, it.name);
      if (it.isDirectory()) stack.push(p);
      else if (it.name === name) return p;
    }
  }
  return null;
}

function engineReady(m) { return !!findServer(engineDir(m)) && fs.existsSync(path.join(engineDir(m), '.ok')); }
function modelReady(mm) { return fs.existsSync(modelPath(mm) + '.ok'); }

// --- загрузка с проверкой SHA-256; продолжается с места обрыва (Range), если файл уже частично скачан ---
async function download(url, dest, size, sha, onBytes, cancelled = () => st.job && st.job.cancel) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const part = dest + '.part';
  let have = 0;
  try { have = fs.statSync(part).size; } catch (e) { have = 0; }
  if (have > size) { fs.rmSync(part, { force: true }); have = 0; }
  if (have < size) {
    const r = await fetch(url, { headers: have ? { Range: `bytes=${have}-` } : {} });
    if (!(r.ok || r.status === 206)) throw new Error(`download ${r.status}`);
    if (have && r.status !== 206) have = 0;                       // сервер не умеет докачку — сначала
    const out = fs.createWriteStream(part, { flags: have ? 'a' : 'w' });
    onBytes(have);
    const reader = r.body.getReader();
    try {
      for (;;) {
        if (cancelled()) throw new Error('cancelled');
        const { done, value } = await reader.read();
        if (done) break;
        if (!out.write(Buffer.from(value))) await new Promise(res => out.once('drain', res));
        have += value.length;
        onBytes(have);
      }
    } finally {
      await new Promise(res => out.end(res));
    }
  }
  const hash = crypto.createHash('sha256');
  await new Promise((res, rej) => fs.createReadStream(part).on('data', d => hash.update(d)).on('end', res).on('error', rej));
  if (hash.digest('hex') !== sha) { fs.rmSync(part, { force: true }); throw new Error('checksum'); }
  fs.renameSync(part, dest);
}

// archiveName — имя файла внутри dir. Путь к папке приложения может быть не латиницей («б.space code») — в аргументы
// программ отдаём только короткие латинские имена, а папку задаём рабочей (cwd)
function extract(dir, archiveName) {
  // Windows 10+: системный tar.exe (bsdtar) распаковывает и zip; macOS — bsdtar; Linux — архив .tar.gz, GNU tar
  const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
  return new Promise((res, rej) => execFile(tar, ['-xf', archiveName], { cwd: dir, windowsHide: true },
    err => err ? rej(err) : res()));
}

// Установка: движок (13–26 МБ) + выбранная модель (0,5–1,6 ГБ). Идёт в фоне, состояние — st.job (окно опрашивает).
async function install(modelId) {
  if (st.job && !st.job.done) return;
  const m = await getManifest();
  const eng = m.engine.files[platformKey()];
  if (!eng) throw new Error('unsupported');
  const mm = findModel(m, modelId || st.model);
  st.model = mm.id;
  saveCfg();
  const total = (engineReady(m) ? 0 : eng.size) + (modelReady(mm) ? 0 : mm.size);
  const job = st.job = { done: false, cancel: false, total, got: 0, step: 'engine' };
  let base = 0;
  try {
    if (!engineReady(m)) {
      const arcName = eng.file.endsWith('.zip') ? 'engine.zip' : 'engine.tar.gz';
      const dl = path.join(root(), 'downloads', arcName);
      await download(new URL('/download/ai/' + eng.file, SITE), dl, eng.size, eng.sha256, n => { job.got = base + n; });
      fs.rmSync(engineDir(m), { recursive: true, force: true });
      fs.mkdirSync(engineDir(m), { recursive: true });
      const arc = path.join(engineDir(m), arcName);
      fs.renameSync(dl, arc);
      await extract(engineDir(m), arcName);
      const bin = findServer(engineDir(m));
      if (!bin) throw new Error('no llama-server in archive');
      if (process.platform !== 'win32') fs.chmodSync(bin, 0o755);
      fs.writeFileSync(path.join(engineDir(m), '.ok'), m.engine.version);
      fs.rmSync(arc, { force: true });
      base += eng.size;
    }
    job.step = 'model';
    if (!modelReady(mm)) {
      await download(new URL('/download/ai/' + mm.file, SITE), modelPath(mm), mm.size, mm.sha256, n => { job.got = base + n; });
      fs.writeFileSync(modelPath(mm) + '.ok', mm.sha256);
    }
    job.got = job.total;
    st.enabled = true;
    st.error = null;
    saveCfg();
  } catch (e) {
    st.error = e.message === 'cancelled' ? null : String(e.message || e);
  } finally {
    job.done = true;
  }
}

function freePort() {
  return new Promise((res, rej) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); });
    s.on('error', rej);
  });
}

async function start() {
  if (proc) return;
  if (startPromise) return startPromise;
  startPromise = (async () => {
    const m = await getManifest();
    const mm = findModel(m, st.model);
    if (!engineReady(m) || !modelReady(mm)) throw new Error('not installed');
    const bin = findServer(engineDir(m));
    port = await freePort();
    key = crypto.randomBytes(24).toString('hex');
    const threads = Math.max(2, Math.min(8, Math.floor(os.cpus().length / 2)));
    // только 127.0.0.1, свой ключ, без веб-чата; встроенные инструменты llama-server (файлы, shell) по умолчанию выключены
    // модель — по имени файла, папка моделей — рабочая (путь может быть не латиницей); библиотеки движок ищет у себя
    const p = spawn(bin, ['-m', mm.file, '--host', '127.0.0.1', '--port', String(port), '--api-key', key,
      '--no-webui', '-c', '4096', '-t', String(threads), '--parallel', '1'],
      { cwd: path.dirname(modelPath(mm)), windowsHide: true, stdio: 'ignore' });
    proc = p;
    // 20.12 (0.1.8): свернули окно — Windows может перевести фоновый движок в экономный режим (медленные ядра, низкая
    // частота), и он к своему сроку ничего не успевает написать: подсказки пропадали без ошибки. Приоритет повыше.
    try { os.setPriority(p.pid, os.constants.priority.PRIORITY_ABOVE_NORMAL); } catch (e) { /* нет прав — как есть */ }
    p.on('exit', () => { if (proc === p) { proc = null; st.running = false; } });
    const until = Date.now() + START_TIMEOUT_MS;
    while (Date.now() < until) {
      if (proc !== p) throw new Error('engine exited');
      try {
        const r = await fetch(`http://127.0.0.1:${port}/health`);
        if (r.ok) { st.running = true; return; }
      } catch (e) { /* ещё загружается */ }
      await new Promise(r => setTimeout(r, 400));
    }
    stop();
    throw new Error('engine start timeout');
  })();
  try { await startPromise; } finally { startPromise = null; }
}

function stop() {
  if (proc) { try { proc.kill(); } catch (e) { /* уже нет */ } }
  proc = null;
  st.running = false;
}

function touchIdle() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(stop, IDLE_MS);
}

// Дополнение: курсор в строке с кодом — до конца строки (как «full line» в JetBrains); req.multiline (после курсора пусто) —
// несколько строк; жадно (top_k 1). 19.12 (0.1.6): без n_indent (он обрывал подсказку на строке левее — «else:» терялся) и
// без обрезки до 8 строк: IDE сама режет на пустой строке и НЕ показывает подсказки длиннее 20 строк (ide-local-complete.js
// lcClean) — поэтому отдаём больше, чтобы IDE видела, что подсказка длиннее
const MULTI_LINES = 40;
async function complete(req) {
  if (!st.enabled) return { text: '' };
  if (proc && proc.exitCode !== null) stop();          // движок завершился сам — поднимем заново
  const prefix = String(req.prefix || '').slice(-6000);
  const suffix = String(req.suffix || '').slice(0, 2000);
  const extra = Array.isArray(req.extra) ? req.extra.slice(0, 3).map(x => ({ filename: String(x.filename || '').slice(0, 200), text: String(x.text || '').slice(0, 4000) })) : [];
  await start();
  touchIdle();
  if (inflight) inflight.abort();                     // новый запрос отменяет прошлый (человек печатает дальше)
  const ac = inflight = new AbortController();
  const timer = setTimeout(() => { ac.timedOut = true; ac.abort(); }, req.multiline ? 6500 : 4000);
  try {
    const r = await fetch(`http://127.0.0.1:${port}/infill`, {
      method: 'POST', signal: ac.signal,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify(req.multiline ? {
        input_prefix: prefix, input_suffix: suffix, input_extra: extra,
        n_predict: 420, top_k: 1, cache_prompt: true, stream: false, stop: ['\n\n'], t_max_predict_ms: 4500,
      } : {
        input_prefix: prefix, input_suffix: suffix, input_extra: extra,
        n_predict: 48, top_k: 1, cache_prompt: true, stream: false, stop: ['\n'], t_max_predict_ms: 1500,
      }),
    });
    if (!r.ok) return { text: '', error: `engine ${r.status}` };
    const d = await r.json();
    timeouts = 0;
    let text = String(d.content || '').replace(/\r/g, '');
    if (req.multiline) text = text.split('\n').slice(0, MULTI_LINES).join('\n').replace(/\s+$/, '');
    // 20.12 (0.1.8): движок «замедлился» (после сворачивания окна) — пустой ответ к сроку или меньше 4 токенов в секунду —
    // два раза подряд → гасим, следующий запрос поднимет новый процесс (уже из активного окна, на полной скорости)
    const tm = d.timings || {};
    const tps = Number(tm.predicted_per_second) || 0, ms = Number(tm.predicted_ms) || 0, n = Number(tm.predicted_n) || 0;
    const slow = (n >= 4 && tps > 0 && tps < 4) || (!text.trim() && ms > (req.multiline ? 4000 : 1300));
    if (slow) { if (++slowRuns >= 2) { slowRuns = 0; stop(); } } else slowRuns = 0;
    return { text, stats: { n, ms: Math.round(ms), tps: Math.round(tps * 10) / 10, slow } };
  } catch (e) {
    // 19.12 (0.1.6): движок не отвечает (не отмена) — гасим, следующий запрос поднимет его заново (раньше после такого
    // сбоя подсказки могли пропасть до перезапуска приложения)
    // Свой срок (4 с) вышел два раза подряд — движок завис (например, Windows приостановила его, пока окно было свёрнуто)
    if (e.name !== 'AbortError' || (ac.timedOut && ++timeouts >= 2)) { timeouts = 0; stop(); }
    return { text: '', error: e.name === 'AbortError' ? (ac.timedOut ? 'timeout' : 'cancelled') : String(e.message || e) };
  } finally {
    clearTimeout(timer);
    if (inflight === ac) inflight = null;
  }
}

async function state() {
  let m = null;
  try { m = await getManifest(); } catch (e) { /* нет сети — покажем то, что знаем */ }
  const supported = !m || !!m.engine.files[platformKey()];
  const mm = m ? findModel(m, st.model) : null;
  const job = st.job && !st.job.done ? { total: st.job.total, got: st.job.got, step: st.job.step } : null;
  return {
    supported, enabled: st.enabled, model: st.model, running: st.running, error: st.error,
    installed: !!(m && engineReady(m) && mm && modelReady(mm)), job,
    models: m ? m.models.map(x => ({ id: x.id, name: x.name, size: x.size, ram_gb: x.ram_gb, installed: modelReady(x), license: x.license })) : [],
    engine: m ? { name: m.engine.name, version: m.engine.version, license: m.engine.license } : null,
  };
}

async function setOptions(o) {
  if (typeof o.enabled === 'boolean') { st.enabled = o.enabled; if (!o.enabled) stop(); }
  if (o.model && o.model !== st.model) { st.model = String(o.model); stop(); }
  saveCfg();
  return state();
}

function cancel() { if (st.job && !st.job.done) st.job.cancel = true; }

async function remove() {
  cancel();
  stop();
  fs.rmSync(root(), { recursive: true, force: true });
  st.enabled = false;
  manifest = null;
  return state();
}

// site — откуда качать движок и модель (/download/ai/…): боевой сайт бренда, даже если окно открыто на копии сайта
function init(site) { SITE = site; loadCfg(); app.on('before-quit', stop); }

module.exports = { download, extract, init, state, install, setOptions, complete, cancel, remove, stop };
