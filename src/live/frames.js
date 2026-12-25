// Live-агент: экран. Кадры нумеруются по времени — STEP мс на номер, — поэтому номер никогда не съезжает: ни когда старое стёрто, ни после
// паузы записи, ни после перезапуска (счёт идёт дальше). Экран не менялся — картинка одна на много номеров. Последние секунды — только в
// памяти; человек заговорил — кадры, которым пора уходить, складываются во временную папку до ответа модели, потом стираются.
// Метки речи [x-y] (25.12, Илья): x — кадр сразу после прошлой метки, y — кадр, на котором кончилось последнее слово.
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const STEP = 100;                          // мс на один номер: 10 кадров в секунду
const MIN_FREE = 500 * 1048576;            // меньше на диске — во временную папку не пишем
const MAX_GET = 20;                        // кадров за один вызов
const MAX_BYTES = 3.5e6;                   // все кадры вызова вместе (запрос к сайту — до 12 МБ, base64 на треть длиннее, и в разговоре есть прошлые кадры)

class Frames {
  // resize(jpeg, { height | width }) → { b, w, h }; warn(текст) — сказать человеку; fresh(номер, jpeg) — экран поменялся («Быстро»)
  constructor({ dir, keepMs = 30000, first = 1, now = Date.now, resize = (b) => ({ b, w: 0, h: 0 }), warn = () => {}, fresh = () => {}, free = null }) {
    Object.assign(this, { dir, keepMs, first, now, resize, warn, fresh, list: [], pinned: new Set(), mark: first - 1, holding: false, warned: false });
    this.t0 = now();
    this.free = free || (() => { try { const s = fs.statfsSync(dir); return s.bavail * s.bsize; } catch (e) { return Infinity; } });
    fs.rmSync(dir, { recursive: true, force: true });      // остатки после сбоя
    fs.mkdirSync(dir, { recursive: true });
  }

  num(t = this.now()) { return this.first + Math.max(0, Math.floor((t - this.t0) / STEP)); }

  add(jpeg, now) {
    const sum = crypto.createHash('sha1').update(jpeg).digest('hex'), last = this.list[this.list.length - 1], id = this.num(now);
    if (last && last.sum === sum) { this.prune(now); return; }
    if (last && last.id >= id) this.drop(this.list.pop());                   // два снимка за один номер — остаётся новый
    if (this.list.length) this.list[this.list.length - 1].last = id - 1;          // до какого номера она была на экране
    this.list.push({ id, sum, from: now, last: Infinity, buf: jpeg, file: null });
    this.fresh(id, jpeg);
    this.prune(now);
  }

  drop(f) { if (f.file) fs.rmSync(f.file, { force: true }); }

  prune(now) {
    const out = [];
    for (const [i, f] of this.list.entries()) {
      const next = this.list[i + 1], old = next && next.from < now - this.keepMs;        // картинка жила до следующей
      if (!old || f.file) { out.push(f); continue; }
      if (!this.holding && !this.pinned.has(f.id)) continue;
      if (this.free() < MIN_FREE) {
        if (!this.warned) { this.warned = true; this.warn('На диске меньше 500 МБ: начало длинной фразы показать модели не получится'); }
        continue;
      }
      f.file = path.join(this.dir, `${f.id}.jpg`);
      fs.writeFileSync(f.file, f.buf);
      f.buf = null;
      out.push(f);
    }
    this.list = out;
  }

  pin(id) { this.pinned.add(id); }            // модель этот кадр видела: держим до выключения Live, чтобы к номеру можно было вернуться
  hold() { this.holding = true; }
  release(now, busy = false) {                // ответ получен — временное стираем (busy: второй агент ещё работает, его кадры не трогаем)
    if (busy) { this.warned = false; return; }
    this.holding = false; this.warned = false;
    this.list = this.list.filter(f => { if (!f.file || this.pinned.has(f.id)) return true; this.drop(f); return false; });
    this.prune(now);
  }
  clear() { this.pinned.clear(); this.release(Infinity); this.list = []; }

