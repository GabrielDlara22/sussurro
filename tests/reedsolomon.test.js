import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { rsEncode, rsDecode, gfMul, gfDiv, gfPow } from '../src/reedsolomon.js';

let seed = 42;
const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const randInt = (n) => Math.floor(rand() * n);

function corrupt(codeword, nErrors) {
  const out = Uint8Array.from(codeword);
  const used = new Set();
  while (used.size < nErrors) {
    const p = randInt(out.length);
    if (used.has(p)) continue;
    used.add(p);
    out[p] ^= 1 + randInt(255);
  }
  return out;
}

describe('aritmética em GF(256)', () => {
  test('multiplicação e divisão são inversas', () => {
    for (let a = 1; a < 256; a += 7) for (let b = 1; b < 256; b += 11) assert.equal(gfDiv(gfMul(a, b), b), a);
  });
  test('2 é gerador: suas potências passam por todos os 255 elementos não nulos', () => {
    const seen = new Set();
    for (let i = 0; i < 255; i++) seen.add(gfPow(2, i));
    assert.equal(seen.size, 255);
  });
  test('zero absorve e divisão por zero falha', () => {
    assert.equal(gfMul(0, 77), 0);
    assert.throws(() => gfDiv(5, 0));
  });
});

describe('Reed–Solomon', () => {
  const msg = new TextEncoder().encode('Sussurro: mensagens pelo som 🔊');

  test('código sistemático: a mensagem aparece intacta no início', () => {
    const cw = rsEncode(msg, 10);
    assert.equal(cw.length, msg.length + 10);
    assert.deepEqual(cw.slice(0, msg.length), msg);
  });

  test('sem erros: devolve a mensagem e 0 correções', () => {
    const r = rsDecode(rsEncode(msg, 10), 10);
    assert.deepEqual(r.data, msg);
    assert.equal(r.corrected, 0);
  });

  test('corrige até nsym/2 erros em posições aleatórias (500 tentativas)', () => {
    for (let t = 0; t < 500; t++) {
      const nsym = 2 * (2 + randInt(8));
      const data = Uint8Array.from({ length: 1 + randInt(80) }, () => randInt(256));
      const nErr = randInt(nsym / 2 + 1);
      const r = rsDecode(corrupt(rsEncode(data, nsym), nErr), nsym);
      assert.deepEqual(r.data, data);
      assert.equal(r.corrected, nErr);
    }
  });

  test('erros na própria paridade também são corrigidos', () => {
    const cw = rsEncode(msg, 8);
    for (let i = cw.length - 4; i < cw.length; i++) cw[i] ^= 0xa5;
    assert.deepEqual(rsDecode(cw, 8).data, msg);
  });

  test('além da capacidade: detecta em vez de entregar lixo', () => {
    let detected = 0;
    for (let t = 0; t < 200; t++) {
      const cw = corrupt(rsEncode(msg, 8), 7);
      try {
        const r = rsDecode(cw, 8);
        assert.notDeepEqual(r.data, msg); // se "corrigiu", não pode ter virado a mensagem original
      } catch { detected++; }
    }
    assert.ok(detected >= 190, `detectou ${detected}/200`);
  });

  test('limite de 255 bytes por bloco', () => {
    assert.throws(() => rsEncode(new Uint8Array(250), 10), /longa demais/);
  });
});
