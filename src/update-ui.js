// Окно обновлений б.space code (14.12): вместо системных окошек. Данные и ответ — через window.upd (update-preload.js).
// 19.12 (0.1.6): «Что нового» — Markdown (жирный, списки, заголовки, `код`, ссылки текстом) вместо сырого текста;
// фокус кнопки без прокрутки страницы (раньше окно рождалось 200 px, фокус прокручивал вниз — шапка «прилипала» к верху).
'use strict';
(() => {
  const $ = (id) => document.getElementById(id);
  let count = 0;
  const fit = () => window.upd.height(Math.ceil(document.getElementById('wrap').getBoundingClientRect().height) + 2);

  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  // строчная разметка — уже по экранированному тексту
  const inline = (s) => esc(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/__([^_]+)__/g, '<strong>$1</strong>')
    .replace(/(^|[\s(])\*([^*\s][^*]*)\*(?=[\s).,!?:;]|$)/g, '$1<em>$2</em>')
    .replace(/\[([^\]]+)\]\((?:[^)]+)\)/g, '$1');            // ссылки — только текст (окно без переходов)
  function markdown(src) {
    const out = [];
    let list = null;
    const closeList = () => { if (list) { out.push(`</${list}>`); list = null; } };
    for (const raw of String(src || '').replace(/\r/g, '').split('\n')) {
      const line = raw.trimEnd();
      let m;
      if ((m = line.match(/^\s*[-*•]\s+(.*)$/))) {
        if (list !== 'ul') { closeList(); out.push('<ul>'); list = 'ul'; }
        out.push(`<li>${inline(m[1])}</li>`);
      } else if ((m = line.match(/^\s*\d+[.)]\s+(.*)$/))) {
        if (list !== 'ol') { closeList(); out.push('<ol>'); list = 'ol'; }
        out.push(`<li>${inline(m[1])}</li>`);
      } else if ((m = line.match(/^\s*#{1,6}\s+(.*)$/))) {
        closeList();
        out.push(`<h4>${inline(m[1])}</h4>`);
      } else if (!line.trim()) {
        closeList();
      } else {
        closeList();
        out.push(`<p>${inline(line)}</p>`);
      }
    }
    closeList();
    return out.join('');
  }

  window.upd.onData((d) => {
    document.documentElement.lang = d.ru ? 'ru' : 'en';
    $('msg').textContent = d.message || '';
    $('ver').textContent = d.sub || '';
    $('detail').textContent = d.detail || '';
    $('detail').hidden = !d.detail;
    if (d.notes) { $('notes-t').textContent = d.ru ? 'Что нового' : 'What’s new'; $('notes-b').innerHTML = markdown(d.notes); }
    $('notes').hidden = !d.notes;
    $('prog').hidden = !d.progress;
    const box = $('btns');
    box.textContent = '';
    count = (d.buttons || []).length;
    (d.buttons || []).forEach((label, i) => {
      const b = document.createElement('button');
      b.textContent = label;
      if (i === 0 && count > 1) b.className = 'main';
      b.onclick = () => window.upd.choose(i);
      box.appendChild(b);
    });
    // кнопки справа налево: главная — правее
    box.style.flexDirection = 'row-reverse';
    fit();
    const first = box.querySelector('button');
    if (first) first.focus({ preventScroll: true });
    window.scrollTo(0, 0);
    document.documentElement.scrollTop = document.body.scrollTop = 0;
  });
  window.upd.onProgress((p) => {
    $('prog').hidden = false;
    $('bar').style.width = Math.max(0, Math.min(100, p.percent || 0)) + '%';
    $('pct').textContent = p.text || '';
  });
  // окно могли растянуть / шрифт подгрузился позже — подогнать высоту ещё раз
  if (window.ResizeObserver) new ResizeObserver(() => { if (count) fit(); }).observe(document.getElementById('wrap'));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && count) window.upd.choose(count - 1); });
})();
