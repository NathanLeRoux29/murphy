import { describe, expect, it } from 'vitest';
import { readJson } from './json';

describe('readJson', () => {
  it('reads the saved JSON', () => {
    expect(readJson('{"title":"Courses","tags":[1,2]}')).toEqual({
      title: 'Courses',
      tags: [1, 2],
    });
  });

  it('reads a damaged column as undefined', () => {
    expect(readJson('{"title":')).toBeUndefined();
  });
});
