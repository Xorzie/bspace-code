// Live-агент: управление компьютером (25.12, решения Ильи). У агентов свои мышь и клавиатура, отдельные от человека (input.js): он работает
// дальше, как работал. Они одни на двоих — у главного или у второго агента. Сказал «стоп», нажал «Стоп» или Ctrl+Alt+S — управление сразу
// кончается. Человек сам что-то нажимал — агент узнаёт об этом и о кадрах, но не о том, что именно. Включается отдельным согласием.
//   input(строки) → [способ] — сделать;  display() → { x, y, w, h } экрана в координатах ввода и { act: { w, h } } снимка;
// Игры (play): ходы по времени. Сначала своими нажатиями; игра их не видит — настоящими мышью и клавиатурой человека, но только после его «да»
// (ask), и стоит ему их тронуть — они снова его. Хвост хода доигрывается, пока агент думает над следующим.
// Окно агента (27.12): открыл программу или взял окно — работает в нём позади человека; снимок — само это окно и список его кнопок (view), точки
// нажатий — по этому снимку. cut() — человек заговорил: оставшиеся действия не делаем, сначала слушаем.
//   inside(название) → помощник внутри игры (mine.js) или null;  ask() → да / нет;  cancel() — прервать ход;  mode(настоящие?) — подпись на рамке;  clip(с, по) → кадры хода;  num() — номер кадра сейчас;  look() → кадр «сейчас»;  show(имя | null) — рамка вокруг экрана;  point(точка) — свой курсор агента на ней
'use strict';

const MAX_ACTIONS = 15, MAX_MANY = 100, MAX_STEPS = 12, MAX_MS = 5000, TAIL = 900;       // TAIL — сколько хода доигрывается, пока модель думает
const VK = { ctrl: 17, control: 17, shift: 16, alt: 18, win: 91, super: 91, cmd: 17, meta: 91, enter: 13, return: 13, esc: 27, escape: 27, tab: 9, space: 32, backspace: 8, delete: 46, del: 46, insert: 45,
  home: 36, end: 35, pageup: 33, pagedown: 34, left: 37, up: 38, right: 39, down: 40, capslock: 20, printscreen: 44, menu: 93, '-': 189, '=': 187, '+': 187, ',': 188, '.': 190, '/': 191, ';': 186, "'": 222, '[': 219, ']': 221, '\\': 220, '`': 192 };
for (let i = 1; i <= 12; i++) VK['f' + i] = 111 + i;
const vk = (k) => VK[k] || (/^[a-z0-9]$/.test(k) ? k.toUpperCase().charCodeAt(0) : 0);        // код клавиши, а не буква: раскладка не важна

// Похоже на номер карты (13–19 цифр, сходится по Луну) — такое не печатаем никогда
function card(text) {
  return (String(text).match(/\d(?:[ -]?\d){12,18}/g) || []).some(x => {
    const d = x.replace(/\D/g, '').split('').reverse().map(Number);
    return d.reduce((s, n, i) => s + (i % 2 ? (n * 2 > 9 ? n * 2 - 9 : n * 2) : n), 0) % 10 === 0;
  });
}

class Control {
  constructor(d) { Object.assign(this, { wait: (ms) => new Promise(r => setTimeout(r, ms)), show: () => {}, pointer: () => {}, num: () => 0, onHalt: () => {}, ask: async () => false, inside: async () => null, cancel: () => {}, mode: () => {}, clip: () => [], cut: () => false, settle: () => this.wait(500), work: () => {} }, d); this.view = null; this.holder = null; this.run = 0; this.user = null; this.game = null; this.mine = null; this.gameOk = false; this.late = ''; }

  take(who, name) {
    if (this.holder && this.holder !== who) return false;
    if (!this.holder) { this.holder = who; this.user = null; this.run++; this.show(name || who); }
    return true;
  }
  release(who) { if (!this.holder || (who && this.holder !== who)) return; this.holder = null; this.view = null; this.run++; if (this.game) { this.game = null; if (this.mine) { this.mine.cancel(); this.mine.run(['r']).catch(() => {}); } else this.cancel(); } this.show(null); }
  halt(why) { const who = this.holder; if (!who) return; this.why = why; this.release(); this.onHalt(who, why); }

