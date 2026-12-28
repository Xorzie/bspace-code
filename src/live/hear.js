// Live-агент: кого слушать (26.12, Илья: «сестра рядом, у неё эфир, с кухни музыка — отправил шесть сообщений и ни на одно не ответил»).
// Детектор речи слышит любой голос, поэтому пауза не наступала, а чужая фраза обрывала ответ. Здесь решаем, чей это голос: сравниваем с голосом
// хозяина (модель «кто говорит») и с его громкостью — он ближе всех к микрофону. Чужая речь паузу не сбрасывает и ответ не обрывает.
// 27.12 (Илья: «разговаривал с другим человеком — он не отличил»): чужие слова больше не выбрасываем, а отдаём отдельно (around) с номером человека:
// без второй половины разговора нейросеть не могла понять, что говорят не с ней.
// Голос хозяина запоминается сам с первых фраз (или по кнопке) и лежит только на этом компьютере. Без моделей: всё приходит снаружи.
'use strict';

const RATE = 16000, sec = (s) => s * RATE | 0;
const STEP = sec(.48), WINDOW = sec(1.6), ENOUGH = sec(.7), TAIL = sec(.7), PRE = sec(.3), MAX = sec(20);
const PASS = .55, KNOW = 6;                 // порог похожести с поправкой на громкость; сколько секунд речи нужно, чтобы запомнить голос
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const cos = (a, b) => a.reduce((n, x, i) => n + x * b[i], 0);
const unit = (v) => { const l = Math.hypot(...v) || 1; return Array.from(v, x => x / l); };

const FRAME = 512;
function frames(x) { const out = []; for (let i = 0; i + FRAME <= x.length; i += FRAME) { let e = 0; for (let k = i; k < i + FRAME; k++) e += x[k] * x[k]; out.push(10 * Math.log10(e / FRAME + 1e-10)); } return out; }
// Громкость речи, дБ: по громкой половине кусочков — паузы между словами не считаем
function loudness(x) { const f = frames(x).sort((a, b) => b - a), n = Math.max(1, f.length >> 1); return f.length ? f.slice(0, n).reduce((s, v) => s + v, 0) / n : -100; }
const scaled = (x, g) => (g === 1 ? x : x.map(v => clamp(v * g, -1, 1)));

// Люди рядом: хозяин — 1, остальные — 2, 3… по голосу. Короткое «а?» голосом не узнать — честно говорим 0, «неизвестно кто»
class People {
  constructor() { this.list = []; }
  forget(v) { this.list = this.list.filter(x => cos(x.v, v) < .5); }          // голос хозяина стал известен — он больше не «кто-то»
  who(v, s, own) {
    if (!v || s < .9) return 0;
    v = unit(v);
    if (own && cos(v, own) >= .5) return 1;
    let best = -1, top = .45;
    this.list.forEach((x, i) => { const c = cos(v, x.v); if (c > top) { top = c; best = i; } });
    if (best < 0) { if (s < 1.4 || this.list.length >= 5) return 0; this.list.push({ v, n: 1 }); best = this.list.length - 1; }
    else { const x = this.list[best]; if (x.n < 50) { x.v = unit(x.v.map((a, k) => a * x.n + v[k])); x.n++; } }
    return best + (own ? 2 : 1);
  }
}
// Сколько секунд в куске действительно говорят: тишина по краям голос не раскрывает
function voiced(x) { const f = frames(x), top = Math.max(-100, ...f); return f.filter(v => v > top - 22).length * FRAME / RATE; }

class Ear {
  // detect(кусок) → слышна ли речь; embed(кусок) → голос вектором или null; words(кусок) → { tokens, times }; out(событие); sound — необязательно
  constructor(d) { Object.assign(this, { sound: () => '' }, d); this.people = new People(); this.onlyMe = true; this.own = null; this.loud = -60; this.pre = []; this.cur = null; this.heard = false; this.cands = []; this.learning = null; this.at = 0; this.over = false; }

