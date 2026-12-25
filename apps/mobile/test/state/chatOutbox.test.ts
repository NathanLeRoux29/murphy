import { Directory, File, Paths } from 'expo-file-system';

import {
  createChatOutbox,
  memoryChatOutbox,
  NEW_DISCUSSIONS,
  savedWaiting,
  type ChatOutbox,
  type WaitingMessage,
} from '../../src/state/chatOutbox';
import { CONVERSATION_ID, OTHER_CONVERSATION_ID, message } from '../fakeServer';

const SERVER = 'http://murphy.test:3000';

function folder(): Directory {
  return new Directory(Paths.document, 'test-chat-waiting');
}

function outboxFor(server: string | null = SERVER): ChatOutbox {
  return createChatOutbox({ directory: folder, server: () => server });
}

function waiting(id: string, text: string, afterId: string | null = null): WaitingMessage {
  return { id, text, afterId, at: '2026-12-25T10:00:00.000Z' };
}

beforeEach(() => {
  if (folder().exists) folder().delete();
});

describe('les messages en attente gardés sur le téléphone (#463 D)', () => {
  it('garde les messages d’une conversation dans l’ordre, et les relit après un redémarrage', async () => {
    const outbox = outboxFor();

    await outbox.add(CONVERSATION_ID, waiting('a', 'Premier'));
    await outbox.add(CONVERSATION_ID, waiting('b', 'Second'));

    // Une autre instance : l'appli relancée.
    await expect(outboxFor().list(CONVERSATION_ID)).resolves.toEqual([
      waiting('a', 'Premier'),
      waiting('b', 'Second'),
    ]);
    await expect(outboxFor().list(OTHER_CONVERSATION_ID)).resolves.toEqual([]);
  });

  it('un message retiré ne revient pas ; une conversation vidée n’est plus listée', async () => {
    const outbox = outboxFor();
    await outbox.add(CONVERSATION_ID, waiting('a', 'Premier'));
    await outbox.add(OTHER_CONVERSATION_ID, waiting('c', 'Ailleurs'));
    await outbox.add(NEW_DISCUSSIONS, waiting('d', 'Remplacer les fentes'));

    await outbox.remove(CONVERSATION_ID, 'a');

    await expect(outbox.list(CONVERSATION_ID)).resolves.toEqual([]);
    // Les nouvelles discussions ne sont pas une conversation.
    await expect(outbox.conversations()).resolves.toEqual([OTHER_CONVERSATION_ID]);
    await expect(outbox.list(NEW_DISCUSSIONS)).resolves.toEqual([
      waiting('d', 'Remplacer les fentes'),
    ]);
  });

  it('écrit via un fichier temporaire : sans le fichier, le temporaire est relu', async () => {
    const outbox = outboxFor();
    await outbox.add(CONVERSATION_ID, waiting('a', 'Premier'));
    const target = new File(folder(), `${CONVERSATION_ID}.json`);
    await target.move(new File(folder(), `${CONVERSATION_ID}.json.tmp`));

    await expect(outboxFor().list(CONVERSATION_ID)).resolves.toEqual([waiting('a', 'Premier')]);
  });

  it('liée au serveur : ceux d’un autre serveur ne sont ni lus ni listés', async () => {
    await outboxFor().add(CONVERSATION_ID, waiting('a', 'Premier'));

    const elsewhere = outboxFor('http://autre.test:3000');
    await expect(elsewhere.list(CONVERSATION_ID)).resolves.toEqual([]);
    await expect(elsewhere.conversations()).resolves.toEqual([]);
    // Sans Réglages, rien n'est gardé.
    await outboxFor(null).add(OTHER_CONVERSATION_ID, waiting('b', 'Second'));
    await expect(outboxFor().list(OTHER_CONVERSATION_ID)).resolves.toEqual([]);
  });

  it('un fichier abîmé se lit comme aucun message, et un nom qui n’est pas un id n’est pas lu', async () => {
    folder().create({ idempotent: true, intermediates: true });
    await new File(folder(), `${CONVERSATION_ID}.json`).write('abîmé');

    const outbox = outboxFor();
    await expect(outbox.list(CONVERSATION_ID)).resolves.toEqual([]);
    await outbox.add('../ailleurs', waiting('a', 'Premier'));
    await expect(outbox.list('../ailleurs')).resolves.toEqual([]);
  });

  it('une conversation tenue par un envoi est dite occupée, une seule fois', () => {
    const outbox = memoryChatOutbox();

    expect(outbox.hold(CONVERSATION_ID)).toBe(true);
    expect(outbox.hold(CONVERSATION_ID)).toBe(false);
    expect(outbox.busy(CONVERSATION_ID)).toBe(true);
    outbox.release(CONVERSATION_ID);
    expect(outbox.busy(CONVERSATION_ID)).toBe(false);
  });
});