  // Метка для слов, кончившихся в момент end (мс). Прошлые метки не меняются: каждая начинается там, где кончилась предыдущая
  tag(end) {
    const last = Math.max(this.mark + 1, Math.min(this.num(end), this.num()));
    const from = Math.min(last, Math.max(this.mark + 1, this.oldest()));       // раньше уже стёрто
    this.mark = last;
    return from === last ? `[${last}]` : `[${from}-${last}]`;
  }

  oldest() {                                  // с какого номера память непрерывная: раньше — только отдельные кадры, которые модель уже видела
    let i = this.list.length - 1;
    if (i < 0) return this.num();
    while (i > 0 && this.list[i - 1].last === this.list[i].id - 1) i--;
    return this.list[i].id;
  }
  at(n) {                                     // картинка под номером; между виденным старым кадром и живой памятью — дыра: там точно не знаем
    let i = -1;
    while (i + 1 < this.list.length && this.list[i + 1].id <= n) i++;
    const f = this.list[i];
    return f && (n >= this.oldest() || n <= f.last) ? f : null;
  }

  // Ход игры: до трёх кадров по дороге (мельче) и последний — в размере, по которому нажимают
  clip(from, to) {
    const mid = [.3, .55, .8].map(k => Math.round(from + (to - from) * k)).filter((n, i, l) => n > from && n < to && l.indexOf(n) === i), last = this.at(to);
    const seen = new Set(last ? [last.id] : []), pick = mid.filter(n => { const f = this.at(n); if (!f || seen.has(f.id)) return false; seen.add(f.id); return true; });
    return [...(pick.length ? this.get(pick, 'small').shots : []), ...this.get([], 'act').shots];
  }

  // → { shots: [{ ids, url, w, h }], gone: [номера] }. Номера не названы — то, что на экране сейчас. Одна картинка на несколько номеров — один раз.
  // quality: standard — до 1080p, full — как на мониторе, act — 1568 точек по ширине (по таким снимкам нейросети точно попадают мышью)
  get(ids, quality) {
    const want = [...new Set((ids && ids.length ? ids : [this.num()]).map(Number).filter(Number.isFinite))], gone = [], hits = new Map();
    for (const n of want) {
      const f = this.at(n);
      if (!f) gone.push(n);
      else if (hits.has(f)) hits.get(f).push(n);
      else if (hits.size < MAX_GET) hits.set(f, [n]);
    }
    if (!hits.size && this.list.length) hits.set(this.list[this.list.length - 1], [this.num()]);
    const raw = [...hits].map(([f, n]) => { this.pin(f.id); return { ids: n, fid: f.id, b: f.buf || fs.readFileSync(f.file) }; });
    let how = quality === 'full' ? null : quality === 'act' ? { width: 1568 } : quality === 'small' ? { width: 768 } : { height: 1080 }, out;
    for (;;) {
      out = raw.map(x => ({ ids: x.ids, fid: x.fid, ...this.resize(x.b, how) }));
      if (out.reduce((s, x) => s + x.b.length, 0) <= MAX_BYTES || (how && how.height && how.height <= 480)) break;
      how = { height: how && how.height ? how.height * .75 | 0 : 1080 };       // много кадров — уменьшаем все поровну
    }
    return { gone, shots: out.map(x => ({ ids: x.ids, fid: x.fid, full: quality === 'full', w: x.w, h: x.h, url: 'data:image/jpeg;base64,' + x.b.toString('base64') })) };
  }
}

// Кадры сообщением для модели: подпись с номерами (и размером — по нему нажимают) и картинка
const label = (s) => `[${s.ids.length > 1 ? `кадры ${s.ids.join(', ')} — экран не менялся` : `кадр ${s.ids[0]}`}${s.w ? ` · ${s.w}×${s.h}` : ''}]`;
const parts = (shots) => shots.flatMap(s => [{ type: 'text', text: s.name || label(s) }, { type: 'image_url', image_url: { url: s.url }, fid: s.full ? -s.fid : s.fid }]);     // fid — номер картинки на ПК: второй раз ту же не шлём

module.exports = { Frames, parts, label, STEP, MAX_GET };
