// «Мой компьютер» — локальная разработка (14.12). Приложение работает «сервером» для IDE сайта: само подключается к
// сайту веб-сокетом (/api/ide/local/ws), сайт присылает операции {id, op, ...}, приложение отвечает {id, ok, ...}.
// Сервер — backend/local_dev.py. Платная часть (подписка, IDE, ИИ-агент, ключи ИИ) — только на сервере: без него
// приложение ничего не умеет, а сервер пускает компьютер только при действующей подписке.
//
// Безопасность:
// - всё — только внутри папки, которую человек выбрал сам (диалог системы): путь «/…» от сайта → папка + путь,
//   проверка и по тексту пути, и по realpath (символьные ссылки наружу не пускаем);
// - ключ компьютера хранится зашифрованным средствами системы (safeStorage), сайту в браузере не отдаётся;
// - команды — в POSIX-оболочке (Linux / macOS — оболочка человека, Windows — bash из Git для Windows) в этой папке.
'use strict';

const { app, safeStorage } = require('electron');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { StringDecoder } = require('string_decoder');
const { spawn, execFileSync } = require('child_process');

let pty = null;
try { pty = require('@lydell/node-pty'); } catch (e) { pty = null; }      // нет готового модуля под процессор — без терминала

const WIN = process.platform === 'win32';
const MAX_OUT = 2 * 1024 * 1024;
const MAX_LIST = 3000;
const cfgFile = () => path.join(app.getPath('userData'), 'local-agent.json');

let cfg = { device: null, machines: {} };      // machines[sid] = { token | tokenEnc, folder, wsUrl, name }
let VERSION = '';
let onChange = () => {};
const conns = {};                              // sid → { ws, state, error, timer, ping, terms: Map }

// ---------------------------------------------------------------- настройки
function load() {
  try { Object.assign(cfg, JSON.parse(fs.readFileSync(cfgFile(), 'utf8'))); } catch (e) { /* первый запуск */ }
  if (!cfg.device) { cfg.device = crypto.randomBytes(24).toString('base64url'); save(); }
}
function save() {
  try {
    fs.mkdirSync(path.dirname(cfgFile()), { recursive: true });
    fs.writeFileSync(cfgFile(), JSON.stringify(cfg), { mode: 0o600 });
  } catch (e) { /* не страшно */ }
}
function setToken(m, token) {
  if (safeStorage.isEncryptionAvailable()) { m.tokenEnc = safeStorage.encryptString(token).toString('base64'); delete m.token; }
  else { m.token = token; delete m.tokenEnc; }
}
function getToken(m) {
  try { return m.tokenEnc ? safeStorage.decryptString(Buffer.from(m.tokenEnc, 'base64')) : (m.token || ''); } catch (e) { return ''; }
}

