import { describe, expect, it } from 'vitest';

import { createStderrTail } from './stderrTail.js';

const write = (tail: ReturnType<typeof createStderrTail>, text: string) => {
  tail.append(Buffer.from(text));
};

describe('createStderrTail', () => {
  it('has no line before the server writes one', () => {
    expect(createStderrTail().lastLine([])).toBeNull();
  });

  it('gives the last line that is not blank, even without its line break', () => {
    const tail = createStderrTail();
    write(tail, 'première\ndeuxième\n\n  \n');
    expect(tail.lastLine([])).toBe('deuxième');
    write(tail, 'DICO_CLE manq');
    write(tail, 'uante');
    expect(tail.lastLine([])).toBe('DICO_CLE manquante');
  });

  it('reads characters split between two writes', () => {
    const tail = createStderrTail();
    const bytes = Buffer.from('vélo\n');
    tail.append(bytes.subarray(0, 2));
    tail.append(bytes.subarray(2));
    expect(tail.lastLine([])).toBe('vélo');
  });

  it('hides every value of 4 characters or more, takes control characters out, cuts at 200', () => {
    const tail = createStderrTail();
    write(tail, 'Clé refusée : sk-123456 (abc) sk-123456\u0007\u001b[31m rouge\r\n');
    expect(tail.lastLine(['sk-123456', 'abc', ''])).toBe('Clé refusée : •••• (abc) ••••[31m rouge');
    write(tail, `${'x'.repeat(300)}\n`);
    expect(tail.lastLine([])).toBe('x'.repeat(200));
  });

  it('hides a value a control character was put into', () => {
    const tail = createStderrTail();
    write(tail, 'fuite : sec\u0008ret-77\n');
    expect(tail.lastLine(['secret-77'])).toBe('fuite : ••••');
  });

  it('keeps the last 20 lines, 4 KB at most', () => {
    const tail = createStderrTail();
    for (let index = 1; index <= 30; index += 1) write(tail, `ligne ${String(index)}\n`);
    expect(tail.lines()).toHaveLength(20);
    expect(tail.lines()[0]).toBe('ligne 11');
    write(tail, `${'y'.repeat(10_000)}\n`);
    expect(tail.lines().join('\n').length).toBeLessThanOrEqual(4096);
    expect(tail.lastLine([])).toBe('y'.repeat(200));
  });

  it('starts again empty', () => {
    const tail = createStderrTail();
    write(tail, 'avant\n');
    tail.clear();
    expect(tail.lastLine([])).toBeNull();
  });
});
