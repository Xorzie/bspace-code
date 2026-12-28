// Live-агент: окошко. Кружок с волнами (WebGL), микрофон, запись экрана, воспроизведение голоса, подписи и разговор текстом.
'use strict';
const $ = (id) => document.getElementById(id), send = (m) => window.live.send(m);
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
let state = 'loading', opts = { screen: true, pause: 5 }, muted = false, micLevel = 0, open = false;

// --- кружок: шар с текущими внутри волнами и кольцами вокруг. Громкость двигает волны, состояние меняет цвет и темп ---
const LOOK = {               // [цвет A, цвет B, темп, сила волн, вращение]
  loading: [[.3, .36, .5], [.6, .68, .82], .5, .22, 1], listening: [[.2, .36, 1], [.25, .82, .98], .3, .3, 0], hearing: [[.04, .55, .95], [.3, .98, .74], .7, .42, 0],
  thinking: [[.42, .26, 1], [.94, .5, .98], .85, .36, 1], speaking: [[1, .33, .45], [1, .74, .36], .6, .38, 0], muted: [[.27, .28, .33], [.5, .52, .58], .1, .12, 0], error: [[.72, .12, .18], [1, .42, .36], .2, .2, 0],
};
const FRAG = `precision highp float;uniform vec2 r;uniform float t,v,w,s;uniform vec3 a,b;
float h(vec3 p){p=fract(p*.3183+.1);p*=17.;return fract(p.x*p.y*p.z*(p.x+p.y+p.z));}
float n(vec3 x){vec3 i=floor(x),f=fract(x);f=f*f*f*(f*(f*6.-15.)+10.);return mix(mix(mix(h(i),h(i+vec3(1,0,0)),f.x),mix(h(i+vec3(0,1,0)),h(i+vec3(1,1,0)),f.x),f.y),mix(mix(h(i+vec3(0,0,1)),h(i+vec3(1,0,1)),f.x),mix(h(i+vec3(0,1,1)),h(i+vec3(1,1,1)),f.x),f.y),f.z);}
void main(){vec2 p=(gl_FragCoord.xy*2.-r)/r.y*1.72;float d=length(p),g=atan(p.y,p.x)+s*t*1.3;vec4 c=vec4(0);
c=vec4(mix(a,b,.4),1.)*exp(-max(0.,d-1.)*5.5)*(.16+v*.3);
for(int i=3;i>0;i--){float k=float(i),y=t*(.9+k*.23)*(mod(k,2.)*2.-1.);vec2 q=vec2(cos(g),sin(g))*(.75+k*.22);
float e=1.+.03*k+(w*.8+v*.95)*(.18+.13*k)*smoothstep(.18,.92,n(vec3(q+k*3.7,y))*.72+n(vec3(q*2.3-k,y*1.4+5.))*.28);
float x=smoothstep(e+.012,e-.012,d),l=smoothstep(.05,0.,abs(d-e+.02));vec3 m=mix(a,b,clamp(k*.36-.1+.35*sin(g+y),0.,1.));float o=x*(.2+.05*(3.-k))+l*x*.42;c=vec4(m,1.)*o+c*(1.-o);}
if(d<1.015){float z=sqrt(max(0.,1.-d*d));vec3 m=vec3(p*.92,z);float y=t*.55;m.xz=mat2(cos(y*s),-sin(y*s),sin(y*s),cos(y*s))*m.xz;
vec3 o=vec3(n(m*1.15+vec3(0,y,3)),n(m*1.15+vec3(5,2,y)),n(m*1.1+y*.8));float f=n(m*1.05+o*(1.5+v*1.4)+vec3(y*.5,0,0));
vec3 u=mix(a*.82,mix(a,b,.5),smoothstep(.2,.6,f));u=mix(u,b,smoothstep(.42,.8,f+p.y*.12));u+=mix(b,vec3(1),.5)*pow(smoothstep(.42,.9,o.x*.6+f*.45),2.)*(.38+v*.5);
float j=pow(1.-z,2.4);u*=.84+.2*z+p.y*.1;u+=mix(b,vec3(1),.3)*j*.5;u+=pow(max(0.,dot(vec3(p,z),normalize(vec3(-.4,.66,.64)))),9.)*.2;
float e=smoothstep(1.015,.985,d);c=vec4(u,1.)*e+c*(1.-e);}
gl_FragColor=clamp(c,0.,1.);}`;
(function orb() {
  const cv = $('orb'), gl = cv.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: false, powerPreference: 'low-power' });
  if (!gl) { cv.style.background = 'radial-gradient(circle at 35% 30%, #7fd8ff, #2a55f0 65%, #101840)'; cv.style.transform = 'scale(.6)'; return; }
  const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) console.error(gl.getShaderInfoLog(s)); return s; };
  const pr = gl.createProgram();
  gl.attachShader(pr, sh(gl.VERTEX_SHADER, 'attribute vec2 p;void main(){gl_Position=vec4(p,0,1);}')); gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, FRAG));
  gl.linkProgram(pr); gl.useProgram(pr);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0); gl.bindAttribLocation(pr, 0, 'p'); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  const u = Object.fromEntries(['r', 't', 'v', 'w', 's', 'a', 'b'].map(k => [k, gl.getUniformLocation(pr, k)]));
  const cur = { a: [.3, .3, .4], b: [.5, .5, .6], sp: .3, w: .1, s: 0, v: 0, t: 7 };
  let last = 0;
  const frame = (now) => {
    requestAnimationFrame(frame);
    const L = LOOK[muted && state !== 'speaking' && state !== 'thinking' ? 'muted' : state] || LOOK.listening, level = state === 'speaking' ? voiceLevel() : state === 'hearing' ? micLevel : 0;
    const quiet = calm || (state === 'listening' || muted), dt = (now - last) / 1000;
    if (dt < (calm ? .2 : quiet || document.body.classList.contains('control') ? 1 / 24 : state === 'speaking' || state === 'hearing' ? 1 / 60 : 1 / 30) - .003) return;          // в тишине и за работой 24 кадра в секунду: видеокарта — для программ человека
    last = now;
    const k = Math.min(1, dt * 5), to = (x, y) => x + (y - x) * k;
    cur.a = cur.a.map((x, i) => to(x, L[0][i])); cur.b = cur.b.map((x, i) => to(x, L[1][i])); cur.sp = to(cur.sp, L[2]); cur.w = to(cur.w, L[3]); cur.s = to(cur.s, L[4]);
    cur.v += (Math.min(1, level) - cur.v) * Math.min(1, dt * (level > cur.v ? 18 : 6));
    cur.t += Math.min(.1, dt) * cur.sp * (1 + cur.v * 1.6) * (calm ? .3 : 1);
    gl.viewport(0, 0, cv.width, cv.height); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform2f(u.r, cv.width, cv.height); gl.uniform1f(u.t, cur.t); gl.uniform1f(u.v, cur.v); gl.uniform1f(u.w, cur.w); gl.uniform1f(u.s, cur.s); gl.uniform3fv(u.a, cur.a); gl.uniform3fv(u.b, cur.b);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
  requestAnimationFrame(frame);
})();

