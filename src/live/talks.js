// Live-агент: прошлые разговоры (27.12, Илья: каждое включение — новый разговор, но к старому можно вернуться, если попросить).
// Лежат только на этом компьютере: <папка live>/talks/<время начала>.json, без картинок. Хранятся последние KEEP.
'use strict';

const fs = require('fs');
const path = require('path');

const KEEP = 60, SHOW = 15, CHARS = 24000;
const clean = (s) => String(s).replace(/^\(второй агент работает[^\n]*\n/gm, '').replace(/\[#\d+(?:, дальше)?\] ?/g, '').replace(/ ?\[(?:\d+(?:-\d+)?|договорил|ещё говорит)\]/g, '').replace(/<\/?(voice|chat)>/g, ' ').replace(/<silent\/>/g, '').replace(/\u0301/g, '').trim();
const said = (m) => (typeof m.content === 'string' ? m.content : (m.content || []).filter(p => p.type === 'text').map(p => p.text).join('\n'));
const mine = (m) => m.role === 'user' && /(^|\n)\[#\d/.test(said(m));
const when = (id) => new Date(+id).toLocaleString('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
const stem = (w) => w.toLowerCase().replace(/ё/g, 'е').slice(0, 5);

class Talks {
  constructor(dir) { this.dir = path.join(dir, 'talks'); this.id = ''; this.old = path.join(dir, 'chat.json'); }
  file(id) { return path.join(this.dir, `${id}.json`); }
  read(f) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return null; } }
  put(f, x) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f + '.tmp', JSON.stringify(x)); fs.renameSync(f + '.tmp', f); }
  ids() { try { return fs.readdirSync(this.dir).map(f => (/^(\d+)\.json$/.exec(f) || [])[1]).filter(Boolean).sort((a, b) => b - a); } catch (e) { return []; } }

  // Новый разговор. Номера реплик и кадров продолжаются. Разговор прежних версий (один на всё) становится первым из прошлых
  begin(now = Date.now()) {
    const c = this.read(this.old) || {};
    if (Array.isArray(c.history) && c.history.length) { const id = String(c.at || now - 1000); if (!fs.existsSync(this.file(id))) this.put(this.file(id), { history: c.history }); }
    this.id = String(now);
    this.count = c.count || 0; this.frame = c.frame || 0;
    this.put(this.old, { count: this.count, frame: this.frame });
    for (const id of this.ids().slice(KEEP)) fs.rmSync(this.file(id), { force: true });
    return { count: this.count, frame: this.frame };
  }
  save(history, count, frame) {
    this.put(this.old, { count, frame });
    if (history.some(mine)) this.put(this.file(this.id), { history });
  }

  // Для нейросети: open — номер из списка: весь разговор; иначе список, при find — подходящие первыми
  ask({ find, open }) {
    if (open) {
      const id = String(open).replace(/\D/g, ''), d = id && id !== this.id && this.read(this.file(id));
      if (!d) return 'Такого разговора нет. Вызови без open — будет список.';
      const text = d.history.map(m => { const s = clean(said(m)); return !s || m.role === 'tool' ? '' : `${mine(m) ? 'Человек' : m.role === 'assistant' ? 'Ты' : '(приложение)'}: ${s}`; }).filter(Boolean).join('\n');
      return `Разговор, ${when(id)}. Продолжай его, как будто не прерывались:\n${text.length > CHARS ? '…' + text.slice(-CHARS) : text}`;
    }
    const want = String(find || '').split(/[^\p{L}\p{N}]+/u).filter(w => w.length > 2).map(stem);
    const list = this.ids().filter(id => id !== this.id).map(id => {
      const h = (this.read(this.file(id)) || { history: [] }).history, me = h.filter(mine).map(m => clean(said(m))), all = h.map(m => clean(said(m))).join(' ').toLowerCase().replace(/ё/g, 'е');
      return { id, n: me.length, first: (me.find(x => x.length > 12) || me[0] || '').replace(/\s+/g, ' ').slice(0, 110), last: (me[me.length - 1] || '').replace(/\s+/g, ' ').slice(0, 90), hit: want.filter(w => all.includes(w)).length };
    });
    if (!list.length) return 'Прошлых разговоров на этом компьютере нет.';
    if (want.length) list.sort((a, b) => b.hit - a.hit || b.id - a.id);
    return `Прошлые разговоры${want.length ? ' (сначала подходящие)' : ''}. Чтобы вернуться, вызови past_talks с open:\n` + list.slice(0, SHOW).map(x => `${x.id} · ${when(x.id)} · реплик ${x.n} · начало: «${x.first}»${x.n > 1 ? ` · конец: «${x.last}»` : ''}`).join('\n');
  }
}

module.exports = { Talks };
