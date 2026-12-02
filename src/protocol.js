// Protocolo do Sussurro: como bytes viram sons.
//
// Cada "slot" de tempo carrega 1 byte usando DUAS notas tocadas ao mesmo tempo (MFSK duplo):
//   - a nota do grupo A (16 frequências) codifica os 4 bits altos
//   - a nota do grupo B (16 frequências) codifica os 4 bits baixos
//
// Quadro:  [preâmbulo: M1 M2 M1 M2] [tamanho ×3] [dados + paridade Reed–Solomon]

export const MODES = {
  normal: {
    id: 'normal', label: 'Normal', emoji: '🔊', description: 'Mais robusto · 10 bytes/s',
    slot: 0.1, tone: 0.07, window: 0.05,
    markers: [1187.5, 4000],
    groupA: { base: 1500, step: 62.5 },
    groupB: { base: 2750, step: 62.5 },
  },
  rapido: {
    id: 'rapido', label: 'Rápido', emoji: '⚡', description: 'Para ambientes silenciosos · 16 bytes/s',
    slot: 0.0625, tone: 0.045, window: 0.03,
    markers: [1100, 5000],
    groupA: { base: 1500, step: 93.75 },
    groupB: { base: 3200, step: 93.75 },
  },
  silencioso: {
    id: 'silencioso', label: 'Quase inaudível', emoji: '🤫', description: 'Ultrassom 17–19 kHz · experimental',
    slot: 0.12, tone: 0.09, window: 0.07,
    markers: [16600, 19600],
    groupA: { base: 17000, step: 62.5 },
    groupB: { base: 18250, step: 62.5 },
  },
};

export const MAX_PAYLOAD = 200;
export const PREAMBLE_SLOTS = 4;
export const HEADER_SLOTS = 3;

export const freqA = (mode, nibble) => mode.groupA.base + mode.groupA.step * nibble;
export const freqB = (mode, nibble) => mode.groupB.base + mode.groupB.step * nibble;

/** Bytes de paridade para um payload de n bytes (sempre par: corrige metade disso). */
export function paritySize(n) {
  return Math.min(40, Math.max(8, 2 * Math.ceil(n * 0.15)));
}

export function frameSlots(n) {
  return PREAMBLE_SLOTS + HEADER_SLOTS + n + paritySize(n);
}

/** Duração aproximada da transmissão em segundos. */
export function transmissionTime(n, mode) {
  return frameSlots(n) * mode.slot + 0.35;
}

/** Todas as frequências usadas por um modo (para desenhar no espectrograma). */
export function modeFrequencies(mode) {
  const all = [...mode.markers];
  for (let k = 0; k < 16; k++) all.push(freqA(mode, k), freqB(mode, k));
  return all;
}

/** Corta um texto para caber em MAX_PAYLOAD bytes sem quebrar caracteres UTF-8. */
export function fitText(text) {
  const enc = new TextEncoder();
  let bytes = enc.encode(text);
  if (bytes.length <= MAX_PAYLOAD) return { text, bytes };
  const chars = [...text];
  while (bytes.length > MAX_PAYLOAD) { chars.pop(); bytes = enc.encode(chars.join('')); }
  return { text: chars.join(''), bytes };
}
