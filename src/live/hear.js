// Live-агент: кого слушать (26.12, Илья: «сестра рядом, у неё эфир, с кухни музыка — отправил шесть сообщений и ни на одно не ответил»).
// Детектор речи слышит любой голос, поэтому пауза не наступала, а чужая фраза обрывала ответ. Здесь решаем, чей это голос: сравниваем с голосом
// хозяина (модель «кто говорит») и с его громкостью — он ближе всех к микрофону. Чужая речь паузу не сбрасывает и до разговора не доходит.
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

class Ear {
  // detect(кусок) → слышна ли речь; embed(кусок) → голос вектором или null; words(кусок) → { tokens, times }; out(событие); person, sound — необязательно
  constructor(d) { Object.assign(this, { person: () => 0, sound: () => '' }, d); this.onlyMe = true; this.own = null; this.loud = -60; this.pre = []; this.cur = null; this.heard = false; this.cands = []; this.learning = null; this.at = 0; }

  set({ onlyMe, own, learn }) {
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
    if (on && c.len >= ENOUGH && c.len - c.checked >= STEP) this.check();
    if (!on) this.close(false);
    else if (c.last >= 0 && c.len - c.last > TAIL) this.close(true);           // хозяин замолчал, а фон говорит дальше
    else if (c.len > MAX) { if (c.last >= 0) { this.phrase(c.len); this.restart(c.len); } else this.restart(c.len - WINDOW); }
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
    const f = frames(w), top = [...f].sort((x, y) => y - x).slice(0, Math.max(1, f.length / 5 | 0)), min = Math.max(top.reduce((n, x) => n + x, 0) / top.length - 8, this.own ? this.own.db - 4 : -100);
    let a = 0, b = f.length - 1;
    while (a < b && f[a] < min) a++;
    while (b > a && f[b] < min) b--;
    if (f[a] < min) return [0, w.length];      // громкого нет вовсе
    return [a * FRAME, (b + 1) * FRAME];
  }

  mine(w) {
    const db = loudness(w);
    if (!this.onlyMe || this.learning) return db > -62;
    if (!this.own) { this.loud = Math.max(this.loud - .3, db); return db >= this.loud - 12; }       // голос ещё не знаем: слушаем самого громкого
    const [a, b] = this.span(w), part = w.subarray(a, b), d = loudness(part), near = clamp((d - this.own.db + 8) / 8, -1, 1);
    if (part.length < sec(.16)) return false;
    const v = part.length >= sec(.4) ? this.embed(part) : null, like = v ? cos(unit(v), this.own.v) : .3;
    const rest = Math.max(loudness(w.subarray(0, a)), loudness(w.subarray(b)));                      // громкое слово посреди чужой речи — её же, а не ответ
    if (part.length < sec(.95)) return near > .6 && like >= .3 && d - rest >= 9;                                      // короткое «да» по голосу точно не узнать — решает громкость: хозяин ближе всех
    return like + .12 * near >= PASS;
  }

  close(noisy) {
    const c = this.cur;
    if (c.first < 0 && !noisy && this.mine(this.all())) { c.first = 0; c.last = c.len; if (!this.heard) { this.heard = true; this.out({ t: 'speech' }); } }
    const end = noisy ? Math.min(c.len, c.last + sec(.3)) : c.len;
    if (c.first >= 0) this.phrase(end);
    if (noisy) this.restart(end); else { this.cur = null; this.pre = []; }
    if (this.heard) { this.heard = false; this.out({ t: 'quiet' }); }
  }

  phrase(end) {
    // Запас перед первым словом; перед ним говорил кто-то другой — почти без запаса, чтобы его слово не прилипло
    const c = this.cur, x0 = this.all(), was = loudness(x0.subarray(Math.max(0, c.first - PRE), c.first)), from = Math.max(0, c.first - (this.own && was > this.own.db - 20 ? sec(.08) : PRE)), raw = x0.slice(from, end);
    let peak = 0;
    for (const v of raw) peak = Math.max(peak, Math.abs(v));
    const x = scaled(raw, clamp(.7 / (peak || 1), 1, 20)), r = this.words(x), said = (r.tokens || []).length > 0;
    if (said) this.learn(raw);
    this.out({ t: 'phrase', at: this.at - (c.len - from) / RATE * 1000, tokens: said ? r.tokens : [], times: said ? r.times : [],
      who: !said ? 0 : this.onlyMe && this.own ? 1 : this.person(x), sound: said ? this.sound(x) : '' });
  }

  learn(x) {
    const s = x.length / RATE, long = s >= 1.2 && this.embed(x);
    if (!long) return;
    const v = unit(long), db = loudness(x), add = (o) => { o.v = unit(o.v ? o.v.map((a, i) => a * Math.min(o.n, 40) + v[i]) : v); o.n++; o.s += s; o.db = o.n === 1 ? db : o.db * .8 + db * .2; };
    const save = (o, how) => { this.own = { v: o.v, n: o.n, s: o.s, db: o.db }; this.out({ t: 'voice', own: this.own, how }); };
    if (this.learning) { add(this.learning); if (this.learning.s >= KNOW - 1) { const o = this.learning; this.learning = null; save(o, 'learned'); } return; }
    if (this.own) { if (cos(v, this.own.v) >= .6) { add(this.own); if (this.own.n % 5 === 0) save(this.own, 'more'); } return; }
    let c = this.cands.find(o => cos(v, o.v) >= .5);
    if (!c) this.cands.push(c = { v: null, n: 0, s: 0, db: -100 });
    add(c);
    if (c.s >= KNOW && c.n >= 2 && this.cands.every(o => o === c || o.db < c.db + 3)) { this.cands = []; save(c, 'learned'); }      // наговорил достаточно и не тише остальных
  }
}

module.exports = { Ear, loudness, unit, RATE };