  touched(kind) {                       // человек сам нажимал (mouse | keys): запоминаем только вид и кадры; take — забрал мышь у игры
    if (kind === 'take') { this.halt('taken'); return; }
    const n = this.num();
    if (!this.user) this.user = { from: n, to: n };
    this.user.to = n; this.user[kind] = true;
  }
  news() {                              // что сказать агенту о человеке; один раз
    const u = this.user;
    this.user = null;
    return u ? ` Человек в это время сам ${[u.mouse && 'двигал мышь', u.keys && 'нажимал клавиши'].filter(Boolean).join(' и ')} (кадры ${u.from === u.to ? u.to : `${u.from}-${u.to}`}): экран мог измениться и из-за него.` : '';
  }

  point(x, y, scale) {
    const v = this.view, d = v ? { ...v, act: v.shot || {} } : this.display();
    if (v && !v.shot) throw new Error('окна ты ещё не видел: нажми по надписи (name без x и y) или закончи этот вызов — придёт снимок');
    const w = scale || d.act.w, h = scale || d.act.h;
    if (![x, y].every(Number.isFinite) || x < 0 || y < 0 || x > w || y > h) throw new Error(`точка ${x}, ${y} вне снимка ${w}×${h}`);
    return { x: Math.round(d.x + x / w * (d.w - 1)), y: Math.round(d.y + y / h * (d.h - 1)) };
  }

  lines(a, scale) {                     // действие → строки для input.js и куда встанет курсор агента
    const go = (x, y) => this.point(+x, +y, scale), b64 = (s) => (s ? Buffer.from(s, 'utf8').toString('base64') : '-');
    const btn = a.button === 'right' ? 'r' : a.button === 'middle' ? 'c' : 'l';
    if (a.do === 'move') { const p = go(a.x, a.y); return { out: [`h ${p.x} ${p.y}`], p }; }
    if (a.do === 'click' && a.x == null && a.y == null) {
      const n = String(a.name || '').trim().slice(0, 200);
      if (!n) throw new Error('нужна надпись или точка');
      return { out: [`c - - ${btn} ${Math.min(3, Math.max(1, a.count | 0 || 1))} ${b64(n)}`], name: n };
    }
    if (a.do === 'clicks') {
      const names = Array.isArray(a.names) ? a.names.map(x => String(x).trim()).filter(Boolean) : [], pts = Array.isArray(a.points) ? a.points : [], list = names.length ? names.map(b64) : pts.map(q => { const p = go((q || [])[0], (q || [])[1]); return `${p.x},${p.y}`; });
      if (!list.length || list.length > MAX_MANY) throw new Error(`в пачке от 1 до ${MAX_MANY} нажатий`);
      return { out: [`m ${names.length ? 'n' : 'p'} ${Math.max(0, Math.min(1000, a.gap | 0))} ${list.join(';')}`], many: list.length };
    }
    if (a.do === 'click') { const p = go(a.x, a.y); return { out: [`c ${p.x} ${p.y} ${btn} ${Math.min(3, Math.max(1, a.count | 0 || 1))} ${b64(String(a.name || '').trim().slice(0, 200))}`], p, name: String(a.name || '').trim() }; }
    if (a.do === 'drag') { const p = go(a.x, a.y), u = go(a.x2, a.y2); return { out: [`g ${p.x} ${p.y} ${u.x} ${u.y}`], p: u }; }
    if (a.do === 'scroll') { const p = go(a.x, a.y), n = (v) => Math.max(-30, Math.min(30, Math.round(+v || 0))); return { out: [`w ${p.x} ${p.y} ${n(a.dx)} ${n(-a.dy)}`], p }; }
    if (a.do === 'type') {
      const s = String(a.text || '').slice(0, 4000);
      if (card(s)) throw new Error('номера карт не печатаю — пусть человек введёт сам');
      return { out: s ? ['t ' + b64(s)] : [] };
    }
    if (a.do === 'key') {
      const s = String(a.keys || '').toLowerCase().trim(), keys = (s === '+' ? ['+'] : s.split(/\s*\+\s*/)).map(vk);
      if (!keys.length || keys.some(k => !k)) throw new Error(`не знаю клавиши «${a.keys}»`);
      return { out: ['k ' + keys.join(',')] };
    }
    if (a.do === 'open') { const s = String(a.text || '').trim().slice(0, 1000); if (!s) throw new Error('не сказано, что открыть'); return { out: ['o ' + b64(s)] }; }
    if (a.do === 'window') { const s = String(a.name || a.text || '').trim().slice(0, 300); if (!s) throw new Error('не сказано, какое окно'); return { out: ['a ' + b64(s)] }; }
    if (a.do === 'wait') return { out: [], ms: Math.min(10000, Math.max(0, +a.ms || 1000)) };
    throw new Error(`не знаю действия «${a.do}»`);
  }

