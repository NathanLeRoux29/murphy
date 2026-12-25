import type { Message } from '@murphy/shared';

import type { StreamHandlers } from '../../src/api/stream';
import { memoryChatOutbox, NEW_DISCUSSIONS, type ChatOutbox } from '../../src/state/chatOutbox';
import { createWaitingSender } from '../../src/state/waitingSender';
import { CONVERSATION_ID, OTHER_CONVERSATION_ID, conversation, message } from '../fakeServer';

type Answer = 'ok' | 'offline' | 'refused';

/** The sender wired to fakes: the server answers each send as `answers` says. */
function build(
  options: {
    answers?: Answer[];
    messages?: Message[];
    open?: string | null;
    outbox?: ChatOutbox;
    created?: 'ok' | 'offline';
  } = {},
) {
  const outbox = options.outbox ?? memoryChatOutbox();
  const answers = [...(options.answers ?? [])];
  const sent: { conversationId: string; text: string; spoken?: true }[] = [];
  const state = { open: options.open ?? null };
  let ids = 0;
  const deps = {
    outbox,
    listMessages: jest.fn((): Promise<readonly Message[]> =>
      Promise.resolve(options.messages ?? []),
    ),
    createConversation: jest.fn(() =>
      Promise.resolve(
        options.created === 'offline'
          ? { ok: false as const, failure: { kind: 'offline' as const }, message: 'Hors ligne.' }
          : { ok: true as const, value: conversation(OTHER_CONVERSATION_ID) },
      ),
    ),
    send: jest.fn(
      (
        conversationId: string,
        text: string,
        handlers: StreamHandlers,
        options: { spoken?: boolean } = {},
      ) => {
        sent.push({ conversationId, text, ...(options.spoken === true && { spoken: true }) });
        const answer = answers.shift() ?? 'ok';
        void Promise.resolve().then(() => {
          if (answer === 'ok') {
            ids += 1;
            handlers.onStart({
              userMessageId: `u${String(ids)}`,
              assistantMessageId: `a${String(ids)}`,
            });
            handlers.onDone(`a${String(ids)}`);
            handlers.onEnd('done');
            return;
          }
          handlers.onFailure(
            answer === 'offline'
              ? { kind: 'offline' }
              : { kind: 'server', status: 409, code: 'conflict', message: 'Occupé.' },
          );
          handlers.onEnd('error');
        });
        return { stop: jest.fn() };
      },
    ),
    openConversation: () => state.open,
    afterSent: jest.fn(),
  };
  return { sender: createWaitingSender(deps), deps, outbox, sent, state };
}

function waiting(id: string, text: string, afterId: string | null = null) {
  return { id, text, afterId, at: `2026-12-25T10:00:0${id.length > 1 ? '1' : '0'}.000Z` };
}