// ---------------------------------------------------------------- оболочки
let bashPath;
function findBash() {
  if (bashPath !== undefined) return bashPath;
  bashPath = null;
  if (!WIN) {
    bashPath = fs.existsSync('/bin/bash') ? '/bin/bash' : '/bin/sh';
    return bashPath;
  }
  const cands = [];
  for (const base of [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs')]) {
    if (base) cands.push(path.join(base, 'Git', 'bin', 'bash.exe'));
  }
  try {
    const git = execFileSync('where.exe', ['git'], { encoding: 'utf8', windowsHide: true }).split(/\r?\n/)[0].trim();
    if (git) cands.push(path.join(path.dirname(path.dirname(git)), 'bin', 'bash.exe'));
  } catch (e) { /* git не найден */ }
  bashPath = cands.find(p => { try { return fs.existsSync(p); } catch (e) { return false; } }) || null;
  return bashPath;
}

// Оболочка для команд агента: POSIX (наши команды — в стиле Linux)
function cmdShell() {
  if (WIN) return findBash();
  const sh = process.env.SHELL || '';
  return /\/(bash|zsh|sh)$/.test(sh) && fs.existsSync(sh) ? sh : findBash();
}

// Windows: bash из Git без login-профиля (0,12 с вместо 0,63 с, замер 23.12; PATH с grep / git он ставит и так).
// macOS / Linux: приложение из меню не знает PATH человека — там профиль нужен.
const shFlag = () => (WIN ? '-c' : '-lc');

function describeShell() {
  const s = cmdShell();
  return s ? path.basename(s) : '';
}

function env() {
  return { ...process.env, TERM: 'xterm-256color', CHERE_INVOKING: '1', GIT_TERMINAL_PROMPT: '0' };
}

// ---------------------------------------------------------------- агенты компаний без оболочки (23.12, 0.1.10)
// Раньше каждый ход Claude Code шёл «bash --login → поиск папки → claude → ответ → выход»: ~10 с на «привет». Теперь
// программа агента запускается напрямую, а процесс Claude Code живёт между сообщениями (stdin открыт) — ждём только модель.
// Ищем только эти четыре программы: PATH, ~/.local/bin, npm и папки расширений VS Code и подобных (самая новая версия).
const AGENT_BINS = new Set(['claude', 'codex', 'agy', 'qwen']);
const AGENT_EXT = { claude: [/^anthropic\.claude-code-/, 'resources/native-binary'], codex: [/^openai\.chatgpt-/, 'bin'] };
const agentPath = {};
const isFile = p => { try { return fs.statSync(p).isFile(); } catch (e) { return false; } };
const verOf = n => ((/-(\d+(?:\.\d+)+)/.exec(n) || [])[1] || '0').split('.').map(Number);
const byVersion = (a, b) => { const x = verOf(a), y = verOf(b); for (let i = 0; i < 4; i++) if ((x[i] || 0) !== (y[i] || 0)) return (y[i] || 0) - (x[i] || 0); return 0; };

// 24.12: на Windows `npm i -g` ставит не .exe, а обёртку claude.cmd → node_modules\\…\\cli.js (или .exe внутри пакета). Саму .cmd без
// оболочки не запустить, поэтому читаем из неё путь: .exe — напрямую, .js — через node.
function fromShim(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8').slice(0, 4000); } catch (e) { return null; }
  const m = /"%(?:~dp0|dp0%)\\?([^"%]*node_modules[^"%]*\.(?:exe|js|mjs|cjs))"/i.exec(text);
  const target = m && path.join(path.dirname(file), m[1]);
  if (!target || !isFile(target)) return null;
  if (/\.exe$/i.test(target)) return { bin: target, pre: [] };
  const near = path.join(path.dirname(file), 'node.exe');
  const node = isFile(near) ? near : pathDirs().map(d => path.join(d, 'node.exe')).find(isFile);
  return node ? { bin: node, pre: [target] } : null;
}
const pathDirs = () => String(process.env.PATH || process.env.Path || '').split(path.delimiter).filter(Boolean);

// 24.12: копия Claude Code внутри настольного Claude: <данные приложения>/claude-code/<версия>/claude(.exe | .app). Берём последней —
// после PATH и расширений редакторов. Обычная установка, Microsoft Store (папка пакета), macOS, Linux.
function desktopClaude(home) {
  const roots = [path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'Claude')];
  if (WIN) {
    const pk = path.join(process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'Packages');
    try { for (const d of fs.readdirSync(pk)) if (/^Claude_/i.test(d)) roots.push(path.join(pk, d, 'LocalCache', 'Roaming', 'Claude')); } catch (e) { /* нет */ }
  } else roots.splice(0, 1, path.join(home, 'Library', 'Application Support', 'Claude'), path.join(home, '.config', 'Claude'));
  for (const r of roots) {
    let list = [];
    try { list = fs.readdirSync(path.join(r, 'claude-code')).filter(n => /^\d/.test(n)).sort((a, b) => byVersion('-' + a, '-' + b)); } catch (e) { continue; }
    for (const n of list) {
      const base = path.join(r, 'claude-code', n);
      const hit = [path.join(base, WIN ? 'claude.exe' : 'claude'), path.join(base, 'claude.app', 'Contents', 'MacOS', 'claude')].find(isFile);
      if (hit) return hit;
    }
  }
  return null;
}

