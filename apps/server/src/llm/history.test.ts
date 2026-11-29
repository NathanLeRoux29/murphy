import type { Message } from '@murphy/shared';
import { describe, expect, it } from 'vitest';
import { selectHistory } from './history.js';

const CONVERSATION_ID = '00000000-0000-4000-8000-000000000001';

function messageId(index: number): string {
  return `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
}

function message(index: number, overrides: Partial<Message> = {}): Message {
  return {
    id: messageId(index),
    conversationId: CONVERSATION_ID,
    role: index % 2 === 0 ? 'user' : 'assistant',
    content: `message ${String(index)}`,
    status: 'complete',
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
    ...overrides,
  };
}

/** `count` messages alternating user (even index) and assistant (odd index). */
function conversation(count: number): Message[] {
  return Array.from({ length: count }, (_, index) => message(index));
}

describe('selectHistory', () => {
  it('returns an empty list for an empty conversation', () => {
    expect(selectHistory([])).toEqual([]);
  });

  it('returns only the role and the content, in order', () => {
    expect(selectHistory(conversation(3))).toEqual([
      { role: 'user', content: 'message 0' },
      { role: 'assistant', content: 'message 1' },
      { role: 'user', content: 'message 2' },
    ]);
  });

  it('drops messages with an empty content', () => {
    const messages = [
      message(0),
      message(1, { content: '', status: 'error' }),
      message(2),
      message(3, { content: '', status: 'interrupted' }),
    ];

    expect(selectHistory(messages)).toEqual([
      { role: 'user', content: 'message 0' },
      { role: 'user', content: 'message 2' },
    ]);
  });

  it('drops the excluded message even when it has content', () => {
    const messages = [message(0), message(1), message(2), message(3, { content: 'partiel' })];

    expect(selectHistory(messages, 50, messageId(3))).toEqual([
      { role: 'user', content: 'message 0' },
      { role: 'assistant', content: 'message 1' },
      { role: 'user', content: 'message 2' },
    ]);
  });

  it('keeps the last 50 of 60 messages by default', () => {
    const history = selectHistory(conversation(60));

    expect(history).toHaveLength(50);
    expect(history[0]).toEqual({ role: 'user', content: 'message 10' });
    expect(history.at(-1)).toEqual({ role: 'assistant', content: 'message 59' });
  });

  it('pins the default limit to 50 with messages of a single role', () => {
    const messages = Array.from({ length: 60 }, (_, index) => message(index, { role: 'user' }));

    const history = selectHistory(messages);

    expect(history).toHaveLength(50);
    expect(history[0]).toEqual({ role: 'user', content: 'message 10' });
  });

  it('keeps everything when there are fewer messages than the limit', () => {
    expect(selectHistory(conversation(30))).toHaveLength(30);
    expect(selectHistory(conversation(3), 5)).toEqual([
      { role: 'user', content: 'message 0' },
      { role: 'assistant', content: 'message 1' },
      { role: 'user', content: 'message 2' },
    ]);
  });

  it('applies the limit after removing the excluded and the empty messages', () => {
    const messages = [
      message(0),
      message(1),
      message(2),
      message(3, { content: '' }),
      message(4),
      message(5, { content: '' }),
    ];

    expect(selectHistory(messages, 2, messageId(5))).toEqual([
      { role: 'user', content: 'message 2' },
      { role: 'user', content: 'message 4' },
    ]);
  });

  it('drops a leading assistant message left by the cut', () => {
    // The last 4 of 0..6 are 3 (assistant), 4, 5, 6.
    expect(selectHistory(conversation(7), 4)).toEqual([
      { role: 'user', content: 'message 4' },
      { role: 'assistant', content: 'message 5' },
      { role: 'user', content: 'message 6' },
    ]);
  });

  it('drops every leading assistant message', () => {
    const messages = [
      message(1),
      message(3),
      message(4),
      message(5),
      message(7, { content: 'encore' }),
    ];

    expect(selectHistory(messages)).toEqual([
      { role: 'user', content: 'message 4' },
      { role: 'assistant', content: 'message 5' },
      { role: 'assistant', content: 'encore' },
    ]);
  });

  it('returns an empty list when only assistant messages remain', () => {
    expect(selectHistory([message(1), message(3)])).toEqual([]);
  });

  it('keeps interrupted messages that have content', () => {
    const messages = [message(0), message(1, { content: 'début de', status: 'interrupted' })];

    expect(selectHistory(messages)).toEqual([
      { role: 'user', content: 'message 0' },
      { role: 'assistant', content: 'début de' },
    ]);
  });

  it('returns an empty list for a limit of zero', () => {
    expect(selectHistory(conversation(4), 0)).toEqual([]);
  });

  it('does not modify its input', () => {
    const messages = conversation(60);
    messages[5] = message(5, { content: '' });
    const snapshot = structuredClone(messages);
    Object.freeze(messages);
    for (const item of messages) Object.freeze(item);

    selectHistory(messages, 10, messageId(59));

    expect(messages).toEqual(snapshot);
  });
});