  // over — агент сейчас говорит вслух. Подавление эха в это время глушит и хозяина, поэтому ждать обычной громкости нельзя (27.12, Илья: «перебил
  // со второго раза, пришлось повышать голос»): слушаем внимательнее, а от чужих отличаем по голосу. bot — голос самого агента: его отзвук из колонок не должен сойти за хозяина
  set({ onlyMe, own, learn, over, bot }) {
    if (bot) this.bot = unit(bot);
    if (typeof over === 'boolean') this.over = over;
    if (typeof onlyMe === 'boolean') this.onlyMe = onlyMe;
    if (own !== undefined) { this.own = own && Array.isArray(own.v) ? { ...own } : null; this.cands = []; }
    if (learn) { this.learning = { v: null, n: 0, s: 0, db: -100 }; this.own = null; this.cands = []; }
  }
  // Системное усиление микрофона выключено (оно поднимает тихий фон до громкости хозяина) — тихий микрофон усиливаем сами, по голосу хозяина
  gain() { return clamp(10 ** ((-22 - (this.own ? this.own.db : Math.max(this.loud, -40))) / 20), 1, 12); }

  audio({ at, samples }) {
    this.at = at + samples.length / RATE * 1000;
    const on = this.detect(scaled(samples, this.gain()));
    if (!this.cur) {
      this.pre.push(samples);
      if (!on) { while (this.pre.reduce((n, x) => n + x.length, 0) - this.pre[0].length > PRE + sec(.3)) this.pre.shift(); return; }
      this.open(this.pre);
      this.pre = [];
    } else { this.cur.parts.push(samples); this.cur.len += samples.length; }
    const c = this.cur;
    if (on && c.len >= (this.over ? sec(.4) : ENOUGH) && c.len - c.checked >= (this.over ? sec(.2) : STEP)) this.check();
    if (!on) this.close(false);
    else if (c.last >= 0 && c.len - c.last > TAIL) this.close(true);           // хозяин замолчал, а фон говорит дальше
    else if (c.len > MAX) { if (c.last >= 0) { this.phrase(c.len); this.restart(c.len); } else { this.foreign(0, c.len - WINDOW); this.restart(c.len - WINDOW); } }
  }

  open(parts) { this.cur = { parts: [...parts], len: parts.reduce((n, x) => n + x.length, 0), first: -1, last: -1, checked: 0 }; }
  all() { const c = this.cur, x = new Float32Array(c.len); let i = 0; for (const p of c.parts) { x.set(p, i); i += p.length; } c.parts = [x]; return x; }
  restart(from) { const x = this.all().slice(Math.max(0, from)); this.open(x.length ? [x] : []); }

  check() {
    const c = this.cur, from = Math.max(0, c.len - WINDOW), w = this.all().subarray(from);
    c.checked = c.len;
    if (!this.mine(w)) return;
    const [a, b] = this.span(w);               // где именно он заговорил и замолчал: края окна — уже чужое
    if (c.first < 0) c.first = from + a;
    c.last = Math.max(c.last, from + b);
    if (!this.heard) { this.heard = true; this.out({ t: 'speech' }); }
  }

  // Громкая часть куска: от первого до последнего кусочка, который не больше чем на 8 дБ тише самых громких и на 4 — обычной громкости хозяина
  span(w) {
    const f = frames(w), top = [...f].sort((x, y) => y - x).slice(0, Math.max(1, f.length / 5 | 0)), min = Math.max(top.reduce((n, x) => n + x, 0) / top.length - 8, this.own ? this.own.db - (this.over ? 16 : 4) : -100);
    let a = 0, b = f.length - 1;
    while (a < b && f[a] < min) a++;
    while (b > a && f[b] < min) b--;
    if (f[a] < min) return [0, w.length];      // громкого нет вовсе
    return [a * FRAME, (b + 1) * FRAME];
  }

  mine(w) {
    const db = loudness(w);
    if (!this.onlyMe || this.learning) return db > -62;
    if (!this.own) { this.loud = Math.max(this.loud - .3, db); return db >= this.loud - (this.over ? 20 : 12); }       // голос ещё не знаем: слушаем самого громкого
    const [a, b] = this.span(w), part = w.subarray(a, b), d = loudness(part), near = clamp((d - this.own.db + (this.over ? 18 : 8)) / 8, -1, 1);
    if (part.length < sec(.16)) return false;
    const v = part.length >= sec(.4) ? this.embed(part) : null, like = v ? cos(unit(v), this.own.v) : .3;
    const rest = Math.max(loudness(w.subarray(0, a)), loudness(w.subarray(b)));                      // громкое слово посреди чужой речи — её же, а не ответ
    if (this.over && part.length >= sec(.35)) return like + .12 * near >= (part.length < sec(.95) ? .5 : .46) && (!v || !this.bot || like > cos(unit(v), this.bot) + .08);
    if (part.length < sec(.95)) return near > .6 && like >= .3 && d - rest >= 9;                                      // короткое «да» по голосу точно не узнать — решает громкость: хозяин ближе всех
    return like + .12 * near >= PASS;
  }

