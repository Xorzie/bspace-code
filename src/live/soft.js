// Что fly может делать, пока человек ещё не договорил (28.12, Илья): только то, что легко вернуть, — открыть, показать окно, перейти, нажать обычную
// надпись, напечатать без Enter. Остальное (отправка, удаление, оплата, ход в партии, запуск файла) ждёт конца речи: talk.js settled().
'use strict';

// Надписи, после которых уже не вернуть. Лучше лишний раз подождать полторы секунды, чем нажать раньше времени
const HARD = /(^|[^\p{L}])(да|ок|ok|okay|yes|нет|no|готово|done|отправ|послать|send|submit|опублик|publish|post|удал|delete|remove|стер|очист|clear|erase|discard|сброс|reset|оплат|плат[иё]|pay|куп|buy|заказ|order|checkout|подпис|subscribe|подтверд|confirm|соглас|принима|принять|accept|agree|allow|разреш|install|установ|uninstall|сохран|save|замен|replace|перезапис|overwrite|выйти|выход|log ?out|sign ?out|exit|quit|закр|close|отмен|cancel|примен|apply|merge|commit|push|deploy|запус|run|start|старт|stop|останов|перезагр|restart|shut|выключ|включ|блокир|block|заблок|ban|вызов|позвон|call|join|присоедин|resign|сдаться|перевести|transfer|withdraw|вывести)/iu;
const KEYS = /^(tab|shift\+tab|up|down|left|right|home|end|page ?up|page ?down|pgup|pgdn|ctrl\+(f|l|t|n|a|c|home|end|tab))$/i;
const plain = (name) => !!String(name || '').trim() && !HARD.test(String(name));

function soft(a) {
  if (!a || typeof a !== 'object') return true;                            // непонятное действие control.js и так не выполнит
  switch (a.do) {
    case 'window': case 'move': case 'scroll': case 'wait': return true;
    case 'open': { const t = String(a.text || '').trim(); return /^https?:\/\/[^\s]+$/i.test(t) || /^[\w .+-]{1,40}$/.test(t); }      // сайт или имя программы; файл по пути может оказаться скриптом
    case 'click': return plain(a.name) && (a.button || 'left') === 'left';
    case 'clicks': return Array.isArray(a.names) && a.names.length > 0 && !(a.points || []).length && a.names.every(plain);
    case 'type': return !/[\r\n]/.test(String(a.text || ''));
    case 'key': return KEYS.test(String(a.keys || '').replace(/\s*\+\s*/g, '+').trim());
    default: return false;
  }
}

module.exports = { soft };
