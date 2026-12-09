#!/usr/bin/env node
// Génère la sonnerie du minuteur : environ une minute de bips en motif d'alarme, sans dépendance
// ni téléchargement. Écrit un WAV PCM 16 bits, 8 kHz, mono — lisible par Android comme son de
// canal de notification. Lancez `node scripts/makeTimerSound.mjs` depuis apps/mobile pour la
// regénérer ; le fichier produit (assets/sounds/minuteur_alarme.wav) est versionné.

import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SAMPLE_RATE = 8000; // Hz : largement pour des bips d'alarme, et un fichier léger.
const DURATION_S = 60; // La sonnerie promise par le design : environ une minute.

/** Un motif de 4,9 secondes, répété douze fois : six bips de 0,4 s espacés de 0,1 s, puis 2 s de silence. */
const PATTERN = [];
const BEEP_COUNT = 6;
for (let beep = 0; beep < BEEP_COUNT; beep += 1) {
  PATTERN.push({ frequency: 880, seconds: 0.4 }); // Le bip.
  if (beep < BEEP_COUNT - 1) PATTERN.push({ frequency: 0, seconds: 0.1 }); // La respiration.
}
PATTERN.push({ frequency: 0, seconds: 2 }); // Le silence avant que le motif reprenne.

/** Un bip sans clic : un sinus enveloppé d'un fondu de 10 ms à chaque bord. */
function beepSample(phase, edgeFade) {
  const sine = Math.sin(2 * Math.PI * phase);
  return sine * edgeFade;
}

const samples = [];
const patternLength = PATTERN.reduce((total, part) => total + part.seconds, 0);
const repetitions = Math.max(1, Math.round(DURATION_S / patternLength));
const fadeSamples = Math.round(0.01 * SAMPLE_RATE); // 10 ms de fondu anti-clic.

for (let repetition = 0; repetition < repetitions; repetition += 1) {
  for (const part of PATTERN) {
    const count = Math.round(part.seconds * SAMPLE_RATE);
    for (let index = 0; index < count; index += 1) {
      if (part.frequency === 0) {
        samples.push(0);
        continue;
      }
      const phase = (index / SAMPLE_RATE) * part.frequency;
      const envelope =
        index < fadeSamples
          ? index / fadeSamples
          : index >= count - fadeSamples
            ? (count - index) / fadeSamples
            : 1;
      samples.push(beepSample(phase, envelope) * 0.6); // 60 % : présent, sans saturer.
    }
  }
}

// Trim à la durée promise si le motif déborde, et bouche si elle manque.
const total = Math.round(DURATION_S * SAMPLE_RATE);
while (samples.length < total) samples.push(0);
samples.length = total;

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
const out = join(here, '..', 'assets', 'sounds', 'minuteur_alarme.wav');
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, Buffer.concat([header, data]));
console.log(
  `${out} — ${total} échantillons (${(total / SAMPLE_RATE).toFixed(1)} s à ${SAMPLE_RATE} Hz)`,
);
