import { modulate, Receiver } from './modem.js';
import { MODES, MAX_PAYLOAD, transmissionTime, fitText } from './protocol.js';

const $ = (s) => document.querySelector(s);
let ctx = null;
let analyser = null;

function audio() {
  if (!ctx) {
    ctx = new (window.AudioContext || window.webkitAudioContext)();
    analyser = ctx.createAnalyser();
    analyser.fftSize = 8192;
    analyser.smoothingTimeConstant = 0;
    startSpectrogram();
  }
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}

// ---------- Abas (celular) ----------
document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => {
  document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('active', x === t));
  document.querySelectorAll('[data-panel]').forEach((p) => p.classList.toggle('hidden-mobile', p.dataset.panel !== t.dataset.tab));
}));
document.querySelector('[data-panel="listen"]').classList.add('hidden-mobile');

// ---------- Enviar ----------
const textarea = $('#message');
let modeId = 'normal';

function renderModes() {
  $('#modes').innerHTML = '';
  for (const m of Object.values(MODES)) {
    const b = document.createElement('button');
    b.className = `mode${m.id === modeId ? ' active' : ''}`;
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', m.id === modeId);
    b.innerHTML = `<strong>${m.emoji} ${m.label}</strong><small>${m.description}</small>`;
    b.addEventListener('click', () => { modeId = m.id; renderModes(); updateCounter(); });
    $('#modes').append(b);
  }
}

function updateCounter() {
  const bytes = new TextEncoder().encode(textarea.value).length;
  const c = $('#counter');
  c.textContent = `${bytes}/${MAX_PAYLOAD} bytes`;
  c.classList.toggle('over', bytes > MAX_PAYLOAD);
  const n = Math.min(Math.max(bytes, 1), MAX_PAYLOAD);
  $('#eta').textContent = `≈ ${transmissionTime(n, MODES[modeId]).toFixed(1)} s no modo ${MODES[modeId].label.toLowerCase()}`;
}

textarea.addEventListener('input', updateCounter);
document.querySelectorAll('#quick button').forEach((b) => b.addEventListener('click', () => {
  textarea.value = b.dataset.text;
  updateCounter();
}));

let playing = null;

$('#send').addEventListener('click', async () => {
  const ac = audio();
  if (playing) { playing.stop(); return; }
  const { text, bytes } = fitText(textarea.value.trim());
  if (!bytes.length) { toast('Escreva alguma coisa primeiro ✍️'); return; }
  if (text !== textarea.value.trim()) toast(`Mensagem cortada para ${MAX_PAYLOAD} bytes`);

  const samples = modulate(bytes, modeId, ac.sampleRate);
  const buffer = ac.createBuffer(1, samples.length, ac.sampleRate);
  buffer.copyToChannel(samples, 0);
  const src = ac.createBufferSource();
  src.buffer = buffer;
  src.connect(ac.destination);
  src.connect(analyser);

  const btn = $('#send');
  const label = btn.querySelector('.btn-label');
  const bar = $('#send-progress');
  btn.classList.add('playing');
  label.textContent = '■ Parar';
  const start = ac.currentTime;
  const dur = buffer.duration;
  playing = src;
  const tick = () => {
    if (playing !== src) return;
    bar.style.width = `${Math.min(100, ((ac.currentTime - start) / dur) * 100)}%`;
    requestAnimationFrame(tick);
  };
  tick();
  src.onended = () => {
    playing = null;
    btn.classList.remove('playing');
    label.textContent = '🔊 Sussurrar';
    bar.style.width = '0';
    try { src.disconnect(); } catch { /* já desconectado */ }
  };
  src.start();
  if (!listening) toast('🔊 Transmitindo… deixe o outro aparelho ouvindo');
});

// ---------- Ouvir ----------
let listening = false;
let micStream = null;
let micNodes = [];
let receiver = null;
const inbox = $('#inbox');

function setStatus(text, cls = '') {
  $('#status-text').textContent = text;
  $('#status').className = `status ${cls}`;
}

