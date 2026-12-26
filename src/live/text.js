// Live-агент: текст. Чистка речи (решение Ильи 21.12: убрать «эм», повторы, оговорки), словарь разработчика, нарезка на фразы.
'use strict';

const FILLER = /^(э+м*|м+|а+м+|э+э+|хм+|кхм+|u+h+|u+m+|e+r+m*|h+m+)$/i;
const bare = (w) => w.toLowerCase().replace(/\u0301/g, '').replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');

// Как термины звучат → как пишутся. Модель слышит английские слова сама; здесь то, что она стабильно пишет по-русски.
const TERMS = {
  'энджинкс': 'nginx', 'нджинкс': 'nginx', 'энжинкс': 'nginx', 'юз эффект': 'useEffect', 'юзэффект': 'useEffect', 'юз стейт': 'useState',
  'юзстейт': 'useState', 'юз реф': 'useRef', 'юз мемо': 'useMemo', 'докер файл': 'Dockerfile', 'докерфайл': 'Dockerfile',
  'докер композ': 'docker compose', 'гитигнор': '.gitignore', 'гит игнор': '.gitignore', 'пэкэдж джейсон': 'package.json',
  'пакадж джейсон': 'package.json', 'джейсон': 'JSON', 'ридми': 'README', 'тайпскрипт': 'TypeScript', 'джаваскрипт': 'JavaScript',
  'фаст апи': 'FastAPI', 'фастапи': 'FastAPI', 'постгрес': 'PostgreSQL', 'эскьюлайт': 'SQLite', 'вебсокет': 'WebSocket', 'вэбсокет': 'WebSocket',
  'локалхост': 'localhost', 'кубернетис': 'Kubernetes', 'кубернетес': 'Kubernetes', 'эс эс аш': 'SSH', 'си эс эс': 'CSS', 'эйч ти эм эль': 'HTML',
  'б спейс': 'б.space', 'бэ спейс': 'б.space', 'бе спейс': 'б.space', 'би спейс': 'б.space', 'бэк спейс': 'б.space', 'бек спейс': 'б.space', 'бэйс спейс': 'б.space', 'бейс спейс': 'б.space', 'b space': 'б.space',
};
// «б.space» распознавание пишет как «бэкспейс», «BSpace», «бэйс» (26.12, Илья). Клавишу Backspace не трогаем: «нажми бэкспейс»
const BRAND = /(?<![\p{L}\p{N}.])(?:(?:б|бэ|бе|би|b|be|bee)[\s.-]{0,2}(?:sp[ae]ce|сп[еэ]йс)|б[эе]к[\s-]?сп[еэ]йс|back[\s-]?space|б[эе]йс(?:[\s-]?сп[еэ]йс)?|base[\s-]?space)(?:а|у|ом|е)?(?![\p{L}\p{N}])/giu;
const KEY = /(?:наж|клавиш|кнопк|зажм|press|hit|key|дат[аы]|data)[\p{L}]*(?:\s+(?:на|the|клавишу|кнопку))?\s+$/iu;
const brand = (text) => text.replace(BRAND, (m, at) => (KEY.test(text.slice(0, at)) ? m : 'б.space'));
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
let rx = null, rxKey = '';
function dict(own) {
  const map = new Map(Object.entries(TERMS));
  for (const t of own || []) {                       // свой словарь: «звучит = пишется» или просто слово (тогда правим регистр)
    const [a, b] = String(t).split('=').map(x => x.trim());
    if (a) map.set(a.toLowerCase(), b || a);
  }
  return map;
}
function terms(text, own) {
  const map = dict(own);
  const key = [...map.keys()].join('|');
  if (key !== rxKey) { rxKey = key; rx = new RegExp(`(?<![\\p{L}\\p{N}])(${[...map.keys()].sort((a, b) => b.length - a.length).map(esc).join('|')})(?![\\p{L}\\p{N}])`, 'giu'); }
  return brand(text.replace(rx, (m) => map.get(m.toLowerCase()) || m));
}

// words: [{ w, …}] → те же объекты без «эм» и повторов («надо надо сделать», «давай сде… давай сделаем» не трогаем — смысл)
function clean(words) {
  const out = [];
  for (const x of words) {
    const b = bare(x.w);
    if (!b || FILLER.test(b)) {                      // знак препинания выброшенного «эм,» не теряем, если он конец фразы
      if (/[.!?]$/.test(x.w) && out.length && !/[.!?]$/.test(out[out.length - 1].w)) out[out.length - 1] = { ...out[out.length - 1], w: out[out.length - 1].w.replace(/[,;:]$/, '') + x.w.slice(-1) };
      continue;
    }
    const last = out[out.length - 1];
    if (last && bare(last.w) === b && b.length > 1 && !/[.!?]$/.test(last.w)) { out[out.length - 1] = x; continue; }
    out.push(x);
  }
  return out;
}

// Термин из двух-трёх слов («юз эффект») → одно слово: метка кадров не должна встать посреди него
function join(words, own) {
  const map = dict(own), out = [];
  for (let i = 0; i < words.length; i++) {
    const n = [3, 2].find(k => i + k <= words.length && map.has(words.slice(i, i + k).map(x => bare(x.w)).join(' ')));
    if (!n) { out.push(words[i]); continue; }
    const part = words.slice(i, i + n), tail = (part[n - 1].w.match(/[^\p{L}\p{N}]+$/u) || [''])[0];
    out.push({ ...part[0], end: part[n - 1].end, w: map.get(part.map(x => bare(x.w)).join(' ')) + tail });
    i += n - 1;
  }
  return out;
}

// Токены распознавания («▁при», «вет») с метками времени (секунды) → слова [{ w, t — начало, e — последний слог }]
function toWords(tokens, times) {
  const out = [];
  tokens.forEach((tok, i) => {
    const start = /^[▁ ]/.test(tok), s = tok.replace(/[▁ ]/g, '');
    if (start || !out.length) out.push({ w: s, t: times[i] || 0, e: times[i] || 0 });
    else { out[out.length - 1].w += s; if (/[\p{L}\p{N}]/u.test(s)) out[out.length - 1].e = times[i] || 0; }
  });
  return out.filter(x => x.w);
}

// Потоковая нарезка голоса на фразы: чем раньше первая законченная фраза, тем раньше человек слышит ответ
class Phrases {
  constructor() { this.buf = ''; }
  feed(text, last) {
    this.buf += text;
    const out = [];
    for (;;) {
      const m = this.buf.match(/^[\s\S]*?[.!?…]+(?=\s)|^[\s\S]*?\n/) || (this.buf.length > 160 && this.buf.match(/^[\s\S]{60,160}[,;:—](?=\s)/));
      if (!m) break;
      this.buf = this.buf.slice(m[0].length);
      if (m[0].trim()) out.push(m[0].trim());
    }
    if (last) { if (this.buf.trim()) out.push(this.buf.trim()); this.buf = ''; }
    return out;
  }
}
const lang = (s) => /[а-яё]/i.test(s) ? 'ru' : 'en';

module.exports = { clean, brand, terms, join, toWords, Phrases, lang, bare };
