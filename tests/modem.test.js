import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { modulate, demodulate, toneRatio, Receiver } from '../src/modem.js';
import { MODES, paritySize, transmissionTime, fitText, MAX_PAYLOAD, modeFrequencies } from '../src/protocol.js';
import { channel, resample, gaussian } from '../scripts/channel.js';

const MSG = 'Olá do outro lado do ar! 🔊 ação, coração';

function concat(...parts) {
  const out = new Float32Array(parts.reduce((a, p) => a + p.length, 0));
  let off = 0;
  for (const p of parts) { out.set(p, off); off += p.length; }
  return out;
}

describe('protocolo', () => {
  test('frequências dos modos não se sobrepõem e cabem no áudio', () => {
    for (const mode of Object.values(MODES)) {
      const f = modeFrequencies(mode);
      assert.equal(new Set(f).size, f.length, `${mode.id}: frequências repetidas`);
      assert.ok(Math.max(...f) < 22050 - 500, `${mode.id}: acima do limite de 44,1 kHz`);
      // espaçamento mínimo maior que a resolução da janela de análise
      assert.ok(mode.groupA.step >= 1.5 / mode.window, `${mode.id}: notas próximas demais`);
    }
  });

  test('paridade cresce com a mensagem e é sempre par', () => {
    assert.equal(paritySize(1), 8);
    assert.ok(paritySize(200) > paritySize(50));
    for (let n = 1; n <= MAX_PAYLOAD; n++) assert.equal(paritySize(n) % 2, 0);
  });

  test('fitText corta sem quebrar caracteres multibyte', () => {
    const { text, bytes } = fitText('ç'.repeat(150));
    assert.ok(bytes.length <= MAX_PAYLOAD);
    assert.equal(text, 'ç'.repeat(100));
  });

  test('tempo de transmissão no modo normal ~10 bytes/s', () => {
    const t = transmissionTime(100, MODES.normal);
    assert.ok(t > 10 && t < 15, `t=${t}`);
  });
});

describe('análise espectral (Goertzel)', () => {
  test('tom puro ≈ 1 na própria frequência e ≈ 0 nas vizinhas', () => {
    const sr = 48000, N = 2400, f = 2000;
    const x = Float32Array.from({ length: N }, (_, i) => Math.sin((2 * Math.PI * f * i) / sr));
    let e = 0;
    for (let i = 0; i < N; i++) { const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1)); e += (x[i] * w) ** 2; }
    assert.ok(toneRatio(x, 0, N, f, sr, e) > 0.9);
    assert.ok(toneRatio(x, 0, N, f + 62.5, sr, e) < 0.05);
    assert.ok(toneRatio(x, 0, N, f + 1000, sr, e) < 0.001);
  });
});

describe('transmissão completa por um canal simulado', () => {
  for (const mode of Object.keys(MODES)) {
    test(`${mode}: limpo, 48 kHz -> 48 kHz`, () => {
      const { messages } = demodulate(modulate(MSG, mode, 48000), 48000);
      assert.equal(messages.length, 1);
      assert.equal(messages[0].text, MSG);
      assert.equal(messages[0].mode, mode);
    });

    test(`${mode}: ruído forte (0 dB), ecos de sala, 48 kHz -> 44,1 kHz`, () => {
      const rx = resample(channel(modulate(MSG, mode, 48000), 48000, { snrDb: 0, seed: 9 }), 48000, 44100);
      const { messages } = demodulate(rx, 44100);
      assert.equal(messages[0]?.text, MSG);
    });
  }

  test('ruído mais forte que o sinal (-6 dB) ainda passa no modo normal', () => {
    const { messages } = demodulate(channel(modulate(MSG, 'normal', 44100), 44100, { snrDb: -6, seed: 3 }), 44100);
    assert.equal(messages[0]?.text, MSG);
  });

  test('três mensagens seguidas, modos diferentes, detectados automaticamente', () => {
    const sr = 44100;
    const texts = ['primeira 🍕', 'segunda: https://github.com', 'terceira — pão de queijo'];
    const audio = concat(modulate(texts[0], 'normal', sr), modulate(texts[1], 'rapido', sr), modulate(texts[2], 'silencioso', sr));
    const { messages } = demodulate(channel(audio, sr, { snrDb: 10 }), sr);
    assert.deepEqual(messages.map((m) => m.text), texts);
    assert.deepEqual(messages.map((m) => m.mode), ['normal', 'rapido', 'silencioso']);
  });

  test('mensagem máxima (200 bytes) com ruído', () => {
    const text = 'x'.repeat(151) + ' fim da mensagem bem longa para testar o limite!!';
    const { bytes } = fitText(text);
    assert.equal(bytes.length, MAX_PAYLOAD);
    const { messages } = demodulate(channel(modulate(bytes, 'rapido', 48000), 48000, { snrDb: 6 }), 48000);
    assert.equal(messages[0]?.text, text);
  });

  test('bytes corrompidos por interferência são corrigidos pelo Reed–Solomon', () => {
    const sr = 44100;
    const tx = modulate('interferência no meio da mensagem', 'normal', sr);
    // Uma "buzina" forte em 2 kHz por 0,3 s no meio da transmissão
    const start = Math.round(1.5 * sr);
    for (let i = start; i < start + 0.3 * sr; i++) tx[i] += 2 * Math.sin((2 * Math.PI * 2000 * i) / sr);
    const { messages } = demodulate(tx, sr);
    assert.equal(messages[0]?.text, 'interferência no meio da mensagem');
    assert.ok(messages[0].corrected > 0, 'deveria ter corrigido bytes');
  });

  test('sem alarmes falsos: 30 s de ruído e notas aleatórias nas faixas do protocolo', () => {
    const sr = 44100;
    let s = 5;
    const rand = () => ((s = (s * 16807) % 2147483647) / 2147483647);
    const x = new Float32Array(sr * 30);
    let f1 = 440, f2 = 660;
    for (let i = 0; i < x.length; i++) {
      if (i % Math.round(0.1 * sr) === 0) { f1 = 300 + rand() * 4800; f2 = 300 + rand() * 4800; }
      x[i] = 0.3 * Math.sin((2 * Math.PI * f1 * i) / sr) + 0.2 * Math.sin((2 * Math.PI * f2 * i) / sr) + 0.05 * gaussian(rand);
    }
    const { messages } = demodulate(x, sr);
    assert.equal(messages.length, 0);
  });

  test('receptor ignora modos acima da frequência de Nyquist', () => {
    const rx = new Receiver(22050);
    assert.ok(!rx.modes.some((m) => m.id === 'silencioso'));
  });
});