async function startListening() {
  const ac = audio();
  try {
    micStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
    });
  } catch (err) {
    setStatus(err.name === 'NotAllowedError'
      ? 'Permissão do microfone negada. Libere nas configurações do navegador.'
      : `Não foi possível acessar o microfone: ${err.message}`);
    return;
  }

  receiver = new Receiver(ac.sampleRate, {
    onDetect: ({ mode }) => {
      setStatus(`📡 Sinal detectado (${MODES[mode].label}) — recebendo…`, 'rx');
      $('#rx-progress').hidden = false;
    },
    onProgress: ({ received, total }) => {
      $('#rx-progress i').style.width = `${(received / total) * 100}%`;
    },
    onMessage: (m) => { addMessage(m); idle(); },
    onError: (e) => { addFailure(e); idle(); },
  });

  const src = ac.createMediaStreamSource(micStream);
  src.connect(analyser);
  const mute = ac.createGain();
  mute.gain.value = 0;
  mute.connect(ac.destination);

  let tap;
  if (ac.audioWorklet) {
    await ac.audioWorklet.addModule(new URL('./worklet.js', import.meta.url));
    tap = new AudioWorkletNode(ac, 'sussurro-tap');
    tap.port.onmessage = (e) => receiver?.push(e.data);
  } else {
    // Navegadores antigos
    tap = ac.createScriptProcessor(2048, 1, 1);
    tap.onaudioprocess = (e) => receiver?.push(new Float32Array(e.inputBuffer.getChannelData(0)));
  }
  src.connect(tap);
  tap.connect(mute);
  micNodes = [src, tap, mute];

  listening = true;
  $('#scope-overlay').classList.add('off');
  idle();
  updateListenButton();
}

function stopListening() {
  micNodes.forEach((n) => { try { n.disconnect(); } catch { /* ok */ } });
  micStream?.getTracks().forEach((t) => t.stop());
  micStream = null;
  receiver = null;
  listening = false;
  $('#scope-overlay').classList.remove('off');
  setStatus('Microfone desligado');
  $('#rx-progress').hidden = true;
  updateListenButton();
}

function idle() {
  setStatus('Escutando… toque "Sussurrar" no outro aparelho', 'on');
  $('#rx-progress').hidden = true;
  $('#rx-progress i').style.width = '0';
}

function updateListenButton() {
  $('#stop-listen').hidden = !listening;
}

$('#listen').addEventListener('click', () => (listening ? stopListening() : startListening()));
$('#stop-listen').addEventListener('click', stopListening);

function linkify(text, el) {
  const re = /(https?:\/\/[^\s<>"']+)/g;
  let last = 0;
  for (const m of text.matchAll(re)) {
    el.append(text.slice(last, m.index));
    const a = document.createElement('a');
    a.href = m[0];
    a.textContent = m[0];
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    el.append(a);
    last = m.index + m[0].length;
  }
  el.append(text.slice(last));
}

function addMessage(m) {
  inbox.querySelector('.empty')?.remove();
  const card = document.createElement('article');
  card.className = 'msg';
  const body = document.createElement('div');
  body.className = 'msg-text';
  linkify(m.text, body);

  const meta = document.createElement('div');
  meta.className = 'msg-meta';
  const time = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const badges = [
    [`🕐 ${time}`],
    [`${MODES[m.mode].emoji} ${MODES[m.mode].label}`],
    [`${m.bytes.length} bytes`],
    m.corrected ? [`🛡️ ${m.corrected} erro${m.corrected > 1 ? 's' : ''} corrigido${m.corrected > 1 ? 's' : ''}`, 'fix'] : ['✓ sem erros', 'fix'],
  ];
  for (const [t, cls] of badges) {
    const s = document.createElement('span');
    s.className = `badge ${cls ?? ''}`;
    s.textContent = t;
    meta.append(s);
  }
  const copy = document.createElement('button');
  copy.className = 'copy';
  copy.textContent = 'Copiar';
  copy.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(m.text); toast('Copiado 📋'); } catch { toast('Não consegui copiar'); }
  });
  meta.append(copy);

  card.append(body, meta);
  inbox.prepend(card);
  if (navigator.vibrate) navigator.vibrate([40, 40, 80]);
  chime();
}

function addFailure(e) {
  inbox.querySelector('.empty')?.remove();
  const card = document.createElement('article');
  card.className = 'msg fail';
  card.innerHTML = '<div class="msg-text">⚠️ Uma mensagem chegou, mas com ruído demais para recuperar.</div><div class="msg-meta"></div>';
  card.querySelector('.msg-meta').textContent = 'Tente aproximar os aparelhos ou aumentar o volume.';
  inbox.prepend(card);
}

