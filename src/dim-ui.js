// Затемнение под окном обновления (dim.html): клик мимо окна или Esc = последняя кнопка («Позже»). 19.12 (0.1.6).
'use strict';
document.addEventListener('mousedown', () => window.upd.choose(9999));
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') window.upd.choose(9999); });
