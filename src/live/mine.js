// Live-агент: игры на Java (Minecraft) в настоящем фоне (25.12, просьба Ильи). Внутрь работающей игры штатным способом Java подключаем помощника
// (play.jar, исходник — agent/bspace-play): он передаёт ей нажатия и повороты, а игра считает своё окно активным. Мышь, клавиатура и активное окно
// человека не трогаются, игру можно закрыть другими окнами. Файлы игры не меняются. Команды и ответы — как у input.js: f, p, x, r.
// Подходит: Java 16+ (Minecraft 1.17 и новее). Старее и не на Java — null: играем обычным способом.
'use strict';

const { execFile } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const path = require('path');

class Mine {
  // look — { hwnd, pid, cls, frame: [x, y, w, h], client: [x, y, w, h], glfw, exe }; dir — папка приложения для play.jar
  static fits(look) { return /javaw?\.exe$/i.test(look.exe) && fs.existsSync(path.join(path.dirname(look.exe), 'attach.dll')); }

  constructor(look, dir, onUser = () => {}) { this.look = look; this.dir = dir; this.onUser = onUser; this.waiting = []; this.dead = false; }

  async start() {
    const jar = fs.readFileSync(path.join(__dirname, 'play.jar')), file = path.join(this.dir, `play-${crypto.createHash('sha256').update(jar).digest('hex').slice(0, 12)}.jar`);
    fs.mkdirSync(this.dir, { recursive: true });
    if (!fs.existsSync(file)) fs.writeFileSync(file, jar);                      // внутри приложения файлы лежат в архиве, игре нужен настоящий
    const key = crypto.randomBytes(16).toString('hex'), srv = this.srv = net.createServer();
    await new Promise((res, rej) => { srv.once('error', rej); srv.listen(0, '127.0.0.1', res); });
    try {
      await new Promise((res, rej) => {
        const t = setTimeout(() => rej(new Error('игра не ответила')), 15000);
        srv.on('connection', (s) => {
          let buf = '', ok = false;
          s.setNoDelay(true); s.on('error', () => {});
          s.on('data', (d) => {
            buf += d;
            for (let i; (i = buf.indexOf('\n')) >= 0;) {
              const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
              if (!ok) { if (l !== key || this.s) { s.destroy(); return; } ok = true; this.s = s; this.waiting.push({ res: () => { clearTimeout(t); res(); }, rej: (e) => { clearTimeout(t); rej(e); } }); continue; }        // чужой не подключится
              if (l.startsWith('u ')) { this.onUser(l.slice(2)); continue; }
              const w = this.waiting.shift();
              if (w) l.startsWith('err') ? w.rej(new Error(Buffer.from(l.slice(4), 'base64').toString('utf8'))) : w.res(l.slice(3));
            }
          });
          s.on('close', () => { if (ok) this.end(); });
        });
        execFile(path.join(path.dirname(this.look.exe), 'java.exe'), ['-cp', file, 'bspace.play.Attach', String(this.look.pid), file, `${srv.address().port}:${key}:${this.look.glfw}`], { windowsHide: true, timeout: 15000 },
          (e, out, err) => { if (e) { clearTimeout(t); rej(new Error('не подключился к игре: ' + ((err || e.message).trim().split('\n').find(x => /Exception|Error/.test(x)) || e.message).slice(0, 200))); } });
      });
    } finally { srv.close(); }
    return this;
  }
  end() { if (this.dead) return; this.dead = true; this.waiting.splice(0).forEach(w => w.rej(new Error('игра закрылась'))); }
  run(lines) { return Promise.all(lines.map(l => new Promise((res, rej) => { if (this.dead || !this.s) { rej(new Error('игра закрылась')); return; } this.waiting.push({ res, rej }); this.s.write(l + '\n'); }))); }
  cancel() { if (this.s && !this.dead) this.s.write('x\n'); }
  stop() { if (this.s) this.s.end(); this.end(); }                               // помощник внутри игры сам всё отпустит

  // Точка снимка окна → доли содержимого окна (без заголовка)
  point(x, y, w, h) { const [fx, fy, fw, fh] = this.look.frame, [cx, cy, cw, ch] = this.look.client; return [(fx + x / w * fw - cx) / cw, (fy + y / h * fh - cy) / ch].map(v => Math.max(0, Math.min(1, v)).toFixed(4)); }
}

// Ответ input.js «look …» → объект
function parse(s) {
  const a = String(s).split(' ');
  if (a[0] !== 'look') return null;
  const n = a.slice(4, 12).map(Number);
  return { hwnd: a[1], pid: +a[2], cls: a[3], frame: n.slice(0, 4), client: n.slice(4), glfw: a[12], exe: Buffer.from(a[13] || '', 'base64').toString('utf8') };
}

module.exports = { Mine, parse };