describe('les messages en attente partent sans l’écran (#463 D)', () => {
  it('ceux d’une conversation fermée partent dans l’ordre, chacun après la réponse au précédent', async () => {
    const { sender, deps, outbox, sent } = build();
    await outbox.add(CONVERSATION_ID, waiting('a', 'Premier'));
    await outbox.add(CONVERSATION_ID, waiting('b', 'Second'));

    await sender();

    expect(sent).toEqual([
      { conversationId: CONVERSATION_ID, text: 'Premier' },
      { conversationId: CONVERSATION_ID, text: 'Second' },
    ]);
    await expect(outbox.list(CONVERSATION_ID)).resolves.toEqual([]);
    expect(deps.afterSent).toHaveBeenCalledWith(CONVERSATION_ID);
  });

  it('pas de doublon : un message que le serveur a déjà n’est pas renvoyé', async () => {
    const before = message('assistant', 'Bonne séance !');
    const { sender, outbox, sent } = build({
      messages: [before, message('user', 'Premier')],
    });
    await outbox.add(CONVERSATION_ID, waiting('a', 'Premier', before.id));
    await outbox.add(CONVERSATION_ID, waiting('b', 'Second', before.id));

    await sender();

    expect(sent).toEqual([{ conversationId: CONVERSATION_ID, text: 'Second' }]);
    await expect(outbox.list(CONVERSATION_ID)).resolves.toEqual([]);
  });

  it('la conversation ouverte est laissée à son écran', async () => {
    const { sender, outbox, sent } = build({ open: CONVERSATION_ID });
    await outbox.add(CONVERSATION_ID, waiting('a', 'Premier'));

    await sender();

    expect(sent).toEqual([]);
    await expect(outbox.list(CONVERSATION_ID)).resolves.toHaveLength(1);
  });

  it('sans réseau, tout s’arrête et reste gardé', async () => {
    const { sender, outbox, sent } = build({ answers: ['offline'] });
    await outbox.add(CONVERSATION_ID, waiting('a', 'Premier'));
    await outbox.add(CONVERSATION_ID, waiting('b', 'Second'));
    await outbox.add(OTHER_CONVERSATION_ID, waiting('c', 'Ailleurs'));

    await sender();

    expect(sent).toHaveLength(1);
    await expect(outbox.list(CONVERSATION_ID)).resolves.toHaveLength(2);
    await expect(outbox.list(OTHER_CONVERSATION_ID)).resolves.toHaveLength(1);
  });

  it('un refus du serveur laisse le message à l’écran de sa conversation, les autres partent', async () => {
    const { sender, outbox, sent } = build({ answers: ['refused', 'ok'] });
    await outbox.add(CONVERSATION_ID, waiting('a', 'Premier'));
    await outbox.add(CONVERSATION_ID, waiting('b', 'Second'));
    await outbox.add(OTHER_CONVERSATION_ID, waiting('c', 'Ailleurs'));

    await sender();

    expect(sent.map(({ text }) => text)).toEqual(['Premier', 'Ailleurs']);
    await expect(outbox.list(CONVERSATION_ID)).resolves.toHaveLength(2);
    await expect(outbox.list(OTHER_CONVERSATION_ID)).resolves.toEqual([]);
  });

  it('pendant l’envoi, la conversation est tenue : l’écran n’envoie rien en même temps', async () => {
    const { sender, deps, outbox } = build();
    await outbox.add(CONVERSATION_ID, waiting('a', 'Premier'));
    const held: boolean[] = [];
    deps.listMessages.mockImplementation(() => {
      held.push(outbox.busy(CONVERSATION_ID));
      return Promise.resolve([]);
    });

    await sender();

    expect(held).toEqual([true]);
    expect(outbox.busy(CONVERSATION_ID)).toBe(false);
  });

  it('deux passages en même temps n’envoient qu’une fois', async () => {
    const { sender, outbox, sent } = build();
    await outbox.add(CONVERSATION_ID, waiting('a', 'Premier'));

    await Promise.all([sender(), sender()]);

    expect(sent).toHaveLength(1);
  });

  it('une discussion demandée sans réseau est créée, puis son message part', async () => {
    const { sender, deps, outbox, sent } = build();
    await outbox.add(NEW_DISCUSSIONS, waiting('n', 'Remplace les fentes'));

    await sender();

    expect(deps.createConversation).toHaveBeenCalledTimes(1);
    expect(sent).toEqual([{ conversationId: OTHER_CONVERSATION_ID, text: 'Remplace les fentes' }]);
    await expect(outbox.list(NEW_DISCUSSIONS)).resolves.toEqual([]);
    await expect(outbox.list(OTHER_CONVERSATION_ID)).resolves.toEqual([]);
  });

  it('sans réseau, la discussion demandée reste gardée', async () => {
    const { sender, outbox, sent } = build({ created: 'offline' });
    await outbox.add(NEW_DISCUSSIONS, waiting('n', 'Remplace les fentes'));

    await sender();

    expect(sent).toEqual([]);
    await expect(outbox.list(NEW_DISCUSSIONS)).resolves.toHaveLength(1);
  });

  it('un même texte venu d’un autre appareil après la mise en attente : le message part quand même', async () => {
    const before = message('assistant', 'Bonne séance !');
    const elsewhere = { ...message('user', 'Ok'), createdAt: '2026-12-25T10:05:00.000Z' };
    const { sender, outbox, sent } = build({ messages: [before, elsewhere] });
    await outbox.add(CONVERSATION_ID, {
      id: 'a',
      text: 'Ok',
      afterId: before.id,
      at: '2026-12-25T10:00:00.000Z',
    });

    await sender();

    expect(sent).toEqual([{ conversationId: CONVERSATION_ID, text: 'Ok' }]);
  });

  it('renvoyé, il garde sa marque « dit à voix haute », et l’heure du renvoi est gardée avant', async () => {
    const { sender, deps, outbox, sent } = build();
    await outbox.add(CONVERSATION_ID, { ...waiting('a', 'Premier'), spoken: true });
    const tried: (string | undefined)[] = [];
    deps.send.mockImplementationOnce((conversationId, text, handlers, options) => {
      void outbox.list(CONVERSATION_ID).then((kept) => {
        tried.push(kept[0]?.triedAt);
      });
      sent.push({ conversationId, text, ...(options?.spoken === true && { spoken: true }) });
      void Promise.resolve().then(() => {
        handlers.onFailure({ kind: 'offline' });
        handlers.onEnd('error');
      });
      return { stop: jest.fn() };
    });

    await sender();

    expect(sent).toEqual([{ conversationId: CONVERSATION_ID, text: 'Premier', spoken: true }]);
    expect(tried).toEqual([expect.any(String)]);
  });
});
