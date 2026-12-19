import { speechChunks } from '@murphy/shared';

import type { SpeechSource } from '../../src/api/voice';
import { createSpeechStore, SPEECH_FAILED } from '../../src/voice/speech';
import { audioFake, resetExpoAudio, type FakePlayer } from '../expoAudioStandIn';

const SENTENCE_A =
  'Demain, tu as jambes à la salle à 18 h 30, une heure environ, avec des squats et des fentes.';
const SENTENCE_B =
  'Pense à bien t’échauffer les genoux avant de commencer, surtout après ta douleur de la semaine dernière.';
const SENTENCE_C =
  'Après la séance, prends le temps de t’étirer, puis note dans l’appli comment tu t’es senti.';
const LONG = `${SENTENCE_A} ${SENTENCE_B} ${SENTENCE_C}`;

function sourceOf(text: string, voice?: string): SpeechSource {
  const query = new URLSearchParams({ text, ...(voice === undefined ? {} : { voice }) });
  return {
    uri: `http://serveur/voice/speech?${query.toString()}`,
    headers: { Authorization: 'Bearer code' },
  };
}

function setup() {
  return createSpeechStore({ source: sourceOf });
}

function player(index: number): FakePlayer {
  const found = audioFake.players[index];
  if (found === undefined) throw new Error(`Pas de lecteur ${String(index)}.`);
  return found;
}

/** The text a player reads, from its address. */
function textOf(found: FakePlayer): string | null {
  const { uri } = found.source as SpeechSource;
  return new URL(uri).searchParams.get('text');
}

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
}

beforeEach(() => {
  resetExpoAudio();
});