// --- голос агента: фразы встык; «тише» — убавить, «замолчи» — выбросить всё ---
let out = null, gain, meter, playing = [], tail = 0;
const buf = new Float32Array(512);
function audioOut() {
  if (out) return out;
  out = new AudioContext(); gain = out.createGain(); meter = out.createAnalyser(); meter.fftSize = 512;
  gain.connect(meter); meter.connect(out.destination);
  return out;
}
function voiceLevel() { if (!meter || !playing.length) return 0; meter.getFloatTimeDomainData(buf); return Math.sqrt(buf.reduce((n, x) => n + x * x, 0) / buf.length) * 5; }
function play({ id, samples, rate, more }) {        // more — у этой фразы будет ещё кусок (облачный голос идёт потоком)
  if (!samples.length) { const n = playing[playing.length - 1], go = () => send({ op: 'played', id }); if (n) { const was = n.onended; n.onended = () => { was(); go(); }; } else go(); return; }
  const c = audioOut(), b = c.createBuffer(1, samples.length, rate), n = c.createBufferSource();
  b.copyToChannel(samples instanceof Float32Array ? samples : Float32Array.from(samples), 0);
  n.buffer = b; n.connect(gain);
  tail = Math.max(tail, c.currentTime + .03);
  n.start(tail); tail += b.duration;
  playing.push(n);
  n.onended = () => { const i = playing.indexOf(n); if (i >= 0) { playing.splice(i, 1); if (!more) send({ op: 'played', id }); } };
}
function shut() { hold(false); const p = playing; playing = []; tail = 0; p.forEach(n => { try { n.stop(); } catch (e) { /* уже */ } }); volume(1); }
function hold(on) { if (out && (out.state === 'suspended') !== on) (on ? out.suspend() : out.resume()).catch(() => {}); }        // замолчать, не теряя места: часы звука тоже стоят
function volume(v) { if (out) gain.gain.setTargetAtTime(v, out.currentTime, .05); }