  // Ход игры → программа для input.js. Внутри шага всё сразу, шаги друг за другом; hold остаётся зажатым до следующего хода
  program(a, scale, mine) {
    const out = [], keysOf = (s) => String(s || '').toLowerCase().split(/[\s+]+/).filter(Boolean).map(k => { const v = vk(k); if (!v) throw new Error(`не знаю клавиши «${k}»`); if (v === 91) throw new Error('клавишу Win не нажимаю'); return v; });
    const BTN = { left: 0, right: 1, middle: 2 }, num = (v, m) => Math.max(-m, Math.min(m, Math.round(+v || 0)));
    const split = (s) => { const w = String(s || '').toLowerCase().split(/[\s+]+/).filter(Boolean); return { b: w.filter(x => /^mouse_(left|right|middle)$/.test(x)).map(x => BTN[x.slice(6)]), k: keysOf(w.filter(x => !/^mouse_/.test(x)).join(' ')) }; };
    const hold = split(a.hold), was = this.game || { k: [], b: [] }, steps = (Array.isArray(a.steps) ? a.steps : []).slice(0, MAX_STEPS), first = steps[0] ? split(steps[0].keys) : { k: [], b: [] };
    for (const k of was.k) if (!hold.k.includes(k) && !first.k.includes(k)) out.push(`U ${k}`);
    for (const b of was.b) if (!hold.b.includes(b) && !first.b.includes(b)) out.push(`B ${b} 0`);
    let total = 0;
    for (const s of steps) {
      const { k, b } = split(s.keys), ms = Math.max(30, Math.min(MAX_MS, Math.round(+s.ms || 80))), turn = Array.isArray(s.turn) ? [num(s.turn[0], 8000), num(s.turn[1], 8000)] : [0, 0];
      if (s.x != null && s.y != null) { if (mine) out.push('A ' + mine.point(+s.x, +s.y, scale || mine.shot.w, scale || mine.shot.h).join(' ')); else { const p = this.point(+s.x, +s.y, scale); out.push(`A ${p.x} ${p.y}`); this.pointer(p); } }
      if (s.text) { const x = String(s.text).slice(0, 500); if (card(x)) throw new Error('номера карт не печатаю'); out.push('T ' + Buffer.from(x, 'utf8').toString('base64')); }
      k.forEach(v => out.push(`D ${v}`)); b.forEach(v => out.push(`B ${v} 1`));
      if (s.wheel) out.push(`W ${-num(s.wheel, 30)}`);
      out.push(turn[0] || turn[1] ? `M ${turn[0]} ${turn[1]} ${ms}` : `S ${ms}`);
      k.filter(v => !hold.k.includes(v)).reverse().forEach(v => out.push(`U ${v}`)); b.filter(v => !hold.b.includes(v)).forEach(v => out.push(`B ${v} 0`));
      total += ms;
    }
    if (total > 15000) throw new Error('ход длиннее 15 секунд: сделай короче и посмотри, что вышло');
    hold.k.forEach(v => out.push(`D ${v}`)); hold.b.forEach(v => out.push(`B ${v} 1`));
    if (!out.length) out.push('S 30');
    return { line: out.join(';'), hold, total };
  }