// → {bin, pre: [первые аргументы]} или null
function findAgent(name) {
  if (!AGENT_BINS.has(name)) return null;
  if (agentPath[name] && [agentPath[name].bin, ...agentPath[name].pre].every(isFile)) return agentPath[name];
  const exe = WIN ? name + '.exe' : name;
  const home = os.homedir();
  const dirs = pathDirs();
  if (WIN && process.env.APPDATA) dirs.push(path.join(process.env.APPDATA, 'npm'));
  dirs.push(path.join(home, '.local', 'bin'), path.join(home, '.npm-global', 'bin'));
  if (!WIN) dirs.push('/usr/local/bin', '/opt/homebrew/bin');
  let found = dirs.map(d => path.join(d, exe)).find(isFile);
  if (!found && WIN) {
    for (const d of dirs) {
      const shim = path.join(d, name + '.cmd'), hit = isFile(shim) && fromShim(shim);
      if (hit) return agentPath[name] = hit;
    }
  }
  if (!found && AGENT_EXT[name]) {
    const [re, sub] = AGENT_EXT[name];
    for (const r of ['.vscode', '.vscode-insiders', '.cursor', '.windsurf', '.antigravity']) {
      const root = path.join(home, r, 'extensions');
      let list = [];
      try { list = fs.readdirSync(root).filter(n => re.test(n)).sort(byVersion); } catch (e) { continue; }
      for (const n of list) {
        const base = path.join(root, n, sub);
        const cand = [path.join(base, exe)];
        try { for (const d of fs.readdirSync(base)) cand.push(path.join(base, d, exe)); } catch (e) { /* нет папки */ }
        found = cand.find(isFile);
        if (found) break;
      }
      if (found) break;
    }
  }
  if (!found && name === 'claude') found = desktopClaude(home);
  if (!found && name === 'codex' && process.platform === 'darwin') found = ['/Applications/Codex.app/Contents/Resources/codex'].find(isFile);
  agentPath[name] = found ? { bin: found, pre: [] } : null;
  return agentPath[name];
}

function agentEnv() {
  const e = env();
  // приложение могли открыть из терминала самого Claude Code — его служебные переменные мешают новому процессу
  for (const k of Object.keys(e)) if (k === 'CLAUDECODE' || /^CLAUDE_CODE_(ENTRYPOINT|SSE_PORT|SESSION|CHILD)/.test(k)) delete e[k];
  return e;
}

// ---------------------------------------------------------------- пути: только внутри выбранной папки
function fail(code, message) { const e = new Error(message); e.code = code; return e; }

