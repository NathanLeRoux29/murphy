import { describe, expect, it } from 'vitest';
import { m4a, ogg, wav } from '../../test/recordings.js';
import { inspectRecording } from './recording.js';

describe('inspectRecording: M4A (AAC), what the phone records', () => {
  it('reads the duration of the movie header, after the sound as the phone writes it', () => {
    expect(inspectRecording(m4a({ seconds: 4.5 }))).toEqual({
      ok: true,
      format: 'm4a',
      seconds: 4.5,
    });
  });

  it('reads it before the sound too, and in a version 1 header', () => {
    expect(inspectRecording(m4a({ seconds: 90, moovFirst: true }))).toMatchObject({ seconds: 90 });
    expect(inspectRecording(m4a({ seconds: 150, version: 1 }))).toMatchObject({ seconds: 150 });
  });

  it('reads a box whose size is on 64 bits, or that runs to the end', () => {
    expect(inspectRecording(m4a({ seconds: 3, largeMdat: true }))).toMatchObject({ seconds: 3 });
    expect(inspectRecording(m4a({ seconds: 3, moovFirst: true, mdatToEnd: true }))).toMatchObject({
      seconds: 3,
    });
  });

  it('finds a recording without its movie header unreadable: never finished', () => {
    expect(inspectRecording(m4a({ seconds: 3, withoutMoov: true }))).toEqual({
      ok: false,
      problem: 'unreadable',
    });
  });

  it('finds a box running past the end, or too small, unreadable', () => {
    const cut = m4a({ seconds: 3 });
    expect(inspectRecording(cut.subarray(0, cut.length - 20))).toEqual({
      ok: false,
      problem: 'unreadable',
    });
    const broken = Buffer.from(m4a({ seconds: 3 }));
    broken.writeUInt32BE(4, 0);
    expect(inspectRecording(broken)).toEqual({ ok: false, problem: 'unreadable' });
  });

  it('finds an empty movie header, the last bytes of the file, unreadable', () => {
    const header = Buffer.alloc(8);
    header.writeUInt32BE(8, 0);
    header.write('mvhd', 4, 'latin1');
    const moov = Buffer.concat([Buffer.from([0, 0, 0, 16]), Buffer.from('moov', 'latin1'), header]);
    const recording = Buffer.concat([m4a({ seconds: 1, withoutMoov: true }), moov]);
    expect(inspectRecording(recording)).toEqual({ ok: false, problem: 'unreadable' });
  });

  it('finds a header without time scale unreadable', () => {
    expect(inspectRecording(m4a({ seconds: 3, timescale: 0 }))).toEqual({
      ok: false,
      problem: 'unreadable',
    });
  });
});

describe('inspectRecording: WAV', () => {
  it('reads the duration from the byte rate and the size of the data', () => {
    expect(inspectRecording(wav({ seconds: 2, sampleRate: 16_000 }))).toEqual({
      ok: true,
      format: 'wav',
      seconds: 2,
    });
  });

  it('reads a streamed WAV, of unknown size, from the bytes it holds', () => {
    expect(inspectRecording(wav({ seconds: 1.5, sampleRate: 24_000, streamed: true }))).toEqual({
      ok: true,
      format: 'wav',
      seconds: 1.5,
    });
  });

  it('finds a WAV without its format chunk, or without bytes per second, unreadable', () => {
    expect(inspectRecording(wav({ seconds: 1, sampleRate: 16_000, withoutFmt: true }))).toEqual({
      ok: false,
      problem: 'unreadable',
    });
    expect(inspectRecording(wav({ seconds: 1, sampleRate: 0 }))).toEqual({
      ok: false,
      problem: 'unreadable',
    });
  });
});

describe('inspectRecording: Ogg', () => {
  it('reads an Opus recording from its last page, less the pre-skip', () => {
    expect(inspectRecording(ogg({ codec: 'opus', seconds: 12 }))).toEqual({
      ok: true,
      format: 'ogg',
      seconds: 12,
    });
  });

  it('reads a Vorbis recording at its own rate', () => {
    expect(inspectRecording(ogg({ codec: 'vorbis', seconds: 7, sampleRate: 44_100 }))).toEqual({
      ok: true,
      format: 'ogg',
      seconds: 7,
    });
  });

  it('finds another Ogg codec unknown, and a header cut short unreadable', () => {
    expect(inspectRecording(ogg({ codec: 'flac', seconds: 1 }))).toEqual({
      ok: false,
      problem: 'unknown',
    });
    expect(inspectRecording(ogg({ codec: 'opus', seconds: 1 }).subarray(0, 30))).toEqual({
      ok: false,
      problem: 'unreadable',
    });
  });
});

describe('inspectRecording: anything else', () => {
  it('finds an empty body empty', () => {
    expect(inspectRecording(Buffer.alloc(0))).toEqual({ ok: false, problem: 'empty' });
  });

  it('finds WebM, MP3, text and noise unknown', () => {
    for (const data of [
      Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0]),
      Buffer.from('ID3\u0004\u0000\u0000\u0000\u0000', 'latin1'),
      Buffer.from('Bonjour, je ne suis pas un son.'),
      Buffer.from([1, 2, 3]),
    ]) {
      expect(inspectRecording(data)).toEqual({ ok: false, problem: 'unknown' });
    }
  });
});

describe('inspectRecording: damaged headers', () => {
  it('never throws on a recording cut short or with bytes changed, whatever the format', () => {
    const recordings = [
      m4a({ seconds: 3 }),
      m4a({ seconds: 3, version: 1, moovFirst: true }),
      m4a({ seconds: 3, largeMdat: true }),
      wav({ seconds: 0.01, sampleRate: 16_000 }),
      ogg({ codec: 'opus', seconds: 1 }),
      ogg({ codec: 'vorbis', seconds: 1 }),
    ];
    let seed = 7;
    const random = (max: number): number => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed % max;
    };
    for (const recording of recordings) {
      for (let length = 0; length <= recording.length; length += 1) {
        expect(() => inspectRecording(recording.subarray(0, length))).not.toThrow();
      }
      for (let trial = 0; trial < 500; trial += 1) {
        const damaged = Buffer.from(recording);
        for (let change = 0; change < 3; change += 1) {
          damaged[random(damaged.length)] = random(256);
        }
        expect(() => inspectRecording(damaged)).not.toThrow();
      }
    }
  });
});
