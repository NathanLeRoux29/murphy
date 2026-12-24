#!/usr/bin/env node
// Génère le petit son d'ouverture du micro des mains libres (#538) : un bip doux d'environ
// 120 ms, sans dépendance ni téléchargement. Écrit un WAV PCM 16 bits, 22,05 kHz, mono. Lancez
// `node scripts/makeMicSound.mjs` depuis apps/mobile pour le regénérer ; le fichier produit
// (assets/sounds/micro_ouvert.wav) est versionné.

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SAMPLE_RATE = 22050; // Hz : assez pour un son clair, et un fichier de quelques Ko.
const DURATION_S = 0.12; // Court : il dit « je t'écoute » sans retarder l'écoute.
const FREQUENCY = 880; // Hz : un la, net sans être aigu.
const VOLUME = 0.3; // 30 % : discret, à côté de la voix de Murphy.

const count = Math.round(DURATION_S * SAMPLE_RATE);
const samples = [];
for (let index = 0; index < count; index += 1) {
  // Une cloche de Hann sur toute la durée : le son monte et s'éteint en douceur, sans clic.
  const envelope = 0.5 - 0.5 * Math.cos((2 * Math.PI * index) / (count - 1));
  const sine = Math.sin((2 * Math.PI * FREQUENCY * index) / SAMPLE_RATE);
  samples.push(sine * envelope * VOLUME);
}

/** Un WAV : l'en-tête RIFF, le bloc fmt, puis les échantillons 16 bits signés petit-boutiste. */
const dataSize = samples.length * 2;
const header = Buffer.alloc(44);
header.write('RIFF', 0, 'ascii');
header.writeUInt32LE(36 + dataSize, 4);
header.write('WAVE', 8, 'ascii');
header.write('fmt ', 12, 'ascii');
header.writeUInt32LE(16, 16); // Taille du bloc fmt.
header.writeUInt16LE(1, 20); // PCM.
header.writeUInt16LE(1, 22); // Mono.
header.writeUInt32LE(SAMPLE_RATE, 24);
header.writeUInt32LE(SAMPLE_RATE * 2, 28); // Octets par seconde.
header.writeUInt16LE(2, 32); // Alignement d'un échantillon.
header.writeUInt16LE(16, 34); // Bits par échantillon.
header.write('data', 36, 'ascii');
header.writeUInt32LE(dataSize, 40);

const data = Buffer.alloc(dataSize);
for (let index = 0; index < samples.length; index += 1) {
  data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[index] ?? 0)) * 32767), index * 2);
}

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, '..', 'assets', 'sounds', 'micro_ouvert.wav');
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, Buffer.concat([header, data]));
console.log(`${out} — ${count} échantillons (${String(DURATION_S * 1000)} ms à ${SAMPLE_RATE} Hz)`);