function same(a, b) { return WIN ? a.toLowerCase() === b.toLowerCase() : a === b; }
function inside(root, p) {
  const rel = path.relative(root, p);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

async function resolveIn(root, p) {
  const raw = String(p || '/').replace(/\\/g, '/');
  if (raw.includes('\0')) throw fail('bad', 'Некорректный путь');
  const full = path.resolve(root, '.' + path.posix.normalize('/' + raw));
  if (!inside(root, full)) throw fail('outside', 'Путь вне открытой папки');
  // символьные ссылки: настоящий путь существующей части тоже должен быть внутри папки
  const rootReal = await fsp.realpath(root);
  let check = full;
  for (;;) {
    try {
      const real = await fsp.realpath(check);
      if (!inside(rootReal, real)) throw fail('outside', 'Ссылка ведёт за пределы открытой папки');
      break;
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
      const up = path.dirname(check);
      if (up === check) break;
      check = up;
    }
  }
  return full;
}

function rootOf(sid) {
  const m = cfg.machines[sid];
  if (!m || !m.folder) throw fail('nofolder', 'В приложении не выбрана папка проекта');
  if (!fs.existsSync(m.folder)) throw fail('nofolder', 'Папки проекта больше нет на компьютере — выберите другую');
  return m.folder;
}

function ioErr(e) {
  if (e && e.code === 'ENOENT') return fail('notfound', 'Файл или папка не найдены');
  if (e && (e.code === 'EACCES' || e.code === 'EPERM')) return fail('denied', 'Нет прав на это действие на компьютере');
  if (e && e.code === 'EEXIST') return fail('exists', 'Такой файл уже есть');
  return e;
}

// ---------------------------------------------------------------- операции
// 20.12 (0.1.9): служебные данные б.space AI — диалоги и копии файлов для отката — НЕ в папке проекта, а в папке данных
// приложения: userData/ai-data/<номер компьютера>/. Операции data_* пускают только туда (тот же resolveIn).
function dataRoot(sid) {
  const d = path.join(app.getPath('userData'), 'ai-data', String(sid).replace(/[^0-9]/g, '') || '0');
  fs.mkdirSync(d, { recursive: true });
  return d;
}

const ops = {
  // 20.12 (0.1.9): команда с выводом по кускам (exec_out) — для агентов компаний; exec_kill — остановить («Стоп» в IDE)
  async exec_stream(sid, m, c) {
    const sh = cmdShell();
    if (!sh) return { code: 127, out: '', err: 'Для команд на Windows нужен Git для Windows (в нём bash)' };
    c.procs = c.procs || new Map();
    try {
      return await runProc(sh, [shFlag(), String(m.cmd || '')], rootOf(sid), Math.max(5, Math.min(Number(m.timeout) || 120, 3600)),
        (k, d) => send(c, { op: 'exec_out', rid: m.id, k, d }), kill => c.procs.set(m.id, kill));
    } finally { c.procs.delete(m.id); }
  },
  // 23.12 (0.1.10): агент компании напрямую, без оболочки. Ответ на операцию приходит, когда процесс завершился; вывод —
  // кусками exec_out; m.stdin — держать ввод открытым (agent_in), иначе ввод сразу закрыт.
  async agent_open(sid, m, c) {
    const hit = findAgent(String(m.agent || ''));
    if (!hit) return { code: 127, missing: true, out: '', err: '' };
    const args = (Array.isArray(m.args) ? m.args : []).slice(0, 60).map(a => String(a));
    const bin = hit.bin; args.unshift(...hit.pre);
    c.procs = c.procs || new Map(); c.stdins = c.stdins || new Map();
    try {
      return await runProc(bin, args, rootOf(sid), Math.max(5, Math.min(Number(m.timeout) || 1800, 6 * 3600)),
        (k, d) => send(c, { op: 'exec_out', rid: m.id, k, d }), kill => c.procs.set(m.id, kill),
        { env: agentEnv(), onStdin: s => { if (m.stdin) c.stdins.set(m.id, s); else s.end(); } });
    } finally { c.procs.delete(m.id); c.stdins.delete(m.id); }
  },
  async agent_in(sid, m, c) {
    const s = c.stdins && c.stdins.get(m.rid);
    if (!s || s.destroyed) throw fail('gone', 'Агент уже завершился');
    if (m.end) s.end(); else s.write(String(m.d || ''));
    return {};
  },
  async exec_kill(sid, m, c) {
    const kill = c.procs && c.procs.get(m.rid);
    if (kill) kill();
    return { killed: !!kill };
  },
  async data_read(sid, m) {
    const f = await resolveIn(dataRoot(sid), m.path);
    try { return { content: await fsp.readFile(f, 'utf8') }; } catch (e) { if (e.code === 'ENOENT') return { missing: true }; throw e; }
  },
  async data_write(sid, m) {
    const f = await resolveIn(dataRoot(sid), m.path);
    await fsp.mkdir(path.dirname(f), { recursive: true });
    const tmp = f + '.tmp';
    await fsp.writeFile(tmp, String(m.content || ''), { mode: 0o600 });
    await fsp.rename(tmp, f);
    return {};
  },
  async data_append(sid, m) {
    const f = await resolveIn(dataRoot(sid), m.path);
    await fsp.mkdir(path.dirname(f), { recursive: true });
    await fsp.appendFile(f, String(m.content || ''), { mode: 0o600 });
    return {};
  },
  async data_delete(sid, m) {
    const f = await resolveIn(dataRoot(sid), m.path);
    if (f === dataRoot(sid)) throw fail('bad', 'Нельзя удалить всю папку данных');
    await fsp.rm(f, { recursive: true, force: true });
    return {};
  },
  async data_list(sid, m) {
    const f = await resolveIn(dataRoot(sid), m.path);
    try { return { names: await fsp.readdir(f) }; } catch (e) { if (e.code === 'ENOENT') return { names: [] }; throw e; }
  },
  async list(sid, m) {
    const dir = await resolveIn(rootOf(sid), m.path);
    const items = await fsp.readdir(dir, { withFileTypes: true });
    const out = [];
    for (const d of items.slice(0, MAX_LIST)) {
      const full = path.join(dir, d.name);
      try {
        const l = await fsp.lstat(full);
        let isDir = l.isDirectory();
        if (l.isSymbolicLink()) { try { isDir = (await fsp.stat(full)).isDirectory(); } catch (e) { /* битая ссылка */ } }
        out.push({ name: d.name, dir: isDir, link: l.isSymbolicLink(), size: l.size, mtime: Math.floor(l.mtimeMs / 1000),
          mode: '', exec: !WIN && !isDir && !!(l.mode & 0o111) });
      } catch (e) { /* файл пропал во время списка */ }
    }
    return { entries: out, truncated: items.length > MAX_LIST };
  },

  async stat(sid, m) {
    const st = await fsp.stat(await resolveIn(rootOf(sid), m.path));
    return { dir: st.isDirectory(), size: st.size, mtime: Math.floor(st.mtimeMs / 1000) };
  },

  async read(sid, m) {
    const p = await resolveIn(rootOf(sid), m.path);
    const st = await fsp.stat(p);
    if (st.isDirectory()) throw fail('isdir', 'Это папка');
    if (st.size > (m.max || MAX_OUT)) return { too_big: true, size: st.size };
    const buf = await fsp.readFile(p);
    if (buf.subarray(0, 8192).includes(0)) return { binary: true, size: st.size };
    try {
      return { content: new TextDecoder('utf-8', { fatal: true }).decode(buf), mtime: Math.floor(st.mtimeMs / 1000), size: st.size };
    } catch (e) { return { binary: true, size: st.size }; }
  },

  async write(sid, m) {
    const p = await resolveIn(rootOf(sid), m.path);
    if (m.mtime && !m.force) {
      try {
        const cur = Math.floor((await fsp.stat(p)).mtimeMs / 1000);
        if (cur !== Math.floor(m.mtime)) throw fail('changed', 'Файл изменился на компьютере, пока вы его правили');
      } catch (e) { if (e.code !== 'ENOENT') throw e; }
    }
    await fsp.writeFile(p, String(m.content || ''), 'utf8');
    return { mtime: Math.floor((await fsp.stat(p)).mtimeMs / 1000) };
  },

  async mkdir(sid, m) { await fsp.mkdir(await resolveIn(rootOf(sid), m.path), { recursive: true }); return {}; },

  async create(sid, m) { await fsp.writeFile(await resolveIn(rootOf(sid), m.path), '', { flag: 'wx' }); return {}; },

  async rename(sid, m) {
    const root = rootOf(sid);
    const src = await resolveIn(root, m.path), dst = await resolveIn(root, m.to);
    if (same(path.resolve(src), path.resolve(root))) throw fail('bad', 'Открытую папку переименовать нельзя');
    if (fs.existsSync(dst) && !same(src, dst)) throw fail('exists', 'Файл с таким именем уже есть');
    await fsp.rename(src, dst);
    return {};
  },

  async delete(sid, m) {
    const root = rootOf(sid);
    const p = await resolveIn(root, m.path);
    if (same(path.resolve(p), path.resolve(root))) throw fail('bad', 'Открытую папку удалить нельзя');
    await fsp.rm(p, { recursive: true, force: false });
    return {};
  },

  async write_chunk(sid, m) {
    const p = await resolveIn(rootOf(sid), m.path);
    const buf = Buffer.from(m.b64 || '', 'base64');
    if (m.append) await fsp.appendFile(p, buf); else await fsp.writeFile(p, buf);
    return {};
  },

  async read_chunk(sid, m) {
    const p = await resolveIn(rootOf(sid), m.path);
    const fh = await fsp.open(p, 'r');
    try {
      const len = Math.max(0, Math.min(Number(m.len) || 0, 1024 * 1024));
      const buf = Buffer.alloc(len);
      const { bytesRead } = await fh.read(buf, 0, len, Number(m.off) || 0);
      return { b64: buf.subarray(0, bytesRead).toString('base64') };
    } finally { await fh.close(); }
  },

  async exec(sid, m) { return runShell(rootOf(sid), String(m.cmd || ''), Number(m.timeout) || 120); },

  async unzip(sid, m) {
    const root = rootOf(sid);
    const zip = await resolveIn(root, m.path);
    const dir = path.dirname(zip), name = path.basename(zip);
    // Windows 10+ и macOS: tar (bsdtar) понимает zip; Linux: unzip или python3. Пути с «..» оба отбрасывают.
    const cmd = WIN || process.platform === 'darwin' ? `tar -xf "${name}"` : `(unzip -o -q "${name}" || python3 -m zipfile -e "${name}" .)`;
    const r = WIN ? await runProc(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', cmd], dir, 300)
      : await runProc('/bin/sh', ['-c', cmd], dir, 300);
    await fsp.rm(zip, { force: true });
    if (r.code !== 0) throw fail('unzip', 'Не удалось распаковать архив: ' + (r.err || r.out).slice(0, 200));
    return {};
  },

  async term_open(sid, m, c) {
    if (!pty) throw fail('noterm', 'Терминал на этом компьютере недоступен (нет модуля под этот процессор)');
    const root = rootOf(sid);
    const cwd = m.cwd && m.cwd !== '/' ? await resolveIn(root, m.cwd) : root;
    let file, args = [];
    const kind = String(m.kind || '');
    if (WIN) {
      if (kind === 'cmd') file = process.env.ComSpec || 'cmd.exe';
      else if (kind === 'bash') { file = findBash(); args = ['--login', '-i']; if (!file) throw fail('nobash', 'Для bash на Windows установите Git для Windows (git-scm.com)'); }
      else { file = 'powershell.exe'; args = ['-NoLogo']; }          // 19.12 (0.1.6): без заставки — быстрее и чище
    } else if (kind === 'sh') file = '/bin/sh';
    else if (kind === 'bash') { file = findBash(); args = ['-l']; }
    else { file = process.env.SHELL || findBash(); args = ['-l']; }
    let runDir = cwd, runLine = '';
    if (m.run) {
      const f = await resolveIn(root, m.run);
      runDir = path.dirname(f);
      runLine = runner(path.basename(f), kind);
    }
    const t = pty.spawn(file, args, { name: 'xterm-256color', cols: Math.max(20, m.cols | 0), rows: Math.max(5, m.rows | 0), cwd: runDir, env: env() });
    c.terms.set(m.tid, t);
    t.onData(d => send(c, { op: 'term_out', tid: m.tid, d: Buffer.from(d, 'utf8').toString('base64') }));
    t.onExit(() => { c.terms.delete(m.tid); send(c, { op: 'term_exit', tid: m.tid }); });
    if (runLine) setTimeout(() => { try { t.write(runLine + '\r'); } catch (e) { /* закрыли */ } }, 300);
    return {};
  },
};

function runner(name, kind) {
  const ext = path.extname(name).toLowerCase();
  const q = WIN && kind !== 'bash' ? `"${name}"` : `'${name.replace(/'/g, `'\\''`)}'`;
  const map = { '.py': WIN ? 'python' : 'python3', '.js': 'node', '.mjs': 'node', '.ts': 'npx tsx', '.sh': 'bash', '.rb': 'ruby', '.php': 'php', '.go': 'go run', '.ps1': 'powershell -ExecutionPolicy Bypass -File' };
  if (map[ext]) return `${map[ext]} ${q}`;
  if (WIN && kind !== 'bash') return kind === 'cmd' ? `.\\${q}` : `& (Join-Path . '${name.replace(/'/g, "''")}')`;
  return `./${q}`;
}

function runProc(file, args, cwd, timeoutSec, onChunk, onKill, opts = {}) {
  return new Promise((resolve) => {
    let out = '', err = '', done = false;
    let child;
    try { child = spawn(file, args, { cwd, env: opts.env || env(), windowsHide: true }); }
    catch (e) { resolve({ code: -1, out: '', err: String(e.message || e) }); return; }
    const kill = () => {
      if (WIN && child.pid) { try { execFileSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }); } catch (e) { /* уже нет */ } }
      else { try { child.kill('SIGKILL'); } catch (e) { /* уже нет */ } }
    };
    const timer = setTimeout(() => { err += `\n[б.space] команда остановлена: дольше ${timeoutSec} с`; kill(); }, timeoutSec * 1000);
    if (onKill) onKill(kill);
    child.stdin.on('error', () => { /* процесс закрыл ввод раньше */ });
    if (opts.onStdin) opts.onStdin(child.stdin);
    // кусок вывода может разрезать букву UTF-8 пополам — собираем её декодером, а не toString
    const decOut = new StringDecoder('utf8'), decErr = new StringDecoder('utf8');
    // 20.12 (0.1.9): onChunk — вывод сразу по кускам (агенты компаний печатают ответ по ходу, а не в конце)
    child.stdout.on('data', d => { const s = decOut.write(d); if (onChunk) onChunk('out', s); else if (out.length < MAX_OUT) out += s; });
    child.stderr.on('data', d => { const s = decErr.write(d); if (onChunk) onChunk('err', s); else if (err.length < MAX_OUT) err += s; });
    child.on('error', e => { if (!done) { done = true; clearTimeout(timer); resolve({ code: -1, out, err: err + String(e.message || e) }); } });
    child.on('close', code => { if (!done) { done = true; clearTimeout(timer); resolve({ code: code == null ? -1 : code, out, err }); } });
  });
}