  async play(who, a, { name, scale } = {}) {
    if (!this.allowed()) return { text: 'Человек не разрешал управлять компьютером. Разрешить можно в окне fly: «Управлять компьютером».' };
    if (!this.take(who, name)) return { text: 'Компьютером сейчас управляет другой агент.' };
    const run = this.run, stopped = () => ({ halted: true, text: this.why === 'taken' ? 'Человек взял мышь или клавиатуру — игру отдал ему, всё зажатое отпущено. Без его просьбы не продолжай.' : 'Игру остановил человек. Без его просьбы не продолжай.' });
    this.why = '';
    try {
      if (a.window) this.view = null;
      if (a.window) this.mine = a.real ? null : await this.inside(String(a.window).slice(0, 300));        // игра на Java — играем изнутри, экран и мышь свободны
      if (run !== this.run) return stopped();
      const mine = a.real ? null : this.mine, input = mine ? (l) => mine.run(l) : this.input, p = this.program(a, scale, mine), real = !!a.real;
      if (a.window && !mine) await this.input(['s ' + Buffer.from(String(a.window).slice(0, 300), 'utf8').toString('base64')]);
      if (run !== this.run) return stopped();
      if (real && !this.gameOk) {                              // один раз, пока Live включён; мышь тронули — после «продолжай» второй раз не спрашиваем
        const ok = await this.ask();
        if (run !== this.run) return stopped();
        if (!ok) return { text: 'Человек не разрешил брать его мышь и клавиатуру для игры. Не проси снова, предложи другое.' };
        this.gameOk = true;
      }
      this.mode(real, !!mine);
      if (this.tail) await this.tail;                          // прошлый ход доигрывается
      if (run !== this.run) return stopped();
      this.game = p.hold;
      await input([`f ${real ? 'r' : 'w'}`]);
      if (run !== this.run) return stopped();
      const from = this.num(), go = input([`p ${p.line}`]);
      let err = '', over = false;
      this.tail = go.then(() => {}, (e) => { err = e.message || String(e); if (over && err !== 'taken' && run === this.run) this.late = err; }).finally(() => { this.tail = null; });
      await Promise.race([this.tail, this.wait(Math.max(200, p.total - TAIL))]);
      if (run !== this.run) return stopped();
      if (err) { this.game = null; if (err === 'taken') { this.why = 'taken'; return stopped(); } return { text: `Ход не вышел: ${err}.` }; }
      if (this.late) { const l = this.late; this.late = ''; return { text: `Прошлый ход оборвался: ${l}.` }; }
      over = true;
      const left = this.tail ? 1 : 0;
      if (!left) await this.wait(120);
      if (run !== this.run) return stopped();
      const shots = this.clip(from, this.num(), !!mine);
      return { shots, playing: true, text: `Ход сделан${left ? ', последняя секунда ещё идёт' : ''}. ${shots.length && mine ? `Кадры хода по порядку: ${shots.length}, последний — сейчас. Это само окно игры: на экране у человека может быть другое, он работает дальше.` : shots.length ? `Кадры хода по порядку: ${shots.map(s => s.ids[s.ids.length - 1]).join(', ')}, последний — сейчас.` : 'Запись экрана выключена, результат не видно.'}${real ? '' : this.news()}` };
    } catch (e) { return run !== this.run ? stopped() : { text: `Ход не вышел: ${e.message || e}.` }; }
  }

