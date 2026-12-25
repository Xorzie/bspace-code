// Live-агент: слух и голос. Отдельный процесс (utilityProcess), чтобы окна не подвисали. Всё — на компьютере человека, без сети.
// Рабочая папка — папка моделей: пути к ним латиницей и короткие (в имени пользователя или приложения бывает кириллица).
//   → { op: init | audio { at, samples } | say { id, text, lang, sid, speed } | hush }
//   ← { t: ready | speech | quiet | phrase {…} | audio { id, samples, rate } | nothing { id } | error }
'use strict';

const port = process.parentPort;
const RATE = 16000;
let s, vad, rec, tts, who, tagger, heard = false, total = 0, lastAt = 0, sayGen = 0, queue = Promise.resolve();
const voices = [];                        // голоса этого разговора: { v, n }
const send = (m) => port.postMessage(m);

function init({ enginePath, threads, quiet }) {
  s = require(enginePath);
  const provider = 'cpu', debug = 0;
  vad = new s.Vad({ sileroVad: { model: 'vad.onnx', threshold: 0.5, minSpeechDuration: 0.25, minSilenceDuration: quiet || 0.6, maxSpeechDuration: 20, windowSize: 512 }, sampleRate: RATE, numThreads: 1, provider, debug }, 60);
  rec = new s.OfflineRecognizer({ featConfig: { sampleRate: RATE, featureDim: 64 }, decodingMethod: 'greedy_search', modelConfig: {
    transducer: { encoder: 'asr/encoder.int8.onnx', decoder: 'asr/decoder.onnx', joiner: 'asr/joiner.onnx' }, tokens: 'asr/tokens.txt', modelType: 'nemo_transducer', numThreads: threads, provider, debug } });
  send({ t: 'ready' });                    // слушать уже можно — голос догрузится за время первой фразы
  tts = new s.OfflineTts({ maxNumSentences: 1, model: { numThreads: threads, provider, debug, supertonic: {
    durationPredictor: 'tts/duration_predictor.int8.onnx', textEncoder: 'tts/text_encoder.int8.onnx', vectorEstimator: 'tts/vector_estimator.int8.onnx',
    vocoder: 'tts/vocoder.int8.onnx', ttsJson: 'tts/tts.json', unicodeIndexer: 'tts/unicode_indexer.bin', voiceStyle: 'tts/voice.bin' } } });
  try {                                   // кто говорит и что за звук — полезно, но без них разговор тоже работает
    who = new s.SpeakerEmbeddingExtractor({ model: 'speaker.onnx', numThreads: 1, provider, debug });
    tagger = new s.AudioTagging({ model: { ced: 'tag/model.int8.onnx', numThreads: 1, provider, debug }, labels: 'tag/labels.csv', topK: 3 });
  } catch (e) { send({ t: 'note', text: String(e.message || e) }); }
}

function speaker(samples) {
  if (!who || samples.length < RATE) return voices.length === 1 ? 1 : 0;      // короткое «да» по голосу не узнать
  const st = who.createStream();
  st.acceptWaveform({ samples, sampleRate: RATE });
  st.inputFinished();
  if (!who.isReady(st)) return 0;
  const v = who.compute(st, false), len = Math.hypot(...v);
  let best = 0, score = 0.45;
  voices.forEach((x, i) => { const c = x.v.reduce((n, a, k) => n + a * v[k], 0) / (len * Math.hypot(...x.v)); if (c > score) { score = c; best = i + 1; } });
  if (!best) { if (voices.length >= 6) return 0; voices.push({ v: Array.from(v), n: 1 }); return voices.length; }
  const x = voices[best - 1];
  if (x.n < 50) { x.v = x.v.map((a, k) => (a * x.n + v[k]) / (x.n + 1)); x.n++; }
  return best;
}

const SOUNDS = [[/music|singing|song/i, 'Музыка'], [/television|radio/i, 'Видео'], [/noise|engine|typing|knock|tap|vehicle/i, 'Шум']];
function sound(samples) {
  if (!tagger) return '';
  const st = tagger.createStream();
  st.acceptWaveform({ samples, sampleRate: RATE });
  const top = tagger.compute(st), speech = top.find(x => /speech|speaking|conversation|narration/i.test(x.name));
  if (speech && speech.prob > 0.4) return '';
  const hit = top.find(x => x.prob > 0.4 && SOUNDS.some(([r]) => r.test(x.name)));
  return hit ? SOUNDS.find(([r]) => r.test(hit.name))[1] : '';
}

function audio({ at, samples }) {
  total += samples.length;
  lastAt = at + samples.length / RATE * 1000;
  vad.acceptWaveform(samples);
  const now = vad.isDetected();
  if (now && !heard) { heard = true; send({ t: 'speech' }); }
  while (!vad.isEmpty()) {
    const seg = vad.front(false);
    vad.pop();
    const st = rec.createStream();
    st.acceptWaveform({ samples: seg.samples, sampleRate: RATE });
    rec.decode(st);
    const r = rec.getResult(st), said = !!(r.text || '').trim();
    send({ t: 'phrase', at: lastAt - (total - seg.start) / RATE * 1000, tokens: said ? r.tokens : [], times: said ? r.timestamps : [],
      who: said ? speaker(seg.samples) : 0, sound: said ? sound(seg.samples) : '' });
  }
  if (!now && heard) { heard = false; send({ t: 'quiet' }); }
}

// Пауза после фразы — по знаку в её конце (25.12, Илья: «паузы после знаков»). Тишину по краям, которую добавил синтез, убираем: своя ровнее
const PAUSE = [[/…\W*$/, 0.55], [/\?\W*$/, 0.45], [/!\W*$/, 0.4], [/\.\W*$/, 0.36], [/[:;—–]\W*$/, 0.26], [/,\W*$/, 0.18]];
function pace(x, rate, text) {
  let i = 0, j = x.length - 1;
  while (i < j && Math.abs(x[i]) < 0.008) i++;
  while (j > i && Math.abs(x[j]) < 0.008) j--;
  const body = x.subarray(Math.max(0, i - rate * 0.02 | 0), Math.min(x.length, j + rate * 0.04 | 0)), out = new Float32Array(body.length + rate * (PAUSE.find(([r]) => r.test(text)) || [0, 0.12])[1] | 0);
  out.set(body);
  return out;
}

let waiting = 0;                          // сколько фраз в очереди: первая — быстро (её ждут), остальные готовятся, пока она звучит, — качественнее
function say({ id, text, lang, sid, speed, first }) {
  const gen = sayGen;
  waiting++;
  queue = queue.then(async () => {
    waiting--;
    if (gen !== sayGen) return;
    try {
      const a = await tts.generateAsync({ text, enableExternalBuffer: false, onProgress: () => (gen === sayGen ? 1 : 0),
        generationConfig: new s.GenerationConfig({ sid: sid || 0, speed: speed || 1.05, numSteps: first ? 5 : waiting > 1 ? 7 : 10, silenceScale: 0.2, extra: { lang } }) });
      if (gen === sayGen) send({ t: 'audio', id, samples: pace(a.samples, a.sampleRate, text), rate: a.sampleRate });
    } catch (e) { send({ t: 'nothing', id }); }
  });
}

port.on('message', ({ data }) => {
  try {
    if (data.op === 'init') init(data);
    else if (data.op === 'audio') audio(data);
    else if (data.op === 'say') say(data);
    else if (data.op === 'hush') sayGen++;
  } catch (e) { send({ t: 'error', text: String(e.message || e), fatal: data.op === 'init' }); }
});
