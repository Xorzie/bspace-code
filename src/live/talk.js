// Live-агент: сам разговор. Без Electron и без звука — всё приходит снаружи, поэтому проверяется обычным Node (tools/test_live_talk.js).
//   engine — say(id, text, lang), hush();  frames — экран (frames.js) или null;  turn(body, onEvent, signal) — шаг на сервере;
//   task(title, task, onEvent) — поручить агенту IDE;  control — мышь и клавиатура (control.js);  image(путь) — картинка с диска для отчёта
//   второго агента (helper.js);  past(запрос) — прошлые разговоры;  answerTask(…) — ответить агенту IDE;  ui(событие) — показать;  opts() — настройки сейчас;  save(история, номер последней реплики).
// Что видит модель (25.12, Илья): «[#7] Сможешь пожалуйста [28-99] сделать мне [100-121] сайт [122-160] [договорил]». Номера реплик и кадров
// постоянные, новое только дописывается. Агент работает мышью, а человек заговорил — работа не обрывается: слова приходят перед следующим
// шагом с пометкой [ещё говорит], вслух агент в это время молчит, а конец речи отмечает [договорил].
// 28.12 (Илья): просьбу сделать что-то на экране начинаем выполнять, не дожидаясь конца речи (begin): обратимое — сразу, остальное ждёт (settled).
'use strict';

const T = require('./text');
const { parts } = require('./frames');
const { Helper, look, thin } = require('./helper');
const { soft } = require('./soft');

