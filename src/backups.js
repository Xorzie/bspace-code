// 20.12 (0.1.8): резервные копии несохранённых файлов IDE — как «hot exit» в VS Code.
// Страница сайта присылает текст изменённых, но не сохранённых вкладок (после паузы в наборе, при закрытии окна,
// завершении работы Windows), приложение кладёт его в папку userData/backups. При следующем открытии IDE страница
// забирает список и восстанавливает вкладки. Сохранили / отменили правки / закрыли вкладку — копия удаляется.
// Файл — JSON {v, uid, sid, path, mtime, content, at}, имя — sha256(uid|sid|path). Запись атомарная: временный файл →
// fsync → rename (обрыв посреди записи не портит прошлую копию). Копии старше 30 дней удаляются при запуске.
// ВНИМАНИЕ: текст лежит на диске компьютера открытым (как у VS Code) — сказано в оферте (п. 8.27).
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const MAX_CONTENT = 8 * 1024 * 1024;     // больше — не сохраняем (такие файлы IDE и так открывает кусками, без правки)
const MAX_FILES = 500;
const KEEP_DAYS = 30;
let DIR = null;

function init(userData) {
  DIR = path.join(userData, 'backups');
  try { fs.mkdirSync(DIR, { recursive: true }); } catch (e) { /* нет прав — копий не будет */ }
  // старые копии — прочь
  try {
    const old = Date.now() - KEEP_DAYS * 86400e3;
    for (const f of fs.readdirSync(DIR)) {
      const p = path.join(DIR, f);
      try { if (f.endsWith('.tmp') || fs.statSync(p).mtimeMs < old) fs.unlinkSync(p); } catch (e) { /* занят */ }
    }
  } catch (e) { /* нет папки */ }
}

function str(v, max) { return typeof v === 'string' && v.length <= max ? v : null; }

// Проверка того, что прислала страница: ключ (кто, какой сервер, какой файл) и текст
function clean(e) {
  if (!e || typeof e !== 'object') return null;
  const uid = str(String(e.uid ?? ''), 64), sid = str(String(e.sid ?? ''), 64), p = str(e.path, 4096);
  if (!uid || !sid || !p) return null;
  const out = { uid, sid, path: p };
  if ('content' in e) {
    if (typeof e.content !== 'string' || e.content.length > MAX_CONTENT) return null;
    out.content = e.content;
    out.mtime = typeof e.mtime === 'number' && isFinite(e.mtime) ? e.mtime : null;
  }
  return out;
}

function fileFor(e) {
  return path.join(DIR, crypto.createHash('sha256').update(`${e.uid}|${e.sid}|${e.path}`).digest('hex') + '.json');
}

function writeAtomic(file, data) {
  const tmp = file + '.' + process.pid + '.tmp';
  const fd = fs.openSync(tmp, 'w');
  try { fs.writeSync(fd, data); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, file);
}

function count() { try { return fs.readdirSync(DIR).filter(f => f.endsWith('.json')).length; } catch (e) { return 0; } }

// Сохранить / убрать одну копию. content есть — сохранить, нет (drop: true) — удалить.
function apply(raw) {
  if (!DIR) return false;
  const e = clean(raw);
  if (!e) return false;
  const file = fileFor(e);
  try {
    if (raw.drop || !('content' in e)) { fs.rmSync(file, { force: true }); return true; }
    if (!fs.existsSync(file) && count() >= MAX_FILES) return false;
    writeAtomic(file, JSON.stringify({ v: 1, uid: e.uid, sid: e.sid, path: e.path, mtime: e.mtime, content: e.content, at: Date.now() }));
    return true;
  } catch (err) {
    console.warn('[копии] не записалось:', err.message);
    return false;
  }
}

function applyMany(list) {
  if (!Array.isArray(list)) return 0;
  let n = 0;
  for (const x of list.slice(0, MAX_FILES)) if (apply(x)) n++;
  return n;
}

// Все копии этого пользователя и сервера
function list(q) {
  const uid = q && str(String(q.uid ?? ''), 64), sid = q && str(String(q.sid ?? ''), 64);
  if (!DIR || !uid || !sid) return [];
  const out = [];
  let files = [];
  try { files = fs.readdirSync(DIR).filter(f => f.endsWith('.json')); } catch (e) { return []; }
  for (const f of files) {
    try {
      const d = JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8'));
      if (d && d.uid === uid && d.sid === sid && typeof d.path === 'string' && typeof d.content === 'string') {
        out.push({ path: d.path, mtime: d.mtime ?? null, content: d.content, at: d.at || 0 });
      }
    } catch (e) { /* битый файл — пропускаем */ }
  }
  return out.sort((a, b) => a.at - b.at);
}

module.exports = { init, apply, applyMany, list, MAX_CONTENT };
