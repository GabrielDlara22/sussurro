#!/usr/bin/env node
// Gera um arquivo .wav com uma mensagem codificada.
//   node scripts/make-wav.js "sua mensagem" [modo] [saida.wav] [--ruido]
import { writeFileSync } from 'node:fs';
import { modulate } from '../src/modem.js';
import { channel } from './channel.js';

const [text = 'Olá pelo som!', mode = 'normal', out = 'mensagem.wav'] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const noisy = process.argv.includes('--ruido');
const sr = Number(process.env.SR) || 48000;
let samples = modulate(text, mode, sr);
if (noisy) samples = channel(samples, sr, { snrDb: 8, gain: 0.5 });

const data = Buffer.alloc(44 + samples.length * 2);
data.write('RIFF', 0); data.writeUInt32LE(36 + samples.length * 2, 4); data.write('WAVE', 8);
data.write('fmt ', 12); data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20); data.writeUInt16LE(1, 22);
data.writeUInt32LE(sr, 24); data.writeUInt32LE(sr * 2, 28); data.writeUInt16LE(2, 32); data.writeUInt16LE(16, 34);
data.write('data', 36); data.writeUInt32LE(samples.length * 2, 40);
for (let i = 0; i < samples.length; i++) data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767), 44 + i * 2);
writeFileSync(out, data);
console.log(`✓ ${out} (${(samples.length / sr).toFixed(1)} s, modo ${mode}${noisy ? ', com ruído e eco' : ''})`);