// --- микрофон: 16 кГц кусочками по 64 мс; эхо собственного голоса убирает сам Chromium. Автоусиление выключено (26.12): в паузах оно
// поднимало тихий фон до громкости хозяина, и Live слышал чужой эфир. Тихий микрофон усиливает hear.js ---
const WORKLET = `registerProcessor('mic',class extends AudioWorkletProcessor{constructor(){super();this.b=new Float32Array(1024);this.n=0}process(i){const x=i[0][0];if(x)for(let k=0;k<x.length;k++){this.b[this.n++]=x[k];if(this.n===1024){this.port.postMessage(this.b.slice());this.n=0}}return true}})`;
let mic = null;
async function startMic() {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: false, channelCount: 1 } });
    const c = new AudioContext({ sampleRate: 16000 });
    await c.audioWorklet.addModule(URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' })));
    const node = new AudioWorkletNode(c, 'mic');
    c.createMediaStreamSource(stream).connect(node);
    node.port.onmessage = ({ data }) => {
      let e = 0; for (const x of data) e += x * x;
      micLevel = micLevel * .6 + Math.min(1, Math.sqrt(e / data.length) * 14) * .4;
      if (!muted) send({ op: 'audio', at: Date.now() - 64, samples: data });
    };
    stream.getTracks()[0].onended = () => { mic = null; caption('Микрофон отключился. Подключите его — продолжим', 'err'); setTimeout(startMic, 3000); };
    mic = { stream, c };
  } catch (e) {
    const no = e.name === 'NotFoundError';
    caption(no ? 'Микрофон не найден. Подключите его — я подожду' : 'Нет доступа к микрофону. Разрешите его для приложений в настройках системы', 'err');
    send({ op: 'problem', text: 'Микрофон: ' + e.name });
    setTimeout(startMic, 5000);
  }
}

// --- экран: десять раз в секунду смотрим уменьшенную копию, снимок делаем, только если что-то поменялось. Всё — в памяти приложения.
// Меняется без остановки (видео, прокрутка) — четыре снимка в секунду: иначе за полминуты набегут сотни мегабайт ---
let shot = null, game = null, slow = false;           // slow — агент работает в своём окне и смотрит на него, а не на экран: экран человека снимаем реже
async function record(stream, op, ended) {
  const v = document.createElement('video'); v.srcObject = stream; v.muted = true; await v.play();
  const cv = document.createElement('canvas'), x = cv.getContext('2d', { alpha: false });
  const sm = document.createElement('canvas'), y = sm.getContext('2d', { alpha: false, willReadFrequently: true }); sm.width = 480; sm.height = 270;
  let busy = false, was = null, runs = 0, at = 0;
  const me = { stream, stop: () => { clearInterval(me.timer); me.off = true; stream.getTracks().forEach(t => t.stop()); } };
  const changed = () => {
    y.drawImage(v, 0, 0, 480, 270);
    const d = y.getImageData(0, 0, 480, 270).data, old = was;
    if (old) { let i = 0; while (i < d.length && Math.abs(d[i] - old[i]) + Math.abs(d[i + 1] - old[i + 1]) + Math.abs(d[i + 2] - old[i + 2]) < 24) i += 4; if (i >= d.length) return false; }
    was = d;
    return true;
  };
  me.timer = setInterval(() => {
    const gap = performance.now() - at;
    if (busy || !v.videoWidth || (runs > 10 && gap < 240) || (slow && op === 'frame' && state !== 'hearing' && gap < 900)) return;
    if (!changed()) { runs = 0; return; }
    busy = true; runs++; at = performance.now();
    if (cv.width !== v.videoWidth) { cv.width = v.videoWidth; cv.height = v.videoHeight; } else if (cv.height !== v.videoHeight) cv.height = v.videoHeight;
    x.drawImage(v, 0, 0);
    cv.toBlob(async (b) => { if (b && !me.off) send({ op, jpeg: await b.arrayBuffer() }); busy = false; }, 'image/jpeg', .82);
  }, 100);
  stream.getTracks()[0].onended = ended;
  return me;
}
async function screenOn(on) {
  if (!on) { if (shot) { shot.stop(); shot = null; } return; }
  if (shot) return;
  try {
    shot = await record(await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 10 }, audio: false }), 'frame', () => { screenOn(false); });
  } catch (e) { caption('Экран не показывается: разрешите запись экрана в настройках системы', 'err'); send({ op: 'problem', text: 'Экран: ' + e.name }); }
}
// Окно игры — отдельно: его видно, даже когда оно закрыто другими окнами
async function gameOn(id) {
  if (game) { game.stop(); game = null; }
  if (!id) return;
  try { game = await record(await navigator.mediaDevices.getUserMedia({ audio: false, video: { mandatory: { chromeMediaSource: 'desktop', chromeMediaSourceId: id, maxFrameRate: 10, maxWidth: 2560, maxHeight: 1600 } } }), 'game-frame', () => {}); }
  catch (e) { send({ op: 'problem', text: 'Окно игры: ' + e.name }); }
}