async function runShell(root, cmd, timeoutSec) {
  const sh = cmdShell();
  if (!sh) {
    return { code: 127, out: '', err: 'Для команд на Windows нужен Git для Windows (в нём bash): https://git-scm.com/download/win — установите и перезапустите б.space code' };
  }
  return runProc(sh, [shFlag(), cmd], root, Math.max(5, Math.min(timeoutSec, 3600)));
}

// ---------------------------------------------------------------- соединение с сайтом
function send(c, payload) {
  try { if (c.ws && c.ws.readyState === 1) c.ws.send(JSON.stringify(payload)); } catch (e) { /* закрыто */ }
}

function changed() { try { onChange(); } catch (e) { /* окно закрыто */ } }

function killTerms(c) {
  for (const t of c.terms.values()) { try { t.kill(); } catch (e) { /* уже нет */ } }
  c.terms.clear();
}

async function handle(sid, c, raw) {
  let msg;
  try { msg = JSON.parse(raw); } catch (e) { return; }
  if (msg.op === 'ready') { c.state = 'online'; c.error = ''; c.retry = 2000; changed(); return; }
  if (msg.op === 'error') { c.error = String(msg.message || ''); changed(); return; }
  if (msg.op === 'pong') return;
  const t = c.terms.get(msg.tid);
  if (msg.op === 'term_in') { if (t) t.write(String(msg.d || '')); return; }
  if (msg.op === 'term_resize') { if (t) try { t.resize(Math.max(20, msg.cols | 0), Math.max(5, msg.rows | 0)); } catch (e) { /* закрыт */ } return; }
  if (msg.op === 'term_close') { if (t) { try { t.kill(); } catch (e) { /* уже нет */ } c.terms.delete(msg.tid); } return; }
  if (!msg.id || !ops[msg.op]) return;
  try {
    const res = await ops[msg.op](sid, msg, c);
    send(c, { id: msg.id, ok: true, ...res });
  } catch (e) {
    const err = ioErr(e);
    send(c, { id: msg.id, ok: false, code: err.code || '', error: String(err.message || err).slice(0, 300) });
  }
}