function chime() {
  if (playing || !ctx) return; // não atrapalha uma transmissão em andamento
  const t = ctx.currentTime;
  [880, 1320].forEach((f, i) => {
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.frequency.value = f;
    g.gain.setValueAtTime(0, t + i * 0.09);
    g.gain.linearRampToValueAtTime(0.06, t + i * 0.09 + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.09 + 0.25);
    o.connect(g).connect(ctx.destination);
    o.start(t + i * 0.09);
    o.stop(t + i * 0.09 + 0.3);
  });
}

// ---------- Espectrograma ao vivo ----------
const canvas = $('#spectrogram');
const g = canvas.getContext('2d', { alpha: false });
let range = [800, 5400];

function bandRange() {
  return $('#ultra').checked ? [15800, 20400] : [800, 5400];
}

function drawLabels() {
  range = bandRange();
  const labels = $('#scope-labels');
  labels.innerHTML = '';
  const step = 1000;
  for (let f = Math.ceil(range[0] / step) * step; f <= range[1]; f += step) {
    const s = document.createElement('span');
    s.style.top = `${(1 - (f - range[0]) / (range[1] - range[0])) * 100}%`;
    s.textContent = `${f / 1000} kHz`;
    labels.append(s);
  }
}
$('#ultra').addEventListener('change', () => { drawLabels(); clearScope(); });

function resizeCanvas() {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.round(canvas.clientWidth * dpr);
  canvas.height = Math.round(canvas.clientHeight * dpr);
  clearScope();
}
function clearScope() {
  g.fillStyle = '#04030a';
  g.fillRect(0, 0, canvas.width, canvas.height);
}
// Redimensiona quando o canvas muda de tamanho (inclusive ao trocar de aba no celular)
new ResizeObserver(() => {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  if (Math.round(canvas.clientWidth * dpr) !== canvas.width || Math.round(canvas.clientHeight * dpr) !== canvas.height) resizeCanvas();
}).observe(canvas);

// Paleta "magma": escuro -> roxo -> rosa -> laranja -> branco
const PALETTE = (() => {
  const stops = [[0, [4, 3, 10]], [0.25, [40, 12, 90]], [0.5, [139, 40, 180]], [0.7, [236, 72, 153]], [0.88, [251, 170, 90]], [1, [255, 250, 230]]];
  const out = [];
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    let k = 0;
    while (k < stops.length - 2 && t > stops[k + 1][0]) k++;
    const [t0, c0] = stops[k], [t1, c1] = stops[k + 1];
    const u = (t - t0) / (t1 - t0);
    out.push(`rgb(${c0.map((c, j) => Math.round(c + (c1[j] - c) * u)).join(',')})`);
  }
  return out;
})();

function startSpectrogram() {
  const data = new Float32Array(analyser.frequencyBinCount);
  const PX_PER_SEC = 140; // velocidade constante, independente da taxa de quadros
  let last = performance.now(), carry = 0;
  const frame = (now = performance.now()) => {
    carry += ((now - last) / 1000) * PX_PER_SEC * (canvas.width / Math.max(1, canvas.clientWidth));
    last = now;
    const colW = Math.floor(carry);
    if (colW < 1) { requestAnimationFrame(frame); return; }
    carry -= colW;
    analyser.getFloatFrequencyData(data);
    const { width: W, height: H } = canvas;
    g.drawImage(canvas, colW, 0, W - colW, H, 0, 0, W - colW, H);
    const binHz = ctx.sampleRate / analyser.fftSize;
    const [f0, f1] = range;
    for (let y = 0; y < H; y += 2) {
      const f = f1 - ((f1 - f0) * y) / H;
      const db = data[Math.round(f / binHz)] ?? -140;
      const v = Math.max(0, Math.min(255, Math.round(((db + 115) / 80) * 255)));
      g.fillStyle = PALETTE[v];
      g.fillRect(W - colW, y, colW, 2);
    }
    requestAnimationFrame(frame);
  };
  frame();
}

// ---------- Toast ----------
let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
}

// ---------- Início ----------
if (!window.isSecureContext) {
  setStatus('⚠️ O microfone só funciona em https:// ou localhost');
}
renderModes();
updateCounter();
drawLabels();
resizeCanvas();

window.sussurro = { get receiver() { return receiver; }, startListening };