// --- тексты ---
// Служебные отметки для модели (номер реплики, кадры, «договорил», кто говорит) человеку не показываем
const plain = (s) => s.replace(/^\(второй агент работает[^\n]*\n/gm, '').replace(/\[#\d+(?:, дальше)?\] ?/g, '').replace(/ ?\[(?:\d+(?:-\d+)?|договорил|ещё говорит)\]/g, '');
const esc = (s) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const inline = (s) => esc(s).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/\[([^\]]+)\]\((https:\/\/[^\s)]+)\)/g, '<a data-u="$2">$1</a>').replace(/(^|\s)(https:\/\/[^\s<]+)/g, '$1<a data-u="$2">$2</a>');
function md(s) {
  return s.split(/(```[\s\S]*?(?:```|$))/).map(p => {
    if (p.startsWith('```')) return `<pre><button data-copy>Копировать</button><code>${esc(p.replace(/^```[^\n]*\n?/, '').replace(/```$/, '').trimEnd())}</code></pre>`;
    return p.trim().split(/\n{2,}/).filter(Boolean).map(b => {
      const l = b.split('\n');
      if (l.every(x => /^\s*[-*•] /.test(x))) return `<ul>${l.map(x => `<li>${inline(x.replace(/^\s*[-*•] /, ''))}</li>`).join('')}</ul>`;
      if (l.every(x => /^\s*\d+[.)] /.test(x))) return `<ol>${l.map(x => `<li>${inline(x.replace(/^\s*\d+[.)] /, ''))}</li>`).join('')}</ol>`;
      return `<p>${l.map(x => inline(x.replace(/^#+ /, ''))).join('<br>')}</p>`;
    }).join('');
  }).join('');
}
let ans = null, capTimer = 0;
// Вся работа на компьютере — одна строка, которая обновляется, а не строка на каждый шаг (27.12)
let act = null;
const doing = () => act || (act = { el: row('note', ''), n: 0, text: '' });
const steps = (n) => `${n} ${n % 10 === 1 && n % 100 !== 11 ? 'действие' : n % 10 > 1 && n % 10 < 5 && (n % 100 < 12 || n % 100 > 14) ? 'действия' : 'действий'}`;
function drawDoing() { act.el.textContent = act.over ? `Поработал на компьютере: ${steps(act.n)}` : `Работаю на компьютере${act.n ? `: ${steps(act.n)}` : ''}${act.text ? ` · ${act.text.slice(0, 160)}` : ''}`; down(); }
// Решил, что говорили не с ним, и промолчал: видно, что услышал, и можно ответить одним нажатием
function missed() { const c = $('cap'); clearTimeout(capTimer); c.className = 'card'; c.innerHTML = 'Подумал, что это не мне. <button class="act" id="force">Ответить</button>'; c.hidden = false; c.dataset.hit = ''; $('force').onclick = () => { c.hidden = true; delete c.dataset.hit; send({ op: 'force' }); hit(); }; capTimer = setTimeout(() => { c.hidden = true; delete c.dataset.hit; hit(); }, 9000); }
function caption(text, kind = '') {
  const c = $('cap'); clearTimeout(capTimer); delete c.dataset.hit;
  c.className = `card ${kind}`; c.textContent = text; c.hidden = !text || (open && kind !== 'err');
  if (text && kind !== 'me') capTimer = setTimeout(() => { c.hidden = true; }, 4000 + text.length * 55);
}
function row(cls, html) { const d = document.createElement('div'); d.className = cls; d.innerHTML = html; $('log').append(d); while ($('log').children.length > 120) $('log').firstChild.remove(); down(); return d; }
function down() { const l = $('log'); l.scrollTop = l.scrollHeight; }
function drawAnswer() {
  if (!ans.el) ans.el = row('ai', '');
  ans.el.innerHTML = (ans.voice ? `<p>${inline(ans.voice.replace(/\u0301/g, '').trim())}</p>` : '') + (ans.chat.trim() ? `<div class="chat">${md(ans.chat)}</div>` : '');
  down();
}
function panel(on) { open = on; $('panel').hidden = !on; if (on) { $('cap').hidden = true; down(); $('text').focus(); } hit(); }
let toastTimer = 0;
function toast(text, html = '') { const e = $('toast'); e.innerHTML = esc(text) + html; e.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { e.hidden = true; }, html ? 30000 : 9000); }
function askCard(title, text, ask, buttons) {
  const a = $('ask');
  a.innerHTML = `<b>${esc(title)}</b>${esc(text)}<div></div>`;
  buttons.forEach(([label, value], i) => { const x = document.createElement('button'); x.textContent = label; if (!i) x.className = 'y'; x.onclick = () => { send({ op: 'reply', ask, value }); a.hidden = true; hit(); }; a.lastChild.append(x); });
  a.hidden = false;
}
const ACTIONS = { plan: ['Пополнить', '/ide'], local: ['Открыть «Мой компьютер»', '/ide'], 'live-consent': ['Открыть IDE', '/ide'], login: ['Войти', '/profile'] };

