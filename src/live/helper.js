// Live-агент: второй агент (25.12, решение Ильи). Live-агентов не больше двух: главный — выбранная нейросеть, он ведёт разговор; второй —
// слабее и дешевле (простое) или сильнее (трудное), и только на время одной задачи. Главный сам пишет ему задание и выбирает, какие сообщения
// человека и кадры показать. Управление компьютером — у одного из двух. Закончил — отдаёт главному отчёт и снимки.
//   turn(body, onEvent, signal) — шаг на сервере;  control, frames() — общие с главным;  image(путь) → { url, w, h } | null;  ui(событие)
'use strict';

const { parts } = require('./frames');

const MAX_STEPS = 60, MAX_PLAY = 600;
const PICS = 120, PIC_CHARS = 24e6;          // предел поставщиков на один запрос; обычно раньше кончается контекст — тогда сводка (talk.js compact)
const LEAVE = 60, LEAVE_CHARS = 12e6;

// Картинки остаются в разговоре под своими номерами (25.12, Илья): к ним можно вернуться, и кэш разговора у поставщика цел. Накопилось много —
// самые старые убираем сразу пачкой (каждая правка старого сбрасывает кэш), номер и подпись остаются. Снимки последнего сообщения не трогаем
function thin(history, leave = 0) {        // leave — убрать все, кроме стольких последних, прямо сейчас (второй агент у предела контекста)
  const at = history.flatMap((m, i) => (Array.isArray(m.content) ? m.content.map((p, j) => (p.type === 'image_url' ? [i, j, p.image_url.url.length] : null)).filter(Boolean) : []));
  let n = at.length, size = at.reduce((s, x) => s + x[2], 0);
  if (!leave && n <= PICS && size <= PIC_CHARS) return;
  for (const [i, j, len] of at) {
    if (leave ? n <= leave : (n <= LEAVE && size <= LEAVE_CHARS) || i === history.length - 1) break;
    history[i].content[j] = { type: 'text', text: '(картинка убрана, чтобы не занимать место)' };
    n--; size -= len;
  }
  textOnly(history);
}
const textOnly = (history) => history.forEach((m) => { if (Array.isArray(m.content) && m.content.every(p => p.type === 'text')) m.content = m.content.map(p => p.text).join('\n'); });
// Для записи на диск: снимков экрана там нет, только подписи
const noPics = (m) => (Array.isArray(m.content) ? { ...m, content: m.content.map(p => (p.type === 'text' ? p.text : '(картинка была показана)')).join('\n') } : m);

class Helper {
  constructor(d) { Object.assign(this, d); this.job = null; }
  busy() { return !!this.job; }

  // o: { who — «модель:effort» из списка, effort, title, task, context, said — выбранные сообщения человека, shots, control }
  start(o, done) {
    if (this.job) return `Второй агент ещё занят («${this.job.title}»). Одновременно он может быть только один: подожди или останови его через helper_message.`;
    if (o.control && !this.control.take('helper', o.title)) return 'Мышь и клавиатура сейчас у тебя. Закончи действия или дай задачу без управления компьютером.';
    const text = [`## Задача\n${o.task}`, o.context ? `## Что нужно знать\n${o.context}` : '', o.said.length ? `## Сообщения человека дословно\n${o.said.join('\n')}` : '',
      o.control ? 'Мышь и клавиатура — у тебя.' : 'Мыши и клавиатуры у тебя нет: посмотри, что нужно, и ответь.'].filter(Boolean).join('\n\n');
    const job = this.job = { ...o, ac: new AbortController(), inbox: [], name: '', steps: 0, used: 0, limit: Infinity, history: [{ role: 'user', content: o.shots.length ? [{ type: 'text', text }, ...parts(o.shots)] : text }] };
    this.loop(job).catch(e => ({ text: '', error: e.message || String(e) })).then((r) => {
      if (this.job !== job) return;                        // остановили — отчёт уже отдан
      this.end(job, r, done);
    });
    job.done = done;
    return `Второй агент взялся${o.control ? ' и управляет компьютером' : ''}. Отчёт придёт отдельным сообщением — пока продолжай разговор.`;
  }

  end(job, r, done) {
    this.job = null;
    if (job.control) this.control.release('helper');
    const who = job.name || 'Второй агент', shots = r.shots || [];
    done({ title: job.title, done: true, helper: who, ok: !r.error, shots,
      text: `[Второй агент ${who}: ${r.error ? `задача «${job.title}» не закончена: ${r.error}` : `задача «${job.title}» закончена`}]${r.text ? '\n' + r.text : ''}${shots.length ? `\nПриложил снимков: ${shots.length}.` : ''}` });
  }

  tell(text, stop) {
    const job = this.job;
    if (!job) return 'Второй агент сейчас не работает.';
    if (stop) { this.stop(text || 'главный остановил'); return 'Остановлен. Его отчёт — в следующем сообщении.'; }
    job.inbox.push(String(text || ''));
    return 'Передано: он прочитает перед следующим действием.';
  }

  stop(why, quiet) {
    const job = this.job;
    if (!job) return;
    job.ac.abort();
    if (quiet) { this.job = null; if (job.control) this.control.release('helper'); return; }
    this.end(job, { error: why, text: job.last ? `Последнее, что он написал: ${job.last}` : '' }, job.done);
  }