describe('lecture d’une réponse', () => {
  it('coupe la réponse en morceaux de phrases', () => {
    expect(speechChunks(LONG).length).toBeGreaterThanOrEqual(2);
  });

  it('lit le premier morceau, par son adresse et avec le code d’accès', async () => {
    const store = setup();

    store.getState().read('m1', LONG);
    await settle();

    expect(store.getState().reading).toBe('m1');
    expect(audioFake.players).toHaveLength(1);
    expect(player(0).source).toEqual(sourceOf(speechChunks(LONG)[0] ?? ''));
    expect(player(0).plays).toBe(1);
    expect(audioFake.modes).toContainEqual({ allowsRecording: false, playsInSilentMode: true });
  });

  it('demande le morceau suivant pendant que le premier joue, sans le jouer', async () => {
    const store = setup();
    store.getState().read('m1', LONG);
    await settle();

    player(0).start();

    expect(audioFake.players).toHaveLength(2);
    expect(textOf(player(1))).toBe(speechChunks(LONG)[1]);
    expect(player(1).plays).toBe(0);

    // Un second « en lecture » ne demande rien de plus.
    player(0).start();
    expect(audioFake.players).toHaveLength(2);
  });

  it('enchaîne les morceaux dans l’ordre, puis s’arrête à la fin', async () => {
    const chunks = speechChunks(LONG);
    const store = setup();
    store.getState().read('m1', LONG);
    await settle();

    for (let index = 0; index < chunks.length; index += 1) {
      expect(player(index).plays).toBe(1);
      player(index).start();
      player(index).finish();
      expect(player(index).removed).toBe(true);
    }

    expect(audioFake.players.map(textOf)).toEqual(chunks);
    expect(store.getState().reading).toBeNull();
    expect(store.getState().notice).toBeNull();
  });

  it('un morceau fini avant que le suivant soit demandé : le demande et le joue', async () => {
    const store = setup();
    store.getState().read('m1', LONG);
    await settle();

    player(0).finish();

    expect(textOf(player(1))).toBe(speechChunks(LONG)[1]);
    expect(player(1).plays).toBe(1);
  });

  it('une phrase seule : un seul lecteur', async () => {
    const store = setup();
    store.getState().read('m1', 'C’est noté.');
    await settle();

    player(0).start();
    player(0).finish();

    expect(audioFake.players).toHaveLength(1);
    expect(store.getState().reading).toBeNull();
  });

  it('lit dans la voix demandée', async () => {
    const store = setup();

    store.getState().read('essai', 'Bonjour, je suis Aiden.', 'Aiden');
    await settle();

    expect(player(0).source).toEqual(sourceOf('Bonjour, je suis Aiden.', 'Aiden'));
  });

  it('arrêter retire le morceau en cours et celui demandé d’avance', async () => {
    const store = setup();
    store.getState().read('m1', LONG);
    await settle();
    player(0).start();

    store.getState().stop();

    expect(store.getState().reading).toBeNull();
    expect(player(0).removed).toBe(true);
    expect(player(1).removed).toBe(true);
    expect(store.getState().notice).toBeNull();
  });

  it('une seule lecture à la fois : lire une autre réponse arrête la première', async () => {
    const store = setup();
    store.getState().read('m1', LONG);
    await settle();
    player(0).start();

    store.getState().read('m2', 'Une autre réponse.');
    await settle();

    expect(player(0).removed).toBe(true);
    expect(player(1).removed).toBe(true);
    expect(store.getState().reading).toBe('m2');
    expect(textOf(player(2))).toBe('Une autre réponse.');
    expect(player(2).plays).toBe(1);
  });

  it('un morceau illisible : arrête tout et le dit', async () => {
    const store = setup();
    store.getState().read('m1', LONG);
    await settle();
    player(0).start();

    player(0).fail();

    expect(store.getState().reading).toBeNull();
    expect(store.getState().notice).toBe(SPEECH_FAILED);
    expect(player(0).removed).toBe(true);
    expect(player(1).removed).toBe(true);
  });

  it('un morceau demandé d’avance qui échoue : le dit à son tour', async () => {
    const store = setup();
    store.getState().read('m1', LONG);
    await settle();
    player(0).start();
    player(1).fail();
    expect(store.getState().reading).toBe('m1');

    player(0).finish();

    expect(store.getState().reading).toBeNull();
    expect(store.getState().notice).toBe(SPEECH_FAILED);
  });

  it('une réponse sans rien à lire (seulement du code) : le dit, sans lecteur', async () => {
    const store = setup();

    store.getState().read('m1', '```\nconst a = 1;\n```');
    await settle();

    expect(audioFake.players).toHaveLength(0);
    expect(store.getState().reading).toBeNull();
    expect(store.getState().notice).toBe(SPEECH_FAILED);
  });

  it('sans réglages (adresse inconnue) : le dit', async () => {
    const store = createSpeechStore({
      source: () => {
        throw new Error('Réglages absents.');
      },
    });

    store.getState().read('m1', 'Bonjour.');
    await settle();

    expect(store.getState().reading).toBeNull();
    expect(store.getState().notice).toBe(SPEECH_FAILED);
  });

  it('une nouvelle lecture efface le message d’échec, et on peut l’effacer à la main', async () => {
    const store = setup();
    store.getState().read('m1', LONG);
    await settle();
    player(0).fail();

    store.getState().read('m1', LONG);
    await settle();
    expect(store.getState().notice).toBeNull();

    player(1).fail();
    store.getState().clearNotice();
    expect(store.getState().notice).toBeNull();
  });

  it('arrêter sans lecture en cours ne fait rien', () => {
    const store = setup();

    store.getState().stop();

    expect(store.getState().reading).toBeNull();
  });
});

describe('lecture et arrière-plan', () => {
  /** An `AppState` the test moves by hand. */
  function fakeAppState() {
    const listeners = new Set<(state: string) => void>();
    return {
      addEventListener: (_type: 'change', listener: (state: string) => void) => {
        listeners.add(listener);
        return { remove: () => listeners.delete(listener) };
      },
      move: (state: string) => {
        for (const listener of listeners) listener(state);
      },
    };
  }

  it('l’appli passe en arrière-plan : la lecture s’arrête, sans précharger la suite', async () => {
    const appState = fakeAppState();
    const store = createSpeechStore({ source: sourceOf, appState });
    store.getState().read('m1', LONG);
    await settle();
    player(0).start();
    expect(audioFake.players).toHaveLength(2);

    appState.move('background');
    await settle();

    expect(store.getState().reading).toBeNull();
    // Le morceau joué et le suivant, déjà demandé, sont libérés.
    expect(audioFake.players.map((found) => found.removed)).toEqual([true, true]);
    expect(store.getState().notice).toBeNull();
  });

  it('un simple passage « inactive » ne coupe pas la lecture', async () => {
    const appState = fakeAppState();
    const store = createSpeechStore({ source: sourceOf, appState });
    store.getState().read('m1', LONG);
    await settle();

    appState.move('inactive');

    expect(store.getState().reading).toBe('m1');
  });
});
