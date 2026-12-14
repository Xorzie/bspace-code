// Окно обновлений б.space code (14.12): вместо системных окошек. Данные и ответ — через window.upd (update-preload.js).
'use strict';
(() => {
  const $ = (id) => document.getElementById(id);
  let count = 0;
  const fit = () => window.upd.height(Math.ceil(document.getElementById('wrap').getBoundingClientRect().height) + 2);
  window.upd.onData((d) => {
    document.documentElement.lang = d.ru ? 'ru' : 'en';
    $('msg').textContent = d.message || '';
    $('ver').textContent = d.sub || '';
    $('detail').textContent = d.detail || '';
    $('detail').hidden = !d.detail;
    if (d.notes) { $('notes-t').textContent = d.ru ? 'Что нового' : 'What’s new'; $('notes-b').textContent = d.notes; }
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
    const first = box.querySelector('button');
    if (first) first.focus();
    fit();
  });
  window.upd.onProgress((p) => {
    $('prog').hidden = false;
    $('bar').style.width = Math.max(0, Math.min(100, p.percent || 0)) + '%';
    $('pct').textContent = p.text || '';
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && count) window.upd.choose(count - 1); });
})();
