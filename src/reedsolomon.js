// Código corretor de erros Reed–Solomon sobre GF(2^8) — a mesma matemática de QR Codes, CDs e sondas espaciais.
// Com `nsym` bytes de paridade, corrige até floor(nsym / 2) bytes errados em qualquer posição.

const PRIM = 0x11d; // polinômio primitivo x^8 + x^4 + x^3 + x^2 + 1
const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);

(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= PRIM;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
})();

export const gfMul = (a, b) => (a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]]);
export const gfDiv = (a, b) => {
  if (b === 0) throw new Error('divisão por zero em GF(256)');
  return a === 0 ? 0 : EXP[(LOG[a] + 255 - LOG[b]) % 255];
};
export const gfPow = (a, n) => EXP[(LOG[a] * n) % 255];
const gfInv = (a) => EXP[255 - LOG[a]];

// Polinômios como arrays, coeficiente de maior grau primeiro
function polyScale(p, x) { return p.map((c) => gfMul(c, x)); }
function polyAdd(p, q) {
  const r = new Array(Math.max(p.length, q.length)).fill(0);
  for (let i = 0; i < p.length; i++) r[i + r.length - p.length] = p[i];
  for (let i = 0; i < q.length; i++) r[i + r.length - q.length] ^= q[i];
  return r;
}
function polyMul(p, q) {
  const r = new Array(p.length + q.length - 1).fill(0);
  for (let j = 0; j < q.length; j++) for (let i = 0; i < p.length; i++) r[i + j] ^= gfMul(p[i], q[j]);
  return r;
}
function polyEval(p, x) {
  let y = p[0];
  for (let i = 1; i < p.length; i++) y = gfMul(y, x) ^ p[i];
  return y;
}

const generatorCache = new Map();
function generator(nsym) {
  if (!generatorCache.has(nsym)) {
    let g = [1];
    for (let i = 0; i < nsym; i++) g = polyMul(g, [1, gfPow(2, i)]);
    generatorCache.set(nsym, g);
  }
  return generatorCache.get(nsym);
}

/** Adiciona `nsym` bytes de paridade ao fim da mensagem. */
export function rsEncode(msg, nsym) {
  if (msg.length + nsym > 255) throw new Error('Mensagem longa demais para um bloco Reed–Solomon');
  const gen = generator(nsym);
  const out = new Uint8Array(msg.length + nsym);
  out.set(msg);
  for (let i = 0; i < msg.length; i++) {
    const coef = out[i];
    if (coef !== 0) for (let j = 1; j < gen.length; j++) out[i + j] ^= gfMul(gen[j], coef);
  }
  out.set(msg); // a divisão sobrescreveu a mensagem; restaura (código sistemático)
  return out;
}

function syndromes(msg, nsym) {
  const s = new Array(nsym);
  for (let i = 0; i < nsym; i++) s[i] = polyEval(msg, gfPow(2, i));
  return [0, ...s]; // s[0] fica como preenchimento (facilita os índices do algoritmo)
}

/** Berlekamp–Massey: encontra o polinômio localizador de erros. */
function errorLocator(synd, nsym) {
  let errLoc = [1];
  let oldLoc = [1];
  const syndShift = synd.length - nsym;
  for (let i = 0; i < nsym; i++) {
    const K = i + syndShift;
    let delta = synd[K];
    for (let j = 1; j < errLoc.length; j++) delta ^= gfMul(errLoc[errLoc.length - 1 - j], synd[K - j]);
    oldLoc = [...oldLoc, 0];
    if (delta !== 0) {
      if (oldLoc.length > errLoc.length) {
        const newLoc = polyScale(oldLoc, delta);
        oldLoc = polyScale(errLoc, gfInv(delta));
        errLoc = newLoc;
      }
      errLoc = polyAdd(errLoc, polyScale(oldLoc, delta));
    }
  }
  while (errLoc.length && errLoc[0] === 0) errLoc.shift();
  const errs = errLoc.length - 1;
  if (errs * 2 > nsym) throw new Error('Erros demais para corrigir');
  return errLoc;
}

/** Busca de Chien: encontra as posições dos erros. */
function findErrors(errLoc, nmess) {
  const errs = errLoc.length - 1;
  const pos = [];
  for (let i = 0; i < nmess; i++) {
    if (polyEval(errLoc, gfPow(2, i)) === 0) pos.push(nmess - 1 - i);
  }
  if (pos.length !== errs) throw new Error('Não foi possível localizar os erros');
  return pos;
}

/** Algoritmo de Forney: calcula os valores dos erros e os corrige. */
function correctErrata(msg, synd, errPos) {
  const coefPos = errPos.map((p) => msg.length - 1 - p);
  let errLoc = [1];
  for (const i of coefPos) errLoc = polyMul(errLoc, polyAdd([1], [gfPow(2, i), 0]));

  // Polinômio avaliador: Ω(x) = S(x)·Λ(x) mod x^(n+1)
  const s = [...synd].reverse();
  let errEval = polyMul(s, errLoc);
  errEval = errEval.slice(errEval.length - errLoc.length);

  const X = coefPos.map((i) => gfPow(2, i));
  const E = new Uint8Array(msg.length);
  for (let i = 0; i < X.length; i++) {
    const XiInv = gfInv(X[i]);
    let denom = 1;
    for (let j = 0; j < X.length; j++) if (j !== i) denom = gfMul(denom, 1 ^ gfMul(XiInv, X[j]));
    if (denom === 0) throw new Error('Falha no algoritmo de Forney');
    const y = gfMul(polyEval(errEval, XiInv), X[i]);
    E[errPos[i]] = gfDiv(y, denom);
  }
  const out = Uint8Array.from(msg);
  for (let i = 0; i < out.length; i++) out[i] ^= E[i];
  return out;
}

/**
 * Decodifica e corrige. Retorna { data, corrected } ou lança erro se for impossível.
 * `data` não inclui a paridade.
 */
export function rsDecode(codeword, nsym) {
  const msg = Uint8Array.from(codeword);
  const synd = syndromes(msg, nsym);
  if (synd.every((v) => v === 0)) return { data: msg.slice(0, msg.length - nsym), corrected: 0 };
  const errLoc = errorLocator(synd, nsym);
  const errPos = findErrors([...errLoc].reverse(), msg.length);
  const fixed = correctErrata(msg, synd, errPos);
  if (syndromes(fixed, nsym).some((v) => v !== 0)) throw new Error('Mensagem corrompida demais');
  return { data: fixed.slice(0, fixed.length - nsym), corrected: errPos.length };
}