function connect(sid) {
  const m = cfg.machines[sid];
  if (!m) return;
  const c = conns[sid] || (conns[sid] = { state: 'offline', error: '', terms: new Map(), retry: 2000 });
  clearTimeout(c.timer);
  clearInterval(c.ping);
  try { if (c.ws) c.ws.close(); } catch (e) { /* уже */ }
  if (typeof WebSocket !== 'function') { c.state = 'error'; c.error = 'Эта версия приложения не умеет веб-сокеты'; changed(); return; }
  let ws;
  try { ws = new WebSocket(m.wsUrl); } catch (e) { c.state = 'offline'; c.error = String(e.message || e); schedule(sid, c); return; }
  c.ws = ws;
  c.state = 'connecting';
  changed();
  ws.onopen = () => {
    send(c, { op: 'auth', token: getToken(m), v: VERSION, platform: process.platform, folder: path.basename(m.folder || ''), shell: describeShell() });
    c.ping = setInterval(() => send(c, { op: 'ping' }), 25000);
  };
  ws.onmessage = (ev) => { handle(sid, c, typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8')); };
  ws.onclose = (ev) => {
    if (c.ws !== ws) return;               // это уже старое соединение
    clearInterval(c.ping);
    killTerms(c);
    for (const kill of (c.procs || new Map()).values()) kill();      // связь оборвалась — агенты без сайта не остаются
    if (ev.code === 4401) { c.state = 'auth'; c.error = c.error || 'Ключ компьютера не подошёл — подключите его заново из IDE'; changed(); return; }
    if (ev.code === 4402) { c.state = 'sub'; c.error = c.error || 'Подписка «Локальная разработка» не действует'; changed(); c.timer = setTimeout(() => connect(sid), 10 * 60 * 1000); return; }
    c.state = 'offline';
    changed();
    schedule(sid, c);
  };
  ws.onerror = () => { /* onclose придёт следом */ };
}

function schedule(sid, c) {
  clearTimeout(c.timer);
  c.timer = setTimeout(() => connect(sid), c.retry);
  c.retry = Math.min(60000, Math.round(c.retry * 1.7));
}

// ---------------------------------------------------------------- для main.js / preload
function init(version, changedCb) {
  VERSION = version;
  onChange = changedCb || (() => {});
  load();
  for (const sid of Object.keys(cfg.machines)) connect(sid);
}

function state() {
  const machines = Object.entries(cfg.machines).map(([sid, m]) => ({
    sid: Number(sid), folder: m.folder, folderName: path.basename(m.folder || ''),
    state: (conns[sid] || {}).state || 'offline', error: (conns[sid] || {}).error || '',
  }));
  return { device: cfg.device, hostname: os.hostname(), platform: process.platform, shell: describeShell(),
    needGit: WIN && !findBash(), terminal: !!pty, machines };
}

// Новый компьютер (или новый ключ после переподключения): сайт выдал sid + ключ, папку человек выбрал сам
function add({ sid, token, wsUrl, folder }) {
  sid = String(Number(sid));
  if (!sid || sid === 'NaN' || !token || !/^wss?:\/\//.test(String(wsUrl)) || !folder || !fs.existsSync(folder)) return false;
  const m = cfg.machines[sid] || {};
  Object.assign(m, { wsUrl: String(wsUrl), folder: path.resolve(folder) });
  setToken(m, String(token));
  cfg.machines[sid] = m;
  save();
  connect(sid);
  return true;
}

function setFolder(sid, folder) {
  sid = String(Number(sid));
  const m = cfg.machines[sid];
  if (!m || !folder || !fs.existsSync(folder)) return false;
  m.folder = path.resolve(folder);
  save();
  const c = conns[sid];
  if (c) { killTerms(c); send(c, { op: 'folder', folder: path.basename(m.folder) }); }
  directKillFor(sid);
  changed();
  return true;
}

function remove(sid) {
  sid = String(Number(sid));
  const c = conns[sid];
  if (c) { clearTimeout(c.timer); clearInterval(c.ping); killTerms(c); try { c.ws.close(); } catch (e) { /* уже */ } delete conns[sid]; }
  directKillFor(sid);
  delete cfg.machines[sid];
  save();
  changed();
  return true;
}

function shutdown() {
  for (const c of Object.values(conns)) { for (const kill of (c.procs || new Map()).values()) kill(); killTerms(c); try { c.ws.close(); } catch (e) { /* уже */ } }
  for (const tid of [...direct.terms.keys()]) directClose(tid);
}

// 19.12 (0.1.7): терминалы «Моего компьютера» ПРЯМО в окне приложения — node-pty ↔ IDE через IPC, мимо сервера
// (раньше каждое нажатие шло на сервер в Германии и обратно). Только для компьютера, который сейчас на связи с сайтом
// (сервер его принял — значит, подписка действует); папка и оболочки — те же, что у term_open.
const direct = { terms: new Map(), ws: null, sids: new Map() };
async function directOpen(sender, o) {
  const sid = String(Number(o && o.sid));
  if (!cfg.machines[sid] || !conns[sid] || conns[sid].state !== 'online') throw fail('offline', 'Компьютер не на связи с б.space');
  const tid = String(o.tid || '').replace(/[^\w-]/g, '').slice(0, 40);
  if (!tid || direct.terms.has(tid)) throw fail('tid', 'Неверный номер терминала');
  if (direct.terms.size >= 12) throw fail('many', 'Слишком много терминалов');
  // send(c, …) пишет в c.ws — подставляем «веб-сокет», который отдаёт вывод окну
  const c = { terms: direct.terms, ws: { readyState: 1, send: (txt) => { try { if (!sender.isDestroyed()) sender.send('bcode:lt', txt); } catch (e) { /* окно закрыто */ } } } };
  await ops.term_open(sid, { tid, kind: o.kind, cols: o.cols, rows: o.rows, cwd: o.cwd, run: o.run }, c);
  direct.sids.set(tid, sid);
  return { tid };
}
function directInput(tid, d) { const t = direct.terms.get(String(tid)); if (t) try { t.write(String(d || '')); } catch (e) { /* закрыт */ } }
function directResize(tid, cols, rows) {
  const t = direct.terms.get(String(tid));
  if (t) try { t.resize(Math.max(20, cols | 0), Math.max(5, rows | 0)); } catch (e) { /* закрыт */ }
}
function directClose(tid) {
  const t = direct.terms.get(String(tid));
  if (t) { try { t.kill(); } catch (e) { /* уже нет */ } direct.terms.delete(String(tid)); }
  direct.sids.delete(String(tid));
}
function directKillFor(sid) {                        // компьютер отключили / сменили папку — его терминалы закрываем
  for (const [tid, s] of direct.sids) if (s === String(sid)) directClose(tid);
}

// 20.12 (0.1.8): чтение папки и файлов «Моего компьютера» прямо из окна (без сервера в Германии) — дерево и открытие
// файлов как в VS Code. Только чтение (list / read / stat) и только у компьютера, который на связи с сайтом (подписка
// действует); правки и команды по-прежнему идут через сайт. Папка — та же, выход за неё — так же запрещён (resolveIn).
const DIRECT_OPS = new Set(['list', 'read', 'stat']);
async function directOp(o) {
  const sid = String(Number(o && o.sid));
  if (!cfg.machines[sid] || !conns[sid] || conns[sid].state !== 'online') throw fail('offline', 'Компьютер не на связи с б.space');
  if (!DIRECT_OPS.has(o.op)) throw fail('bad', 'Недоступно');
  try { return await ops[o.op](sid, { path: String(o.path || '/'), max: MAX_OUT }); }
  catch (e) { throw ioErr(e); }
}

module.exports = { init, state, add, setFolder, remove, shutdown, directOpen, directInput, directResize, directClose, directKillFor, directOp, findAgent };
