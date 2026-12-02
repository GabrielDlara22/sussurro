// Modulador e demodulador acústico. Puro JavaScript: roda no navegador e no Node (testes).
import { MODES, MAX_PAYLOAD, PREAMBLE_SLOTS, HEADER_SLOTS, freqA, freqB, paritySize, frameSlots } from './protocol.js';
import { rsEncode, rsDecode } from './reedsolomon.js';

// ---------- Transmissor ----------

/** Gera as amostras de áudio de uma mensagem. */
export function modulate(payload, modeId = 'normal', sampleRate = 48000, { volume = 0.8, lead = 0.15, tail = 0.2 } = {}) {
  const mode = MODES[modeId];
  const bytes = payload instanceof Uint8Array ? payload : new TextEncoder().encode(String(payload));
  if (!bytes.length) throw new Error('Mensagem vazia');
  if (bytes.length > MAX_PAYLOAD) throw new Error(`Mensagem longa demais (máx. ${MAX_PAYLOAD} bytes)`);

  const codeword = rsEncode(bytes, paritySize(bytes.length));
  const n = bytes.length;
  // cada slot: lista de frequências
  const slots = [
    [mode.markers[0]], [mode.markers[1]], [mode.markers[0]], [mode.markers[1]],
    ...Array(HEADER_SLOTS).fill(n),
    ...codeword,
  ].map((s) => (Array.isArray(s) ? s : [freqA(mode, s >> 4), freqB(mode, s & 15)]));

  const slotLen = Math.round(mode.slot * sampleRate);
  const toneLen = Math.round(mode.tone * sampleRate);
  const ramp = Math.round(0.006 * sampleRate);
  const leadLen = Math.round(lead * sampleRate);
  const out = new Float32Array(leadLen + slots.length * slotLen + Math.round(tail * sampleRate));

  slots.forEach((freqs, i) => {
    const start = leadLen + i * slotLen;
    const amp = volume / freqs.length;
    for (const f of freqs) {
      const w = (2 * Math.PI * f) / sampleRate;
      const phase = Math.random() * Math.PI * 2;
      for (let k = 0; k < toneLen; k++) {
        // envelope com rampas de cosseno: evita "cliques" e espalhamento de frequência
        const env = k < ramp ? 0.5 - 0.5 * Math.cos((Math.PI * k) / ramp)
          : k > toneLen - ramp ? 0.5 - 0.5 * Math.cos((Math.PI * (toneLen - k)) / ramp) : 1;
        out[start + k] += amp * env * Math.sin(w * k + phase);
      }
    }
  });
  return out;
}

// ---------- Análise espectral ----------

const hannCache = new Map();
function hann(N) {
  if (!hannCache.has(N)) {
    const w = new Float32Array(N);
    for (let i = 0; i < N; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1));
    hannCache.set(N, w);
  }
  return hannCache.get(N);
}

/**
 * Fração da energia do trecho que está na frequência f (≈1 para um tom puro, ≈0 para ruído).
 * Algoritmo de Goertzel com janela de Hann, normalizado pelo teorema de Parseval.
 */
