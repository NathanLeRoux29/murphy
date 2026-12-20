import { MAX_TRANSCRIPTION_BYTES, MAX_TRANSCRIPTION_SECONDS } from '@murphy/shared';

import {
  appendDictation,
  DICTATION_RECORDING,
  formatRecordingTime,
  levelOf,
  MAX_DICTATION_MS,
} from '../../src/voice/recording';

describe('enregistrement d’une dictée', () => {
  it('enregistre en AAC dans un M4A, en mono, avec le niveau du micro', () => {
    expect(DICTATION_RECORDING).toMatchObject({
      extension: '.m4a',
      numberOfChannels: 1,
      isMeteringEnabled: true,
      android: { outputFormat: 'mpeg4', audioEncoder: 'aac' },
    });
  });

  it('à un débit qui garde 2 minutes loin des 5 Mo acceptés par le serveur', () => {
    const bytes = (DICTATION_RECORDING.bitRate / 8) * (MAX_DICTATION_MS / 1000);
    expect(bytes).toBeLessThan(MAX_TRANSCRIPTION_BYTES / 5);
    // Assez pour la parole, que Whisper lit à 16 kHz.
    expect(DICTATION_RECORDING.bitRate).toBeGreaterThanOrEqual(24_000);
    expect(DICTATION_RECORDING.sampleRate).toBeGreaterThanOrEqual(16_000);
  });

  it('s’arrête à 2 minutes, la limite du serveur', () => {
    expect(MAX_DICTATION_MS).toBe(120_000);
    expect(MAX_DICTATION_MS).toBeLessThanOrEqual(MAX_TRANSCRIPTION_SECONDS * 1000);
  });
});

describe('levelOf', () => {
  it.each([
    [undefined, 0],
    [-160, 0],
    [-60, 0],
    [-30, 0.5],
    [0, 1],
    [3, 1],
    [Number.NaN, 0],
  ])('le niveau %p dBFS vaut %p', (metering, level) => {
    expect(levelOf(metering)).toBeCloseTo(level);
  });
});

describe('formatRecordingTime', () => {
  it.each([
    [0, '0:00'],
    [999, '0:00'],
    [7_400, '0:07'],
    [65_000, '1:05'],
    [120_000, '2:00'],
  ])('%p ms s’écrit %p', (ms, text) => {
    expect(formatRecordingTime(ms)).toBe(text);
  });
});

describe('appendDictation', () => {
  it.each([
    ['', 'Ajoute du pain.', 'Ajoute du pain.'],
    ['  \n', 'Ajoute du pain.', 'Ajoute du pain.'],
    ['Et aussi', 'du beurre.', 'Et aussi du beurre.'],
    ['Et aussi ', '  du beurre. ', 'Et aussi du beurre.'],
    ['Liste :\n', 'du beurre.', 'Liste :\ndu beurre.'],
    ['Et aussi', '   ', 'Et aussi'],
  ])('« %s » + « %s » donne « %s »', (written, heard, result) => {
    expect(appendDictation(written, heard)).toBe(result);
  });
});