  // → { text, shot? }. Действия по порядку; первое неудачное останавливает остальные. После — кадр того, что получилось
  async act(who, args, { name, scale, gate } = {}) {
    if (!this.allowed()) return { text: 'Человек не разрешал управлять компьютером. Разрешить можно в окне fly: «Управлять компьютером».' };
    if (!this.take(who, name)) return { text: 'Компьютером сейчас управляет другой агент. Второму мышь не дадим, пока первый не закончит.' };
    const run = this.run, list = Array.isArray(args.actions) ? args.actions.slice(0, MAX_ACTIONS) : [];
    let done = 0, err = list.length ? '' : 'список действий пуст', cut = false;
    const notes = [], un = (b) => (!b || b === '-' ? '' : Buffer.from(b, 'base64').toString('utf8')), alike = (a, b) => { a = a.toLowerCase(); b = b.toLowerCase(); return a.includes(b) || b.includes(a); };
    for (const a of list) {
      if (done && this.cut()) { cut = true; break; }
      if (gate && !(await gate(a))) { cut = true; break; }        // человек не договорил, а это уже не вернуть (soft.js)
      if (run !== this.run) break;
      try {
        const l = this.lines(a || {}, scale);
        if (l.p && !this.view) this.pointer(l.p);
        const [how, title] = String(((l.out.length && await this.input(l.out)) || [])[0] || '').split(' ');
        if (run === this.run && (a.do === 'open' || a.do === 'window') && title) { this.view = { title: un(title) }; notes.push(`Твоё окно: «${this.view.title}».`); this.work(this.view.title); }
        else if (a.do === 'open' && how === 'open') notes.push('Команда на открытие ушла, но нового окна пока не видно.');
        else if (l.name && title && !alike(un(title), l.name)) notes.push(`Надписи «${l.name.slice(0, 60)}» рядом с точкой нет, нажал на «${un(title)}».`);
        else if (l.many) notes.push(`Пачка: ${l.many} нажатий за ${title} мс.`);
        if (run !== this.run) break;
        if (l.ms) await this.wait(l.ms);
        done++;
      } catch (e) { err = e.message || String(e); break; }
      if (run !== this.run) break;
    }
    if (run !== this.run) return { text: `Управление остановил человек, сделано действий: ${done} из ${list.length}. Без его просьбы не продолжай.`, halted: true };
    if (this.view) await this.see().catch(() => { this.view = null; }); else await this.settle();       // дать экрану перерисоваться — не дольше, чем он меняется
    if (run !== this.run) return { text: `Управление остановил человек, сделано действий: ${done} из ${list.length}. Без его просьбы не продолжай.`, halted: true };
    const v = this.view, shot = v ? v.shot : this.look(), all = list.length;
    return { shot, cut, text: `${cut ? `Сделано ${done} из ${all}: человек заговорил, остальное не делал.` : err ? `Сделано ${done} из ${all}, дальше не вышло: ${err}.` : `Сделано: ${done}.`}${notes.length ? ' ' + notes.join(' ') : ''}${!shot ? ' Запись экрана выключена, результат не видно.' : v ? ` Снимок твоего окна «${v.title}» — в следующем сообщении, точки нажатий — по нему.${v.items ? `\nЧто в окне (вид, надпись, точка):\n${v.items}` : ''}` : ` Экран после — кадр ${shot.ids[0]}, он в следующем сообщении.`}${this.news()}` };
  }

  // Снимок окна агента. Окно закрылось — дальше снова весь экран
  async see() {
    const [, title, x, y, w, h, iw, ih, jpg, els] = String((await this.input(['v']))[0] || '').split(' ');
    if (!jpg) { this.view = null; this.work(''); return null; }
    const t = (b) => (b === '-' ? '' : Buffer.from(b, 'base64').toString('utf8')), name = t(title);
    this.view = { title: name, x: +x, y: +y, w: +w, h: +h, items: t(els || '-').split('\n').filter(Boolean).map(l => { const [k, n, a, b] = l.split('\t'); return a === '-' ? `${k} «${n}»` : `${k} «${n}» ${a}, ${b}`; }).join('\n'),
      shot: { ids: [this.num()], name: `[твоё окно «${name}», сейчас · ${iw}×${ih}]`, w: +iw, h: +ih, url: 'data:image/jpeg;base64,' + jpg } };
    return this.view.shot;
  }
}

module.exports = { Control, card };
