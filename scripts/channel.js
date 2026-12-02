// Simulador de canal acústico: o que acontece com o som entre o alto-falante e o microfone.
export function gaussian(rand = Math.random) {
  let u = 0, v = 0;
  while (u === 0) u = rand();
  while (v === 0) v = rand();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/** Reamostra (simula aparelhos com taxas diferentes, ex.: 48 kHz -> 44,1 kHz). */
export function resample(x, from, to) {
  const ratio = from / to;
  const out = new Float32Array(Math.floor(x.length / ratio));
  for (let i = 0; i < out.length; i++) {
    const p = i * ratio, k = Math.floor(p), t = p - k;
    out[i] = (x[k] ?? 0) * (1 - t) + (x[k + 1] ?? 0) * t;
  }
  return out;
}

/**
 * Aplica ganho, ecos (sala), ruído branco com SNR dado, um zumbido e silêncio antes/depois.
 */
export function channel(x, sr, { snrDb = 15, gain = 0.3, echoes = [[0.035, 0.35], [0.08, 0.2]], hum = 0.02, delay = 0.37, seed = 1 } = {}) {
  let s = seed;
  const rand = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const pad = Math.round(delay * sr);
  const y = new Float32Array(x.length + pad + Math.round(0.3 * sr));
  for (let i = 0; i < x.length; i++) y[i + pad] += gain * x[i];
  for (const [d, a] of echoes) {
    const off = Math.round(d * sr);
    for (let i = 0; i < x.length; i++) y[i + pad + off] += gain * a * x[i];
  }
  let p = 0, cnt = 0;
  for (let i = pad; i < pad + x.length; i++) { p += y[i] * y[i]; cnt++; }
  const sigma = Math.sqrt(p / cnt / 10 ** (snrDb / 10));
  for (let i = 0; i < y.length; i++) y[i] += sigma * gaussian(rand) + hum * Math.sin((2 * Math.PI * 60 * i) / sr);
  return y;
}
