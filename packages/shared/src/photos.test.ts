import { describe, expect, it } from 'vitest';
import { ZodError } from 'zod';
import { MAX_PHOTO_BYTES, MAX_PHOTO_SIDE, PHOTO_EXPIRED_MESSAGE, photoSchema } from './photos';

const PHOTO_ID = '00000000-0000-4000-8000-000000000001';

/** A photo as the server answers it once stored. */
const photo = { id: PHOTO_ID, width: 1600, height: 1200 };

describe('photo limits', () => {
  it('pins the heaviest photo and its longest side', () => {
    expect(MAX_PHOTO_BYTES).toBe(2 * 1024 * 1024);
    expect(MAX_PHOTO_SIDE).toBe(4096);
  });

  it('pins the message of a photo gone before its message came, which the app sends again', () => {
    expect(PHOTO_EXPIRED_MESSAGE).toBe('Une photo a expiré, renvoie-la.');
  });
});

describe('photoSchema', () => {
  it('accepts a stored photo, the smallest and the largest sides included', () => {
    expect(photoSchema.parse(photo)).toEqual(photo);
    expect(photoSchema.parse({ ...photo, width: 1, height: MAX_PHOTO_SIDE })).toEqual({
      ...photo,
      width: 1,
      height: MAX_PHOTO_SIDE,
    });
  });

  it.each([
    ['an id that is not a uuid', { id: '42' }],
    ['an empty side', { width: 0 }],
    ['a side over the limit', { height: MAX_PHOTO_SIDE + 1 }],
    ['a fractional side', { width: 10.5 }],
    ['a side that is no number', { height: '1200' }],
  ])('refuses %s', (_name, change) => {
    expect(() => photoSchema.parse({ ...photo, ...change })).toThrow(ZodError);
  });
});
