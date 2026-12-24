import { streamedBlocks } from '../../src/format/streamedBlocks';

describe('streamedBlocks (#525)', () => {
  it('cuts after the last blank line: the blocks before are done, the last one comes in', () => {
    expect(streamedBlocks('Premier.\n\nSecond.\n\nTroi')).toEqual({
      done: 'Premier.\n\nSecond.\n\n',
      tail: 'Troi',
    });
  });

  it('keeps everything coming in without a blank line', () => {
    expect(streamedBlocks('')).toEqual({ done: '', tail: '' });
    expect(streamedBlocks('Une seule ligne\net une autre')).toEqual({
      done: '',
      tail: 'Une seule ligne\net une autre',
    });
  });

  it('waits for the next block to start: a blank line at the end cuts nothing yet', () => {
    expect(streamedBlocks('Premier.\n\n')).toEqual({ done: '', tail: 'Premier.\n\n' });
  });

  it('never cuts inside a block of code, closed or not', () => {
    const open = 'Avant.\n\n```\nligne 1\n\nligne 2';
    expect(streamedBlocks(open)).toEqual({ done: 'Avant.\n\n', tail: '```\nligne 1\n\nligne 2' });
    const closed = '~~~py\na\n\nb\n~~~\n\nAprès';
    expect(streamedBlocks(closed)).toEqual({ done: '~~~py\na\n\nb\n~~~\n\n', tail: 'Après' });
  });

  it('never cuts before an indented line, nor before an item of a list: it may belong to the block before', () => {
    expect(streamedBlocks('- un\n\n- deux')).toEqual({ done: '', tail: '- un\n\n- deux' });
    expect(streamedBlocks('1. un\n\n2) deux')).toEqual({ done: '', tail: '1. un\n\n2) deux' });
    expect(streamedBlocks('- un\n\n  suite')).toEqual({ done: '', tail: '- un\n\n  suite' });
    expect(streamedBlocks('- un\n\n  suite\n\nFin')).toEqual({
      done: '- un\n\n  suite\n\n',
      tail: 'Fin',
    });
  });

  it('takes blank lines made of spaces as blank', () => {
    expect(streamedBlocks('Premier.\n  \nSecond')).toEqual({
      done: 'Premier.\n  \n',
      tail: 'Second',
    });
  });

  it('keeps a block of code open until a fence at least as long as the one opening it', () => {
    const text = '````\nUn :\n\n```\n\nDeux';
    expect(streamedBlocks(text)).toEqual({ done: '', tail: text });
  });
});