window.live.on((m) => {
  if (m.t === 'audio') play(m);
  else if (m.t === 'hush') { if (!m.on) hold(false); volume(m.on ? .18 : 1); }
  else if (m.t === 'hold') hold(true);
  else if (m.t === 'shut') { shut(); ans = null; }
  else if (m.t === 'state') { state = m.s; if (m.s === 'thinking') ans = { voice: '', chat: '', el: null }; }
  else if (m.t === 'on') { state = 'listening'; caption('Я здесь. Просто говорите'); startMic(); screenOn(opts.screen); }
  else if (m.t === 'opts') {
    const was = opts; opts = m.opts;
    (m.history || []).forEach(h => {
      if (h.role === 'user') { const i = h.content.search(/(^|\n)\[#\d/); if (i >= 0) row('me', esc(plain(h.content.slice(i).trim()))); return; }
      const pick = (t) => (h.content.match(new RegExp(`<${t}>([\\s\\S]*?)</${t}>`)) || [])[1] || '';
      ans = { voice: pick('voice'), chat: pick('chat'), el: null }; if (ans.voice || ans.chat) drawAnswer(); ans = null;
    });
    $('b-screen').className = opts.screen ? '' : 'off'; $('b-screen').dataset.tip = opts.screen ? 'Экран: видит. Нажмите — не смотреть' : 'Экран: не видит. Нажмите — показать';
    if (mic && (was.screen !== opts.screen || was.display !== opts.display)) { screenOn(false); screenOn(opts.screen); }
  } else if (m.t === 'learned') toast('Запомнил ваш голос. Чужую речь рядом буду пропускать.');
  else if (m.t === 'learn') toast('Скажите несколько фраз — запомню ваш голос.');
  else if (m.t === 'heard') caption(m.text, 'me');
  else if (m.t === 'said') { row('me', esc(m.text)); $('cap').hidden = true; }
  else if (m.t === 'd') { if (!ans) ans = { voice: '', chat: '', el: null }; ans[m.ch] += m.x; drawAnswer(); if (m.ch === 'voice') caption(ans.voice.replace(/\u0301/g, '').trim()); else if (!open && ans.chat.trim().length > 3) panel(true); }
  else if (m.t === 'answered') { if (ans && ans.el) ans = { voice: '', chat: '', el: null }; }
  else if (m.t === 'model') $('info').textContent = m.name;
  else if (m.t === 'looked') row('note', m.n ? (m.n > 1 ? `Посмотрел на экран, кадров: ${m.n}` : 'Посмотрел на экран') : 'Хотел посмотреть на экран, но запись выключена');
  else if (m.t === 'task') row('note', `Поручил агенту: ${esc(m.title)}`);
  else if (m.t === 'delegated') row('note', `${m.control ? 'Отдал управление второму агенту' : 'Поручил второму агенту'}: ${esc(m.title)}${m.n ? ` · кадров: ${m.n}` : ''}`);
  else if (m.t === 'helper') { if (!open) caption(`${m.title}: ${m.text}`); else row('note', `Второй агент: ${esc(m.text)}`); }
  else if (m.t === 'acted') { doing().n = m.n; drawDoing(); }
  else if (m.t === 'working') { doing().text = m.text; drawDoing(); }
  else if (m.t === 'worked') { if (act) { act.over = true; drawDoing(); act = null; } }
  else if (m.t === 'silent') { if (ans && ans.el) ans.el.remove(); ans = null; missed(); }
  else if (m.t === 'control') { document.body.classList.toggle('control', m.on); }
  else if (m.t === 'slow') slow = m.on;
  else if (m.t === 'mouse') { px = m.x; py = m.y; hit(); }
  else if (m.t === 'game') gameOn(m.id);
  else if (m.t === 'played') row('note', 'Играю');
  else if (m.t === 'ask-game') askCard('Сыграть за вас?', 'Эта игра слушает только настоящие мышь и клавиатуру. Пока я играю, они у меня; двиньте мышь или нажмите любую клавишу — сразу отдам. В сетевых играх проверьте правила: за автоматическую игру могут заблокировать аккаунт.', { game: true }, [['Играть', true], ['Нет', false]]);
  else if (m.t === 'asked') $('ask').hidden = true;
  else if (m.t === 'halt') { $('ask').hidden = true; const s = m.why === 'taken' ? 'Мышь ваша, игру отдал' : 'Остановился'; row('note', m.why === 'taken' ? 'Вы взяли мышь — игра снова ваша' : 'Управление остановлено'); caption(s); }
  else if (m.t === 'compact') { if (m.on) caption('Разговор длинный — записываю главное…'); else if (m.ok) row('note', 'Начало разговора сжато в сводку'); }
  else if (m.t === 'retry') caption(`Нейросеть не ответила, повтор: попытка ${m.n} из ${m.of}`);
  else if (m.t === 'note') {
    if (m.helper) row('note', `${esc(m.helper)} ${m.ok ? 'закончил' : 'не закончил'}: ${esc(m.title)}${m.shots ? ` · снимков: ${m.shots}` : ''}`);
    else if (m.done) { row('note', `Агент закончил: ${esc(m.title)}`); $('ask').hidden = true; }
    if (m.ask) {
      const b = m.ask.question ? m.ask.options.slice(0, 5).map(o => [String(o.label || o), String(o.label || o)]) : [['Разрешить', true], ['Нет', false]];
      askCard(m.title, m.ask.what, m.ask, b);
    }
  } else if (m.t === 'limit') toast('Вы говорите уже давно: через минуту отвечу на то, что услышал.');
  else if (m.t === 'toast') toast(m.text);
  else if (m.t === 'fresh') { $('log').textContent = ''; ans = act = null; }
  else if (m.t === 'error') {
    if (m.fatal) state = 'error';
    const a = ACTIONS[m.code];
    a ? toast(m.text, `<br><button class="act" data-go="${a[1]}">${a[0]}</button>`) : caption(m.text, 'err');
  }
  hit();
});

// --- мышь: окно прозрачное, клики ловят только видимые части ---
// Кнопки открываются с кружка, а дальше держатся, пока курсор где угодно на полоске с ними или только что ушёл с неё (26.12: раньше они
// гасли на полпути от кружка, и нажать их было нельзя)
let over = null, drag = null, px = 0, py = 0, near = false, awayTimer = 0;
function dock(on) {
  if (on) { clearTimeout(awayTimer); awayTimer = 0; near = true; } else if (near && !awayTimer) awayTimer = setTimeout(() => { awayTimer = 0; near = false; hit(); }, 350);
  $('dock').classList.toggle('hover', !drag && near);
}
function hit() { const e = document.elementFromPoint(px, py); let on = !!drag || !!(e && e.closest('[data-hit]')); const onOrb = Math.hypot(px - (innerWidth - 62), py - (innerHeight - 62)) < 46, b = $('bar').getBoundingClientRect();
  const row = near && px > b.left - 8 && px < innerWidth && py > b.top - 14 && py < b.bottom + 14;        // полоска кнопок вместе с дорогой к ней от кружка
  if (on && e && e.closest('#dock')) on = !!drag || onOrb || row; else on = on || row;
  dock(!drag && (onOrb || row));
  if (on !== over) { over = on; send({ op: 'mouse', on }); }
}
addEventListener('mousemove', (e) => { px = e.clientX; py = e.clientY; hit(); });
document.addEventListener('mouseleave', () => { px = py = -1; hit(); });
$('orb').addEventListener('pointerdown', (e) => { if (e.button) return; $('orb').setPointerCapture(e.pointerId); drag = { x: e.screenX, y: e.screenY, moved: false }; send({ op: 'drag', on: true }); });
$('orb').addEventListener('pointermove', (e) => { if (!drag) return; if (Math.hypot(e.screenX - drag.x, e.screenY - drag.y) > 4) drag.moved = true; if (drag.moved) send({ op: 'move' }); });
$('orb').addEventListener('pointerup', () => { if (!drag) return; const m = drag.moved; drag = null; send({ op: 'drag', on: false }); if (!m) panel(!open); });
$('b-panel').onclick = () => panel(!open); $('b-hide').onclick = () => panel(false); $('b-fresh').onclick = () => send({ op: 'fresh' }); $('b-close').onclick = () => send({ op: 'close' });
$('b-send').onclick = () => send({ op: document.body.classList.contains('control') || state === 'speaking' || state === 'thinking' ? 'stop' : 'send' });
$('b-screen').onclick = () => send({ op: 'set', o: { screen: !opts.screen } });
$('b-mic').onclick = () => { muted = !muted; micLevel = 0; $('b-mic').className = muted ? 'off' : ''; $('b-mic').dataset.tip = muted ? 'Микрофон: выключен. Нажмите — слушать' : 'Микрофон: включён. Нажмите — не слушать'; if (muted) send({ op: 'audio', at: Date.now(), samples: new Float32Array(16000) }); };
$('form').onsubmit = (e) => { e.preventDefault(); const t = $('text').value.trim(); if (t) { send({ op: 'type', text: t }); $('text').value = ''; } };
document.addEventListener('click', (e) => {
  const c = e.target.closest('[data-copy]'), a = e.target.closest('[data-u]'), g = e.target.closest('[data-go]');
  if (c) { const r = document.createRange(), s = getSelection(); r.selectNodeContents(c.parentNode.querySelector('code')); s.removeAllRanges(); s.addRange(r); document.execCommand('copy'); s.removeAllRanges(); c.textContent = 'Готово'; setTimeout(() => { c.textContent = 'Копировать'; }, 1200); }
  if (a) send({ op: 'open', url: a.dataset.u });
  if (g) { send({ op: 'app', path: g.dataset.go }); $('toast').hidden = true; }
});
addEventListener('keydown', (e) => { if (e.key === 'Escape') panel(false); });
let tipTimer = 0;
$('dock').addEventListener('mouseover', (e) => { const x = e.target.closest('[data-tip]'); clearTimeout(tipTimer); $('tip').hidden = true; if (x) tipTimer = setTimeout(() => { if (!drag) { $('tip').textContent = x.dataset.tip; $('tip').hidden = false; } }, 450); });
const noTip = () => { clearTimeout(tipTimer); $('tip').hidden = true; };
$('dock').addEventListener('mouseleave', noTip); $('dock').addEventListener('pointerdown', noTip);
send({ op: 'ready' });