describe('pas de doublon : ce que le serveur a déjà (#463 D)', () => {
  const before = message('assistant', 'Bonne séance !');

  it('un message que le serveur a enregistré après sa place est déjà parti', () => {
    const messages = [before, message('user', 'Premier'), message('assistant', 'Noté.')];

    expect(savedWaiting(messages, [waiting('a', 'Premier', before.id)], new Set())).toEqual(
      new Set(['a']),
    );
  });

  it('un message du même texte avant sa place, ou déjà connu, ne compte pas', () => {
    const earlier = message('user', 'Ok');
    const known = message('user', 'Ok');
    const messages = [earlier, before, known];

    expect(savedWaiting(messages, [waiting('a', 'Ok', before.id)], new Set([known.id]))).toEqual(
      new Set(),
    );
  });

  it('deux messages du même texte : chaque copie ne vaut que pour un', () => {
    const messages = [before, message('user', 'Ok')];

    expect(
      savedWaiting(
        messages,
        [waiting('a', 'Ok', before.id), waiting('b', 'Ok', before.id)],
        new Set(),
      ),
    ).toEqual(new Set(['a']));
  });

  it('une place disparue du serveur : renvoyé plutôt que perdu', () => {
    const messages = [message('user', 'Premier')];

    expect(savedWaiting(messages, [waiting('a', 'Premier', before.id)], new Set())).toEqual(
      new Set(),
    );
    // Sans place (une conversation vide alors), tout ce que le serveur tient compte.
    expect(savedWaiting(messages, [waiting('a', 'Premier')], new Set())).toEqual(new Set(['a']));
  });

  it('une copie créée après la mise en attente, au-delà de la marge de l’horloge, vient d’ailleurs', () => {
    const later = { ...message('user', 'Premier'), createdAt: '2026-12-25T10:00:30.000Z' };
    const close = { ...message('user', 'Premier'), createdAt: '2026-12-25T10:00:03.000Z' };
    const one = { ...waiting('a', 'Premier', before.id), at: '2026-12-25T10:00:00.000Z' };

    expect(savedWaiting([before, later], [one], new Set())).toEqual(new Set());
    // Un premier envoi dont la réponse s'est perdue : avant la mise en attente, ou presque.
    expect(savedWaiting([before, close], [one], new Set())).toEqual(new Set(['a']));
  });

  it('renvoyé depuis l’attente, la copie de ce renvoi compte jusqu’à son heure', () => {
    const resent = { ...message('user', 'Premier'), createdAt: '2026-12-25T11:00:01.000Z' };
    const one = {
      ...waiting('a', 'Premier', before.id),
      at: '2026-12-25T10:00:00.000Z',
      triedAt: '2026-12-25T11:00:00.000Z',
    };

    expect(savedWaiting([before, resent], [one], new Set())).toEqual(new Set(['a']));
    // Le même texte écrit ailleurs entre la mise en attente et le renvoi ne compte pas.
    const elsewhere = { ...message('user', 'Premier'), createdAt: '2026-12-25T10:30:00.000Z' };
    expect(savedWaiting([before, elsewhere], [one], new Set())).toEqual(new Set());
  });
});