const MAX_STEPS = 8, MAX_ACT_STEPS = 60, MAX_PLAY_STEPS = 600;
const KEEP = { max: 1200, chars: 700000 }, LEAVE = { max: 600, chars: 300000 };   // крайняя защита; обычно раньше приходит сводка
const COMPACT_AT = .85, COMPACT_NOW = .95, TAIL = .2;       // доли лимита контекста: сводка в паузе; прямо посреди работы; сколько последнего оставить дословно
const YES = /^(да|давай|можно|играй|играть|разрешаю|конечно|ок|окей|yes|ok|sure|play)$/, NO = /^(нет|нельзя|не|no|стоп|стой)$/;
// Обещал, но ничего не вызвал (27.12: «уже делаю» три раза подряд, а на компьютере тишина)
const PROMISE = /(^|[^\p{L}])(делаю|открываю|открою|запускаю|запущу|нажимаю|нажму|печатаю|напечатаю|пишу|напишу|ищу|найду|закрываю|закрою|включаю|включу|перехожу|переключаю|выполняю|сделаю|поручил|поручаю|передал|opening|launching|clicking|typing|i'll|i will|doing it)(?![\p{L}])/iu;
const QUIET_WORK = 25000;                   // работая молчит; дольше — одна короткая фраза, чтобы человек не гадал
const AROUND = { ms: 25000, chars: 900 };   // сколько чужой речи рядом прикладываем к реплике
const GAP = 800;                            // мс тишины между словами — новая метка кадров, даже если слов меньше трёх
const HUSH_MS = 350;                       // человек говорит поверх агента дольше этого — агент замолкает совсем, не дожидаясь конца фразы
const MAX_BEGINS = 3;                       // сколько раз за одну реплику пробуем начать, не дослушав
const DRAFT_MS = 900, MAX_DRAFTS = 3;       // «Быстро»: через сколько тишины готовить ответ заранее и сколько раз за реплику

const withShots = (text, shots) => (shots.length ? [{ type: 'text', text }, ...parts(shots)] : text);

class Talk {
  constructor(d) {
    Object.assign(this, { now: Date.now, setTimeout, clearTimeout, save: () => {} }, d);
    this.history = d.history || [];
    this.heard = [];                    // фразы текущей реплики: { text — с метками кадров, plain, who, sound }
    this.count = d.count || 0;          // сколько реплик человека было: номер [#n] у каждой свой и не меняется
    this.no = 0;                        // номер текущей реплики
    this.given = 0;                     // сколько её фраз модель уже получила («ещё говорит»)
    this.inbox = [];                    // реплики, сказанные, пока агент работает мышью, — получит перед следующим шагом
    this.notes = [];                    // итоги задач и отчёты { text, shots }, ждут паузы в разговоре
    this.scale = 0;
    this.used = 0; this.limit = Infinity;      // контекст, токенов: занято после последнего ответа и предел (сайт)
    this.archive = [];                  // реплики человека, ушедшие в сводку: их всё ещё можно передать второму агенту дословно
    this.model = '';
    this.run = null;                    // идущий ответ { ac, voice, chat, spoke }
    this.speech = false;
    this.startedAt = 0;
    this.sayId = this.played = 0;       // последняя фраза, отданная голосу, и последняя доигранная
    this.people = new Set();
    this.around = [];                   // кто-то говорит рядом: { at, text, who, sound } — уйдёт модели вместе со следующей репликой человека
    this.spokeAt = 0; this.talkEnd = 0; this.ack = null;
    this.draft = null;                  // «Быстро»: ответ, который готовится, пока идёт пауза { text, events, on, done, ac }
    this.drafts = 0;
    this.begins = 0; this.ends = [];    // начатое до конца речи и то, что ждёт её конца
    this.hold = new Map();              // озвученное заранее: номер фразы → звук (или null, пока готовится)
    if (this.control) {
      this.helper = new Helper({ turn: (...a) => this.turn(...a), control: this.control, frames: () => this.frames, image: d.image || (async () => null), ui: (e) => this.ui(e) });
      this.control.ask = () => new Promise((res) => {        // «Играть?» — кнопкой в окошке или голосом; молчит минуту — нет
        const t = this.setTimeout(() => done(false), 60000), done = this.asked = (ok) => { if (this.asked !== done) return; this.asked = null; this.clearTimeout(t); this.ui({ t: 'asked' }); res(ok); };
        this.ui({ t: 'ask-game' });
      });
      this.control.cut = () => this.heard.length > this.given || this.inbox.length > 0;      // заговорил — остальные действия вызова не делаем
      this.control.onHalt = (who, why) => { if (this.asked) this.asked(false); this.ui({ t: 'halt', why }); if (who === 'helper') this.helper.stop('управление остановил человек'); };
    }
  }

  get talking() { return !!this._talking; }             // говорит вслух; слуху это важно: см. over в hear.js
  set talking(on) { if (!!on === !!this._talking) return; this._talking = !!on; if (this.engine.over) this.engine.over(!!on); }

  set(state) { if (state !== this.state) { this.state = state; this.ui({ t: 'state', s: state }); } }
  busy() { return !!this.run || !!this.talking; }       // думает или ещё договаривает вслух
  working() { return !!this.run && !!this.run.acted; }  // работает мышью и клавиатурой: речь человека его не обрывает
  hearing() { return this.speech || this.heard.length > 0; }
  open() { return this.given > 0 && this.heard.length > 0; }       // модель уже получила начало реплики, а человек ещё не договорил
  idle() { this.set(this.speech ? 'hearing' : 'listening'); }

  // --- человек говорит ---
  onSpeech() {                          // детектор услышал голос
    this.speech = true;
    this.clearTimeout(this.endTimer); this.clearTimeout(this.draftTimer);
    if (!this.startedAt) { this.startedAt = this.now(); if (this.frames) this.frames.hold(); this.limits(); }
    if (this.busy()) {                                     // сразу тише, а говорит дальше — молчим; если это был кашель или эхо — продолжим с того же слова
      this.ui({ t: 'hush', on: true });
      this.clearTimeout(this.hushTimer);
      if (this.talking) this.hushTimer = this.setTimeout(() => { if (this.speech && this.talking) this.ui({ t: 'hold' }); }, HUSH_MS);
    }
    else this.set('hearing');
  }

  onPhrase(p) {                         // { tokens, times, at — начало фразы (мс), who, sound } — фраза распознана
    const words = T.join(T.clean(T.toWords(p.tokens || [], p.times || []).map(x => ({ w: x.w, at: p.at + x.t * 1000, end: p.at + x.e * 1000 + 120 }))), this.opts().terms);
    if (words.length && !this.echo(words)) {
      if (words.length <= 4 && this.asked && words.some(x => YES.test(T.bare(x.w)) || NO.test(T.bare(x.w)))) { this.asked(!words.some(x => NO.test(T.bare(x.w)))); if (!this.speech) this.quiet(); return; }      // ответ на «Играть?»
      const stop = T.isStop(words);
      if (stop && this.control && this.control.holder) this.halt();
      else if (this.busy() && !stop && (p.sound || T.isSoft(words))) {          // «ага», «а?», шум — не перебиваем: он договорит
        if (this.talking && !p.sound) this.ack = { at: this.now(), p };         // но если он закончит вопросом, это и был ответ
        if (!this.speech) this.quiet(); else this.ui({ t: 'hush', on: false });
        return;
      }
      else if (this.working()) this.mute();
      else if (this.busy()) this.interrupt();
      this.set('hearing');
      if (p.who) this.people.add(p.who);
      this.dropDraft();                                    // человек продолжил — заготовленный ответ уже не к месту
      this.heard.push({ at: p.at || 0, text: this.tagged(words), plain: words.map(x => x.w).join(' '), who: p.who, sound: p.sound });
      this.ui({ t: 'heard', text: this.plain() });
      if (this.working()) this.nudge(); else this.begin();
    }
    if (!this.speech) this.quiet();
  }

  // Просьба уже понятна, а человек ещё говорит: отдаём модели начало. Что вернуть нельзя, подождёт конца речи (settled)
  begin() {
    if (!this.control || !this.opts().control || this.opts().early === false || this.control.holder || this.busy() || this.compacting || this.begins >= MAX_BEGINS) return;
    const fresh = this.heard.slice(this.given).map(h => h.plain).join(' ');
    if (!T.DO.test(fresh) || T.HANGING.test(fresh)) return;
    this.begins++;
    const n = this.takeNotes(), text = n.text + this.compose(false);
    this.given = this.heard.length;
    if (!this.opts().fast && this.frames) n.shots.push(...look(this.frames, {}, true, this.history).shots);
    this.push({ role: 'user', content: withShots(text, n.shots) });
    this.answer(null, true);
  }
  // Ждём, пока человек договорит. → true — ничего нового он не сказал, можно делать задуманное
  settled() { return this.open() ? new Promise(res => this.ends.push(res)) : Promise.resolve(this.heard.length <= this.given && !this.inbox.length); }

  // Рядом говорит кто-то другой или играет видео. Само по себе ничего не запускает и не обрывает
  onAround(e) {
    const words = T.clean(T.toWords(e.tokens || [], []).map(x => ({ w: x.w })));
    if (words.length && this.echo(words, .5)) return;
    if (!words.length && !e.sound) return;
    const text = T.terms(words.map(x => x.w).join(' '), this.opts().terms), last = this.around[this.around.length - 1];
    if (e.sound && last && last.sound === e.sound && !text) return;
    if (e.who) this.people.add(e.who);
    this.around.push({ at: e.at || 0, text, who: e.who || 0, sound: e.sound || '' });
    while (this.around.length > 40) this.around.shift();
  }
  nearby() {                            // чужие слова, которые относятся к этой реплике: незадолго до неё и во время
    const from = (this.startedAt || this.now()) - AROUND.ms, l = this.around.filter(a => a.at >= from);
    this.around = [];
    let n = 0;
    return l.reverse().filter(a => (n += a.text.length + 20) <= AROUND.chars).reverse();
  }

  // Человек заговорил, пока агент думает над следующим действием: не ждём, а начинаем шаг заново — уже с его словами. Один раз за реплику
  nudge(force) {
    const run = this.run;
    if (!run || !run.step || (!force && run.nudged === this.no && this.no)) return;
    run.again = true; run.nudgedNow = true;
    run.step.abort();
  }

  // Метка после каждых 1–3 слов. Ставится один раз, когда фраза распознана, и больше не меняется
  tagged(words) {
    let out = '', from = 0;
    words.forEach((x, i) => {
      const next = words[i + 1];
      if (next && i - from < 2 && next.at - x.end < GAP) return;
      out += words.slice(from, i + 1).map(w => w.w).join(' ') + ' ' + (this.frames ? this.frames.tag(x.end) + ' ' : '');
      from = i + 1;
    });
    return T.terms(out.trim(), this.opts().terms);
  }

  // Микрофон услышал самого агента из колонок (эхо убирает Chromium, но не всегда): почти все слова — из его же ответа
  echo(words, part = .7) {
    if ((!this.talking && this.now() - this.talkEnd > 3000) || words.length < 2) return false;
    const mine = new Set((this.aloud || '').split(/\s+/).map(T.bare));
    return words.filter(x => mine.has(T.bare(x.w))).length >= words.length * part;
  }

  onQuiet() { this.speech = false; this.clearTimeout(this.hushTimer); this.quiet(); }

  quiet() {
    if (this.speech) return;
    this.clearTimeout(this.endTimer); this.clearTimeout(this.draftTimer);
    if (!this.heard.length) {                              // кашель, стук: ничего не сказали
      this.reset();
      if (this.busy()) this.ui({ t: 'hush', on: false }); else this.idle();
      return;
    }
    const plain = this.plain(), full = this.opts().pause, pause = 1000 * (this.working() && !this.run.early ? Math.min(full, 1.5) : T.done(plain, plain.split(/\s+/).length) ? Math.min(full, 2) : full);      // законченная короткая просьба или вопрос — отвечаем раньше (27.12: «очень долго»)
    this.endTimer = this.setTimeout(() => this.finish(), pause);
    if (this.opts().fast && !this.draft && this.drafts < MAX_DRAFTS && pause > DRAFT_MS + 300) this.draftTimer = this.setTimeout(() => this.prepare(), DRAFT_MS);
  }

  // «Быстро»: пауза ещё идёт, а модель уже отвечает. Наружу до конца паузы ничего не выходит: ни голос, ни текст, ни поручения
  prepare() {
    if (!this.heard.length || this.draft || this.busy() || this.notes.some(n => n.shots.length)) return;
    const text = this.notes.map(n => n.text + '\n\n').join('') + this.compose(true);
    const d = this.draft = { text, events: [], on: null, ac: new AbortController(), ph: new T.Phrases(), early: [] };
    this.drafts++;
    d.done = this.turn({ messages: [...this.history, { role: 'user', content: text }], model: this.model },
      (e) => {
        if (d.on) { d.on(e); return; }
        d.events.push(e);
        if (e.t === 'd' && e.ch === 'voice' && this.opts().voice && this.draft === d) for (const s of d.ph.feed(e.x)) this.early(d, s);
        else if (e.t === 'end' && this.draft === d && this.opts().voice) for (const s of d.ph.feed('', true)) this.early(d, s);
      }, d.ac.signal).catch(e => { d.error = e; });
  }
  early(d, s) { const id = ++this.sayId; d.early.push({ s, id }); this.hold.set(id, []); this.engine.say(id, s, T.lang(s), d.early.length === 1); }
  onAudio(m) { if (this.hold.has(m.id)) this.hold.get(m.id).push(m); else this.ui(m); }     // пауза ещё идёт — звук ждёт; облачный голос приходит кусочками
  dropDraft() {
    if (!this.draft) return;
    this.draft.ac.abort();
    this.draft = null;
    if (this.hold.size) { this.hold.clear(); this.engine.hush(); this.played = this.sayId; }
  }

  limits() {                            // непрерывная речь: за минуту до предела предупреждаем, на пределе отвечаем
    const max = this.opts().maxSpeech * 60000;
    this.clearTimeout(this.limitTimer);
    this.limitTimer = this.setTimeout(() => {
      this.ui({ t: 'limit', sec: 60 });
      this.limitTimer = this.setTimeout(() => this.finish(), 60000);
    }, Math.max(0, max - 60000));
  }

  reset(same = false) {
    this.begins = 0; this.ends.splice(0).forEach(f => f(same));
    this.heard = []; this.startedAt = 0; this.drafts = 0; this.no = 0; this.given = 0;
    this.clearTimeout(this.limitTimer); this.clearTimeout(this.endTimer); this.clearTimeout(this.draftTimer);
  }

  plain() { return T.terms(this.heard.map(h => h.plain).join(' '), this.opts().terms); }

  // Реплика для модели: номер, кто говорит, что за звук, слова с метками кадров и знак, договорил ли человек. Уже отданное не повторяем
  compose(final) {
    let who = this.given ? this.heard[this.given - 1].who : null;
    const near = this.nearby(), many = this.people.size > 1 || near.some(a => a.text), list = [...this.heard.slice(this.given), ...near.map(a => ({ ...a, near: true }))].sort((a, b) => (a.at || 0) - (b.at || 0));
    const body = list.map(h => {
      if (h.near) { who = -1; return `[рядом: ${h.sound || (h.who > 1 ? `Человек ${h.who}` : 'кто-то ещё')}]${h.text ? ' ' + h.text : ''}`; }
      const tag = many && h.who !== who && (h.who || who === null || who === -1) ? `[Человек ${h.who || 1}] ` : '';
      who = h.who || who;
      return (h.sound ? `[${h.sound}] ` : '') + tag + h.text;
    }).join('\n');
    if (!this.no) this.no = ++this.count;
    return `${this.status()}[#${this.no}${this.given ? ', дальше' : ''}] ${body} [${final ? 'договорил' : 'ещё говорит'}]`.replace('  ', ' ');
  }
  status() { return this.helper && this.helper.busy() ? `(второй агент работает: «${this.helper.job.title}»)\n` : ''; }

  finish() {                            // реплика закончена (пауза, «Отправить» или предел)
    if (!this.heard.length) return;
    const same = this.open() && this.heard.length === this.given, text = this.compose(true), plain = this.plain();
    this.reset(same);
    this.ui({ t: 'said', text: plain });
    if (this.run) this.run.early = false;
    if (this.working()) { if (same) this.run.ended = text; else { this.inbox.push(text); this.nudge(); } return; }       // дойдёт перед следующим действием; нового нет — начатый шаг не обрываем
    const n = this.takeNotes(), full = n.text + text, d = this.draft;
    if (!this.opts().fast && this.control && this.opts().control && this.frames && T.DO.test(plain)) n.shots.push(...look(this.frames, {}, true, this.history).shots);      // просьба про экран — кадр «сейчас» сразу, без лишнего круга
    if (d && (d.text !== full || d.error)) this.dropDraft();
    this.draft = null;
    this.push({ role: 'user', content: withShots(full, n.shots) });
    return this.answer(d && d.text === full && !d.error ? d : null);
  }

  type(text) {                          // написали руками в окошке
    this.dropDraft();
    this.ui({ t: 'said', text });
    const line = `${this.status()}[#${++this.count}] ${text}`;
    if (this.working()) { this.mute(); this.inbox.push(line); this.nudge(true); return; }
    if (this.busy()) this.interrupt();
    const n = this.takeNotes();
    this.push({ role: 'user', content: withShots(n.text + line, n.shots) });
    return this.answer();
  }

  // Реплики человека по номерам [#n] — дословно, вместе с метками кадров (для второго агента)
  said(ids) {
    const want = new Set((Array.isArray(ids) ? ids : []).map(Number)), out = [];
    for (const m of [...this.archive, ...this.history]) {
      if (m.role !== 'user') continue;
      const t = typeof m.content === 'string' ? m.content : (m.content.find(p => p.type === 'text') || {}).text || '', x = /(?:^|\n)(\[#(\d+)[\s\S]*)/.exec(t);
      if (x && want.has(+x[2])) out.push(x[1]);
    }
    return out;
  }

  // --- агент отвечает ---
  push(m) { this.history.push(m); this.trim(); this.save(this.history, this.count); }
  trim() {
    const h = this.history, len = (m) => (typeof m.content === 'string' ? m.content.length : m.content.reduce((n, p) => n + (p.text || '').length, 0));
    let size = h.reduce((n, m) => n + len(m), 0);
    if (h.length <= KEEP.max && size <= KEEP.chars) return;
    while (h.length > LEAVE.max || (h.length > 2 && size > LEAVE.chars)) size -= len(h.shift());
    while (h.length && h[0].role !== 'user') h.shift();                  // не начинаем с середины ответа
  }

  async answer(draft = null, early = false) {
    if (this.compacting) await this.compacting;         // сводка почти готова — ждём её, чтобы не писать в историю вдвоём
    const run = this.run = { ac: draft ? draft.ac : new AbortController(), voice: '', chat: '', draft, acted: early, early };          // early — начал, не дослушав: до конца этой реплики пауза обычная
    if (!early) this.set('thinking');
    try {
      for (let step = 0; this.run === run; step++) {
        if (step >= (run.played ? MAX_PLAY_STEPS : run.acted ? MAX_ACT_STEPS : MAX_STEPS)) { this.ui({ t: 'toast', text: 'Сделал много шагов подряд и остановился. Скажите «продолжай», если нужно дальше' }); break; }
        this.feed();
        thin(this.history);
        if (run.acted && this.used > this.limit * COMPACT_NOW) { await this.compact(run.ac.signal); if (this.run !== run) break; }
        const calls = await this.step(run);
        if (this.run !== run) break;
        if (calls === 'again') continue;                    // человек заговорил — тот же шаг, но уже с его словами
        if (!calls) {
          if (this.open()) { await this.settled(); if (this.run !== run) break; continue; }      // начал раньше времени и всё сделал — ждёт, чем человек закончит
          if (this.inbox.length) continue;                  // пока работал, человек что-то сказал — отвечаем и на это
          if (run.ended && !(run.voice || run.chat).trim()) continue;       // человек договорил, пока шёл этот шаг, а ответа ещё не было
          if (!run.called && !run.asked && this.opts().control && this.control && !this.control.holder && !(this.helper && this.helper.busy()) && PROMISE.test(run.voice + ' ' + run.chat)) {
            run.asked = true;
            this.history.push({ role: 'user', content: '[Приложение] Ты сказал, что делаешь это, но не вызвал ни одного инструмента — на компьютере ничего не происходит. Вызови инструмент сейчас. Не можешь — честно скажи почему. Уже сказанное не повторяй.' });
            continue;
          }
          break;
        }
        run.called = true;
        const shots = [];
        for (const c of calls) { shots.push(...await this.tool(c, run) || []); if (this.run !== run) break; }
        if (this.run !== run) break;
        if (shots.length) this.history.push({ role: 'user', content: parts(shots) });
      }
    } catch (e) {
      if (this.run === run && !this.open()) this.ui({ t: 'error', text: e.message || String(e), code: e.code || '' });      // начал, не дослушав, и сорвалось — ответим, когда договорит
    }
    if (this.run !== run) return;       // перебили — там уже своя очередь
    this.run = null;
    if (this.control) this.control.release('main');
    if (run.n) this.ui({ t: 'worked', n: run.n });
    if (this.frames && !this.startedAt) this.frames.release(this.now(), !!this.helper && this.helper.busy());
    this.save(this.history, this.count);
    if (!this.talking || this.played >= this.sayId) this.onSpoken();
    if (this.used > this.limit * COMPACT_AT) this.compacting = this.compact().finally(() => { this.compacting = null; });
  }

  // Контекст почти полон (25.12, Илья): начало разговора заменяем сводкой, которую пишет сама модель, последние реплики и кадры остаются дословно.
  // Номера реплик и кадров прежние; кадры, которые модель видела, приложение помнит до выключения Live — get_frames их вернёт
  async compact(signal) {
    const h = this.history, size = (m) => (typeof m.content === 'string' ? m.content.length / 3 : m.content.reduce((n, p) => n + (p.type === 'text' ? p.text.length / 3 : 1600), 0)) + (m.tool_calls ? JSON.stringify(m.tool_calls).length / 3 : 0);
    const all = h.reduce((n, m) => n + size(m), 0), n0 = h.length;
    let cut = n0, tail = 0;
    for (let i = n0 - 1; i > 0; i--) { tail += size(h[i]); if (tail > all * TAIL && cut < n0) break; if (h[i].role === 'user' && /(^|\n)\[#\d/.test(typeof h[i].content === 'string' ? h[i].content : h[i].content[0].text)) cut = i; }
    if (cut >= n0 || cut < 2) { thin(h, 10); this.used = 0; return; }          // резать негде: одна длинная работа — убираем старые снимки
    this.ui({ t: 'compact', on: true });
    let text = '', err = null;
    try { await this.turn({ messages: h.slice(0, n0), model: this.model, compact: true }, (e) => { if (e.t === 'end') { text = e.raw || ''; if (e.usd) this.ui({ t: 'cost', usd: e.usd }); } else if (e.t === 'error') err = e.text; }, signal || new AbortController().signal); }
    catch (e) { err = e.message || String(e); }
    text = text.replace(/<\/?(voice|chat)>/g, '').trim();
    this.ui({ t: 'compact', on: false, ok: !!text });
    if (!text || this.history !== h) { if (err) this.used = 0; return; }       // не вышло — попробуем после следующего ответа; начали новый разговор — не нужно
    for (const m of h.slice(0, cut)) if (m.role === 'user') { const t = typeof m.content === 'string' ? m.content : m.content[0].text; if (/(^|\n)\[#\d/.test(t)) this.archive.push({ role: 'user', content: t }); }
    h.splice(0, cut, { role: 'user', content: `[Сводка начала разговора — её написал ты сам]\n${text}` }, { role: 'assistant', content: '<silent/>' });
    this.used = 0;
    this.save(h, this.count);
  }

  // Перед каждым шагом работы: реплики, сказанные за это время, а человек ещё говорит — то, что уже сказал
  feed() {
    if (!this.working()) return;
    for (const t of this.inbox.splice(0)) this.history.push({ role: 'user', content: t });
    if (this.run.ended) { this.history.push({ role: 'user', content: this.run.ended }); this.run.ended = ''; }
    if (this.heard.length > this.given) { this.history.push({ role: 'user', content: this.compose(false) }); this.given = this.heard.length; }
    this.set('thinking');
  }

  async step(run) {
    const ph = new T.Phrases(), d = run.draft, still = !!run.acted;        // still — уже работает: что пишет между действиями, вслух не читаем
    run.draft = null; run.again = false; run.step = new AbortController(); if (this.no) run.nudged = run.nudgedNow ? this.no : run.nudged; run.nudgedNow = false;
    let raw = '', calls = null, silent = false, err = null;
    run.voice = run.chat = '';
    if (!this.talking) this.aloud = '';
    const say = (list) => list.forEach(s => {
      if (!this.opts().voice || (run.acted && this.hearing())) return;        // человек говорит — не перебиваем, ответ виден текстом
      this.talking = true; this.spokeAt = this.now();
      this.set('speaking');
      this.aloud += ' ' + s;
      const had = d && d.early.length && d.early[0].s === s && d.early.shift();
      if (had) { const got = this.hold.get(had.id) || []; this.hold.delete(had.id); got.forEach(m => this.ui(m)); }          // уже озвучено, пока шла пауза
      else this.engine.say(++this.sayId, s, T.lang(s), this.played === this.sayId - 1);
    });
    const on = (e) => {
      if (this.run !== run) return;
      if (e.t === 'model') { this.model = e.id; this.scale = e.scale || 0; this.limit = e.limit || Infinity; this.ui(e); }
      else if (e.t === 'retry') this.ui(e);
      else if (e.t === 'seen') {                           // «Быстро»: сайт приложил к реплике кадр «сейчас» — он остаётся в разговоре
        const m = this.history[this.history.length - 1], shots = this.frames ? this.frames.get([e.id], this.quality()).shots : [];
        if (m && m.role === 'user' && typeof m.content === 'string' && shots.length) m.content = withShots(m.content, shots.map(s => ({ ...s, w: 0 })));
      }
      else if (e.t === 'd') {
        run[e.ch] += e.x;
        if (still) return;
        this.ui(e);
        if (e.ch === 'voice') say(ph.feed(e.x));
      } else if (e.t === 'inner') {                        // «Быстро»: модель посмотрела кадры прямо на сервере
        const shots = this.frames ? this.frames.get(e.ids, this.quality()).shots : [];             // те же картинки — и в разговор на ПК
        this.history.push(...e.messages, { role: 'user', content: shots.length ? parts(shots.map(s => ({ ...s, w: 0 }))) : `[кадры ${e.ids.join(', ')}] были показаны` });
        run.voice = run.chat = '';
        this.ui({ t: 'looked', n: e.ids.length });
      } else if (e.t === 'silent') silent = true;
      else if (e.t === 'tools') calls = e.calls;
      else if (e.t === 'end') { raw = e.raw; this.used = e.used || 0; if (e.usd) this.ui({ t: 'cost', usd: e.usd }); }
      else if (e.t === 'error') err = e.text;
    };
    if (d) {                              // ответ начали готовить во время паузы — отдаём готовое и слушаем дальше
      d.events.splice(0).forEach(on);
      d.on = on;
      await d.done;
      if (d.error && this.run === run) throw d.error;
    } else await this.turn({ messages: this.history, model: this.model, game: !!run.played }, on, AbortSignal.any([run.ac.signal, run.step.signal])).catch(e => { if (!run.again) throw e; });
    run.step = null;
    if (this.run !== run) return null;
    if (run.again) { run.again = false; return 'again'; }
    if (still) {                          // между действиями — только подпись в окошке; закончил — говорим
      if (!calls) { for (const ch of ['voice', 'chat']) if (run[ch]) this.ui({ t: 'd', ch, x: run[ch] }); say(ph.feed(run.voice, true)); }
      else { const x = (run.voice || run.chat).trim(); if (x) this.ui({ t: 'working', text: x }); if (x && !run.played && this.now() - this.spokeAt > QUIET_WORK) say(new T.Phrases().feed(x, true).slice(0, 1)); }
    } else say(ph.feed('', true));
    if (err) throw new Error(err);
    if (silent && !calls) { this.history.push({ role: 'assistant', content: '<silent/>' }); if (!this.open() && !run.ended) this.ui({ t: 'silent' }); return null; }      // промолчал — в окошке остаётся кнопка «Ответить»
    if (!calls && !raw.trim()) throw new Error('Нейросеть прислала пустой ответ — повторите');      // в историю пустое не пишем: Mistral после него отказывает на всё (28.12)
    this.history.push({ role: 'assistant', content: raw, ...(calls ? { tool_calls: calls } : {}) });
    this.ui({ t: 'answered' });
    return calls;
  }

  async tool(c, run) {                  // → кадры, которые надо показать модели следом
    let a = {}, r = { text: 'Такого инструмента нет.' };
    try { a = JSON.parse(c.function.arguments || '{}'); } catch (e) { /* модель прислала не JSON */ }
    const n = c.function.name;
    if (/^(play|run_task|task_reply|delegate|helper_message)$/.test(n) && run.early && !(await this.settled())) r = { text: 'Не сделано: человек продолжил говорить. Прочитай, чем он закончил, и реши заново.' };
    else if (n === 'get_frames' && this.control && this.control.view && !(a.ids || []).length) {          // «сейчас» для агента — его окно
      const s = await this.control.see().catch(() => null);
      r = s ? { text: `Снимок твоего окна «${this.control.view.title}» — в следующем сообщении.\n${this.control.view.items}`, shots: [s] } : look(this.frames, a, true, this.history);
    } else if (n === 'get_frames') {
      r = look(this.frames, a, this.opts().control, this.history);
      this.ui({ t: 'looked', n: r.shots.length });
    } else if (n === 'act' && this.control) {
      run.acted = true;
      const x = await this.control.act('main', a, { name: this.model, scale: this.scale, gate: async (x) => soft(x) || !run.early || this.settled() });      // просьбу договорили — работаем, даже если человек говорит дальше
      r = { text: x.text, shots: x.shot ? [x.shot] : [] };
      run.n = (run.n || 0) + (a.actions || []).length;
      if (this.run === run) this.ui({ t: 'acted', n: run.n });
    } else if (n === 'play' && this.control) {
      run.acted = true;
      r = await this.control.play('main', a, { name: this.model, scale: this.scale });
      if (r.playing && this.run === run && !run.played) this.ui({ t: 'played' });
      run.played = run.played || !!r.playing;
    } else if (n === 'run_task') {
      const title = String(a.title || 'Задача').slice(0, 60);
      r = { text: await this.task(title, String(a.task || ''), (e) => this.note(e), a.dialog !== 'new').catch(e => `Не запустилась: ${e.message || e}`) };
      this.ui({ t: 'task', title });
    } else if (n === 'task_reply' && this.answerTask) r = { text: await this.answerTask({ text: String(a.text || ''), approve: a.approve }).catch(e => `Не передалось: ${e.message || e}`) };
    else if (n === 'past_talks' && this.past) r = { text: this.past({ find: String(a.find || ''), open: String(a.open || '') }) };
    else if (n === 'delegate' && this.helper) {          // второй агент: слабее — дешевле, сильнее — для трудного
      const title = String(a.title || 'Задача').slice(0, 60), [, model, effort] = /^(.*):([a-z]*)$/.exec(String(a.to || '')) || [null, String(a.to || ''), ''], control = !!a.control && !!this.opts().control;
      const ids = Array.isArray(a.frames) ? a.frames : [], q = control ? 'act' : a.quality;
      if (control) this.control.release('main');           // отдал мышь — сам больше не трогает
      const shots = this.frames && (ids.length || control) ? this.frames.get(ids, q).shots : [];
      r = { text: this.helper.start({ model, effort: a.effort || effort, title, task: String(a.task || ''), context: String(a.context || ''), said: this.said(a.messages), shots, control }, (e) => this.note(e)) };
      if (this.helper.busy()) this.ui({ t: 'delegated', title, control, n: shots.length });
    } else if (n === 'helper_message' && this.helper) r = { text: this.helper.tell(a.text, !!a.stop) };
    if (this.run !== run) return [];                       // перебили — ответ «Прервано» уже записан (interrupt)
    this.history.push({ role: 'tool', tool_call_id: c.id, content: r.text });
    return r.shots || [];
  }

  quality() { return this.opts().control ? 'act' : 'standard'; }
  mute() { this.engine.hush(); this.ui({ t: 'shut' }); this.talking = false; this.played = this.sayId; }
  halt() { this.control.halt('voice'); this.interrupt(); }        // «стоп»: мышь отпустили оба, работа остановлена

  interrupt() {                         // человек заговорил поверх ответа или нажал «Стоп»
    const run = this.run;
    if (!run) { this.engine.hush(); this.ui({ t: 'shut' }); this.talking = false; this.played = this.sayId; return; }
    this.run = null;
    if (this.control) this.control.release('main');
    run.ac.abort();
    this.engine.hush();
    this.talking = false;
    this.played = this.sayId;
    const h = this.history, last = h[h.length - 1];
    const at = h.map(m => m.role).lastIndexOf('assistant'), open = h[at], had = new Set(h.slice(at + 1).map(m => m.tool_call_id));     // ответы на вызовы этого шага
    if (last && open && open.tool_calls && last.role !== 'user') h.push(...open.tool_calls.filter(c => !had.has(c.id)).map(c => ({ role: 'tool', tool_call_id: c.id, content: 'Прервано.' })));
    else if (run.voice || run.chat) h.push({ role: 'assistant', content: `<voice>${run.voice}</voice>${run.chat ? `<chat>${run.chat}</chat>` : ''} [меня перебили]` });
    this.ui({ t: 'shut' });
    if (!this.heard.length) this.idle();
  }

  onPlayed(id) {                        // фраза доиграла (или озвучить её не вышло)
    this.played = Math.max(this.played, id);
    if (this.talking && !this.run && this.played >= this.sayId) this.onSpoken();
  }

  onSpoken() {                          // договорил всё
    this.talking = false; this.talkEnd = this.now();
    const k = this.ack; this.ack = null;
    if (!this.run && k && this.now() - k.at < 6000 && /\?\W*$/.test(this.aloud || '')) { this.startedAt = this.startedAt || k.at; this.onPhrase({ ...k.p, late: true }); return; }      // «да» прозвучало, пока он договаривал вопрос
    if (!this.run) { this.idle(); this.flushNotes(); }
  }

  // --- итоги задач: рассказываем, когда никто не говорит ---
  note(e) { this.notes.push({ text: e.text, shots: e.shots || [] }); this.ui({ t: 'note', ...e, shots: (e.shots || []).length }); this.flushNotes(); }
  takeNotes() { const n = this.notes.splice(0); return { text: n.map(x => x.text + '\n\n').join(''), shots: n.flatMap(x => x.shots) }; }
  flushNotes() {
    if (!this.notes.length || this.run || this.talking || this.speech || this.heard.length) return;
    const n = this.takeNotes();
    this.push({ role: 'user', content: withShots(n.text.trim(), n.shots) });
    this.answer();
  }

  force() {                             // промолчал, а говорили с ним: кнопка «Ответить»
    if (this.busy() || !this.history.length) return;
    this.push({ role: 'user', content: '[Приложение] Человек нажал «Ответить»: его последняя реплика была тебе. Ответь на неё.' });
    return this.answer();
  }

  fresh() { this.dropDraft(); if (this.helper) this.helper.stop('', true); this.interrupt(); this.reset(); this.inbox = []; this.notes = []; this.archive = []; this.around = []; this.used = 0; this.history = []; this.model = ''; this.people.clear(); this.save([], this.count); this.ui({ t: 'fresh' }); this.idle(); }
  stop() { this.dropDraft(); if (this.helper) this.helper.stop('', true); this.interrupt(); this.reset(); if (this.frames) this.frames.clear(); }
}

module.exports = { Talk };