  async loop(job) {
    const h = job.history;
    for (; job.steps < (job.played ? MAX_PLAY : MAX_STEPS); job.steps++) {
      if (job.inbox.length) h.push({ role: 'user', content: `[Главный передал] ${job.inbox.splice(0).join('\n')}` });
      thin(h, job.used > job.limit * .9 ? 10 : 0);
      let raw = '', calls = null, err = null, scale = 0;
      await this.turn({ messages: h, role: 'helper', model: job.model, effort: job.effort, control: !!job.control, game: !!job.played }, (e) => {
        if (e.t === 'model') { job.name = e.name; scale = e.scale || 0; job.limit = e.limit || Infinity; }
        else if (e.t === 'tools') calls = e.calls;
        else if (e.t === 'end') { raw = e.raw || ''; job.used = e.used || 0; if (e.usd) this.ui({ t: 'cost', usd: e.usd }); }
        else if (e.t === 'error') err = e.text;
      }, job.ac.signal);
      if (this.job !== job) return {};
      if (err) return { error: err, text: job.last || '' };
      if (raw.trim()) { job.last = raw.trim().slice(0, 1500); this.ui({ t: 'helper', title: job.title, text: job.last.slice(0, 200) }); }
      if (!calls && !raw.trim()) return { error: 'нейросеть прислала пустой ответ', text: job.last || '' };
      h.push({ role: 'assistant', content: raw, ...(calls ? { tool_calls: calls } : {}) });
      if (!calls) return { text: raw.trim().slice(0, 6000) };                            // ответил словами — это и есть отчёт
      let shots = [], fin = null;
      for (const c of calls) {
        const r = await this.tool(job, c, scale);
        if (this.job !== job) return {};
        h.push({ role: 'tool', tool_call_id: c.id, content: r.text });
        shots.push(...(r.shots || []));
        fin = fin || r.fin;
      }
      if (fin) return fin;
      if (shots.length) h.push({ role: 'user', content: parts(shots) });
    }
    return { error: `сделано ${job.steps} шагов — это предел на одну задачу`, text: job.last || '' };
  }

  async tool(job, c, scale) {
    let a = {};
    try { a = JSON.parse(c.function.arguments || '{}'); } catch (e) { return { text: 'Аргументы — не JSON, повтори вызов.' }; }
    const f = this.frames(), n = c.function.name;
    if (n === 'get_frames') return look(f, a, !!job.control, job.history);
    if (n === 'act') {
      if (!job.control) return { text: 'Мыши и клавиатуры у тебя нет.' };
      const r = await this.control.act('helper', a, { name: job.title, scale });
      if (r.halted && this.job === job) { this.stop('управление остановил человек'); return { text: r.text }; }
      return { text: r.text, shots: r.shot ? [r.shot] : [] };
    }
    if (n === 'play') {
      if (!job.control) return { text: 'Мыши и клавиатуры у тебя нет.' };
      const r = await this.control.play('helper', a, { name: job.title, scale });
      if (r.halted && this.job === job) { this.stop('игру остановил человек'); return { text: r.text }; }
      job.played = job.played || !!r.playing;
      return r;
    }
    if (n === 'finish') {
      const shots = Array.isArray(a.frames) && a.frames.length && f ? f.get(a.frames, 'standard').shots : [], miss = [];
      for (const p of (Array.isArray(a.files) ? a.files : []).slice(0, 5)) {                // картинки, которые он сделал сам
        const x = await this.image(String(p)).catch(() => null);
        if (x) shots.push({ ids: [], name: `[файл ${p}]`, ...x }); else miss.push(p);
      }
      return { text: 'Принято.', fin: { shots, text: String(a.report || '').slice(0, 6000) + (miss.length ? `\nНе открылись как картинки: ${miss.join(', ')}` : '') } };
    }
    return { text: 'Такого инструмента нет.' };
  }
}

// get_frames — один и тот же у обоих агентов. У кого мышь — кадры в размере, по которому нажимают
function look(frames, a, act, history = []) {
  if (!frames) return { text: 'Запись экрана выключена, кадров нет.', shots: [] };
  const r = frames.get(Array.isArray(a.ids) ? a.ids : [], a.quality === 'full' ? 'full' : act ? 'act' : 'standard');
  const had = new Map(), again = [];                       // картинка уже есть в разговоре — называем, под каким номером
  for (const m of history) if (Array.isArray(m.content)) m.content.forEach((p, i) => { if (p.fid) had.set(p.fid, (/\d+/.exec(m.content[i - 1].text) || [''])[0]); });
  const shots = r.shots.filter((s) => { const n = had.get(-s.fid) || (!s.full && had.get(s.fid)); if (n) again.push(s.ids.join(', ') === n ? `кадр ${n}` : `${s.ids.join(', ')} — та же картинка, что кадр ${n}`); return !n; });
  return { shots, text: [shots.length ? `Кадров: ${shots.length}, они в следующем сообщении.` : again.length ? '' : 'Кадров пока нет.', again.length ? `Уже есть выше в разговоре: ${again.join('; ')}.` : '',
    r.gone.length ? `Стёрты из памяти: ${r.gone.join(', ')}; самый старый оставшийся — ${frames.oldest()}.` : ''].filter(Boolean).join(' ') };
}

module.exports = { Helper, look, thin, noPics };