export function toneRatio(buf, start, N, f, sampleRate, energy) {
  const w = hann(N);
  const coeff = 2 * Math.cos((2 * Math.PI * f) / sampleRate);
  let s1 = 0, s2 = 0;
  for (let i = 0; i < N; i++) {
    const s0 = buf[start + i] * w[i] + coeff * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  const power = s1 * s1 + s2 * s2 - coeff * s1 * s2;
  return energy > 1e-12 ? (3 * power) / (N * energy) : 0;
}

function windowEnergy(buf, start, N) {
  const w = hann(N);
  let e = 0;
  for (let i = 0; i < N; i++) { const v = buf[start + i] * w[i]; e += v * v; }
  return e;
}

/** Decide os 4 bits de um grupo: a frequência mais forte entre as 16. */
function bestNibble(buf, start, N, mode, group, sampleRate, energy) {
  let best = 0, bestR = -1, second = 0;
  for (let k = 0; k < 16; k++) {
    const f = group === 'A' ? freqA(mode, k) : freqB(mode, k);
    const r = toneRatio(buf, start, N, f, sampleRate, energy);
    if (r > bestR) { second = bestR; bestR = r; best = k; } else if (r > second) second = r;
  }
  return { nibble: best, strength: bestR, margin: bestR - Math.max(0, second) };
}

// ---------- Receptor ----------

/**
 * Recebe amostras de áudio (de qualquer taxa) aos pedaços e emite eventos:
 *   onDetect({ mode })                       preâmbulo encontrado
 *   onProgress({ mode, received, total })    bytes chegando
 *   onMessage({ text, bytes, corrected, mode, quality })
 *   onError({ mode, reason })
 */
export class Receiver {
  constructor(sampleRate, { modes = Object.keys(MODES), threshold = 0.3, minTone = 0.2, onDetect, onProgress, onMessage, onError } = {}) {
    this.sr = sampleRate;
    this.modes = modes
      .map((id) => MODES[id])
      .filter((m) => Math.max(...m.markers, m.groupB.base + 16 * m.groupB.step) < sampleRate / 2 - 500);
    this.threshold = threshold;
    this.minTone = minTone;
    this.cb = { onDetect, onProgress, onMessage, onError };
    this.hop = Math.max(1, Math.round(0.005 * sampleRate));

    this.buf = new Float32Array(sampleRate * 4);
    this.len = 0; // amostras válidas em buf
    this.base = 0; // índice absoluto de buf[0]
    this.searchPos = 0; // próximo índice absoluto (início de janela) a avaliar
    this.scores = new Map(this.modes.map((m) => [m.id, []])); // [{pos, r1, r2}]
    this.frame = null;
  }

  push(samples) {
    if (this.len + samples.length > this.buf.length) {
      const next = new Float32Array(Math.max(this.buf.length * 2, this.len + samples.length));
      next.set(this.buf.subarray(0, this.len));
      this.buf = next;
    }
    this.buf.set(samples, this.len);
    this.len += samples.length;
    this.process();
  }

  get end() { return this.base + this.len; }

  /** Índice local no buffer a partir do absoluto. */
  at(abs) { return abs - this.base; }

  trim(keepFrom) {
    const drop = Math.min(this.len, Math.max(0, keepFrom - this.base));
    if (drop < this.sr) return; // só compacta de vez em quando
    this.buf.copyWithin(0, drop, this.len);
    this.len -= drop;
    this.base += drop;
  }

  process() {
    if (this.frame) { this.readFrame(); return; }
    this.search();
  }

  search() {
    for (const mode of this.modes) {
      const N = Math.round(mode.window * this.sr);
      const S = Math.round((mode.slot * this.sr) / this.hop); // slots em hops
      const list = this.scores.get(mode.id);
      let pos = list.length ? list[list.length - 1].pos + this.hop : this.searchPos;
      while (pos + N <= this.end) {
        const i = this.at(pos);
        const e = windowEnergy(this.buf, i, N);
        list.push({
          pos,
          r1: toneRatio(this.buf, i, N, mode.markers[0], this.sr, e),
          r2: toneRatio(this.buf, i, N, mode.markers[1], this.sr, e),
          e,
        });
        pos += this.hop;
      }

      // Pontuação do preâmbulo M1 M2 M1 M2 começando em cada posição
      const span = 3 * S;
      const plateau = Math.ceil(S / 2);
      for (let k = 0; k + span + plateau < list.length; k++) {
        // Cada uma das 4 notas precisa estar presente (evita casar só "metade" do preâmbulo)
        const score = (j) => {
          const hits = [list[j].r1, list[j + S].r2, list[j + 2 * S].r1, list[j + 3 * S].r2];
          if (Math.min(...hits) < this.minTone) return 0;
          const miss = list[j].r2 + list[j + S].r1 + list[j + 2 * S].r2 + list[j + 3 * S].r1;
          return (hits[0] + hits[1] + hits[2] + hits[3] - miss) / 4;
        };
        const sc = score(k);
        if (sc < this.threshold) continue;
        // Encontra o centro do "platô" de máxima correlação
        let best = sc, bestK = k;
        for (let j = k + 1; j <= k + plateau; j++) { const v = score(j); if (v > best) { best = v; bestK = j; } }
        let lo = bestK, hi = bestK;
        while (lo > 0 && score(lo - 1) >= best * 0.92) lo--;
        while (hi + 1 + span < list.length && score(hi + 1) >= best * 0.92) hi++;
        const center = list[Math.round((lo + hi) / 2)].pos;
        const toneLen = mode.tone * this.sr;
        const slotStart = Math.round(center + N / 2 - toneLen / 2);
        this.startFrame(mode, slotStart, best);
        return;
      }

      // Descarta pontuações antigas que já não podem iniciar um preâmbulo
      if (list.length > span + plateau + 4) list.splice(0, list.length - span - plateau - 4);
    }
    const oldest = Math.min(...this.modes.map((m) => this.scores.get(m.id)[0]?.pos ?? this.end));
    this.trim(oldest - this.sr * 0.2);
  }

  startFrame(mode, slotStart, score) {
    this.frame = { mode, slotStart, score, n: null, bytes: [], strengths: [] };
    for (const l of this.scores.values()) l.length = 0;
    this.cb.onDetect?.({ mode: mode.id, score });
    this.readFrame();
  }

  readSlot(index) {
    const { mode, slotStart } = this.frame;
    const N = Math.round(mode.window * this.sr);
    const offset = Math.round(((mode.tone - mode.window) / 2) * this.sr);
    const start = slotStart + Math.round(index * mode.slot * this.sr) + offset;
    if (start + N > this.end) return null;
    const i = this.at(start);
    if (i < 0) return { byte: 0, strength: 0 };
    const e = windowEnergy(this.buf, i, N);
    const a = bestNibble(this.buf, i, N, mode, 'A', this.sr, e);
    const b = bestNibble(this.buf, i, N, mode, 'B', this.sr, e);
    return { byte: (a.nibble << 4) | b.nibble, strength: Math.min(a.strength, b.strength) };
  }

  readFrame() {
    const f = this.frame;
    if (f.n === null) {
      const h = [];
      for (let k = 0; k < HEADER_SLOTS; k++) {
        const s = this.readSlot(PREAMBLE_SLOTS + k);
        if (!s) return;
        h.push(s.byte);
      }
      // Votação por maioria, bit a bit
      let n = 0;
      for (let bit = 0; bit < 8; bit++) {
        const ones = h.filter((v) => (v >> bit) & 1).length;
        if (ones >= 2) n |= 1 << bit;
      }
      if (n < 1 || n > MAX_PAYLOAD) return this.abort('cabeçalho inválido (provável alarme falso)', true);
      f.n = n;
      f.total = n + paritySize(n);
    }

    while (f.bytes.length < f.total) {
      const s = this.readSlot(PREAMBLE_SLOTS + HEADER_SLOTS + f.bytes.length);
      if (!s) return;
      f.bytes.push(s.byte);
      f.strengths.push(s.strength);
      this.cb.onProgress?.({ mode: f.mode.id, received: f.bytes.length, total: f.total, n: f.n });
    }
    this.finishFrame();
  }

  finishFrame() {
    const f = this.frame;
    const nsym = paritySize(f.n);
    try {
      const { data, corrected } = rsDecode(Uint8Array.from(f.bytes), nsym);
      const text = new TextDecoder('utf-8', { fatal: false }).decode(data);
      const quality = f.strengths.reduce((a, b) => a + b, 0) / f.strengths.length;
      this.cb.onMessage?.({ text, bytes: data, corrected, capacity: nsym / 2, mode: f.mode.id, quality });
    } catch (err) {
      this.cb.onError?.({ mode: f.mode.id, reason: err.message });
    }
    this.endFrame(frameSlots(f.n));
  }

  abort(reason, silent) {
    if (!silent) this.cb.onError?.({ mode: this.frame.mode.id, reason });
    this.endFrame(PREAMBLE_SLOTS);
  }

  endFrame(slots) {
    const f = this.frame;
    this.searchPos = f.slotStart + Math.round(slots * f.mode.slot * this.sr);
    this.frame = null;
    this.trim(this.searchPos - this.sr * 0.2);
    this.search();
  }
}

/** Atalho para testes: demodula um áudio inteiro de uma vez. */
export function demodulate(samples, sampleRate, options = {}) {
  const messages = [], errors = [];
  const rx = new Receiver(sampleRate, { ...options, onMessage: (m) => messages.push(m), onError: (e) => errors.push(e) });
  const chunk = 2048;
  for (let i = 0; i < samples.length; i += chunk) rx.push(samples.subarray(i, i + chunk));
  return { messages, errors };
}