  close(noisy) {
    const c = this.cur;
    if (c.first < 0 && !noisy && this.mine(this.all())) { c.first = 0; c.last = c.len; if (!this.heard) { this.heard = true; this.out({ t: 'speech' }); } }
    const end = noisy ? Math.min(c.len, c.last + sec(.3)) : c.len;
    if (c.first < 0) this.foreign(0, c.len);
    else { if (c.first > sec(.9)) this.foreign(0, c.first); this.phrase(end); }
    if (noisy) this.restart(end); else { this.cur = null; this.pre = []; }
    if (this.heard) { this.heard = false; this.out({ t: 'quiet' }); }
  }

  // Говорит кто-то рядом (или видео): распознаём и отдаём отдельно. Ни паузу, ни ответ это не трогает
  foreign(from, to) {
    const c = this.cur, x = this.all().slice(from, to), s = x.length / RATE;
    if (s < .5 || loudness(x) < -62) return;
    let peak = 0;
    for (const v of x) peak = Math.max(peak, Math.abs(v));
    const y = scaled(x, clamp(.7 / (peak || 1), 1, 20)), r = this.words(y), said = (r.tokens || []).length > 0, sound = this.sound(y), n = voiced(x);
    if (said || sound) this.out({ t: 'around', at: this.at - (c.len - from) / RATE * 1000, tokens: said ? r.tokens : [], who: sound ? 0 : this.people.who(n >= .9 ? this.embed(x) : null, n, this.own && this.own.v), sound });
  }

  phrase(end) {
    // Запас перед первым словом; перед ним говорил кто-то другой — почти без запаса, чтобы его слово не прилипло
    const c = this.cur, x0 = this.all(), was = loudness(x0.subarray(Math.max(0, c.first - PRE), c.first)), from = Math.max(0, c.first - (this.own && was > this.own.db - 20 ? sec(.08) : PRE)), raw = x0.slice(from, end);
    let peak = 0;
    for (const v of raw) peak = Math.max(peak, Math.abs(v));
    const x = scaled(raw, clamp(.7 / (peak || 1), 1, 20)), r = this.words(x), said = (r.tokens || []).length > 0;
    if (said && !this.over) this.learn(raw);              // поверх голоса агента — смесь двух голосов, на ней учиться нельзя
    this.out({ t: 'phrase', at: this.at - (c.len - from) / RATE * 1000, tokens: said ? r.tokens : [], times: said ? r.times : [],
      who: !said ? 0 : this.onlyMe && this.own ? 1 : this.people.who(voiced(raw) >= .9 ? this.embed(raw) : null, voiced(raw), this.own && this.own.v), sound: said ? this.sound(x) : '' });
  }

  learn(x) {
    const s = x.length / RATE, long = s >= 1.2 && this.embed(x);
    if (!long) return;
    const v = unit(long), db = loudness(x), add = (o) => { o.v = unit(o.v ? o.v.map((a, i) => a * Math.min(o.n, 40) + v[i]) : v); o.n++; o.s += s; o.db = o.n === 1 ? db : o.db * .8 + db * .2; };
    const save = (o, how) => { this.own = { v: o.v, n: o.n, s: o.s, db: o.db }; this.people.forget(this.own.v); this.out({ t: 'voice', own: this.own, how }); };
    if (this.learning) { add(this.learning); if (this.learning.s >= KNOW - 1) { const o = this.learning; this.learning = null; save(o, 'learned'); } return; }
    if (this.own) { if (cos(v, this.own.v) >= .6) { add(this.own); if (this.own.n % 5 === 0) save(this.own, 'more'); } return; }
    let c = this.cands.find(o => cos(v, o.v) >= .5);
    if (!c) this.cands.push(c = { v: null, n: 0, s: 0, db: -100 });
    add(c);
    if (c.s >= KNOW && c.n >= 2 && this.cands.every(o => o === c || o.db < c.db + 3)) { this.cands = []; save(c, 'learned'); }      // наговорил достаточно и не тише остальных
  }
}

module.exports = { Ear, People, voiced, loudness, unit, RATE };
