import {
  createSessionTimerStore,
  type SessionTimerDeps,
  type TimedSet,
} from '../../src/components/sessionTimer';

const SESSION = 'session-1';
const PLANK: TimedSet = { rowId: 'row-plank', setNumber: 2, name: 'Gainage', seconds: 45 };
const START = new Date('2026-12-30T18:30:00Z').getTime();

function fakeDeps() {
  return {
    announce: jest.fn<undefined, [string]>(),
    vibrate: jest.fn<undefined, []>(),
    ringAt: jest.fn<undefined, [TimedSet, number]>(),
    cancelRing: jest.fn<undefined, []>(),
  } satisfies SessionTimerDeps;
}

let deps = fakeDeps();
let store = createSessionTimerStore(deps);

function timer() {
  return store.getState().timer;
}

function advance(ms: number): void {
  jest.advanceTimersByTime(ms);
}

beforeEach(() => {
  jest.useFakeTimers({ now: START });
  deps = fakeDeps();
  store = createSessionTimerStore(deps);
});

afterEach(() => {
  store.getState().clear(SESSION);
  jest.useRealTimers();
});

describe('repos', () => {
  it('compte à rebours sur l’horloge du téléphone, annoncé au début et à la fin', () => {
    store.getState().startRest(SESSION, 90);

    expect(timer()).toMatchObject({ kind: 'rest', sessionId: SESSION, remaining: 90 });
    expect(deps.announce).toHaveBeenLastCalledWith('Repos : 1 min 30.');

    advance(18_000);
    expect(timer()).toMatchObject({ kind: 'rest', remaining: 72 });

    advance(72_000);
    expect(timer()).toBeNull();
    expect(deps.announce).toHaveBeenLastCalledWith('Repos fini.');
  });

  it('un repos de 0 s ne démarre pas', () => {
    store.getState().startRest(SESSION, 0);

    expect(timer()).toBeNull();
    expect(deps.announce).not.toHaveBeenCalled();
  });

  it('« Passer » arrête le repos, sans rien annoncer de plus', () => {
    store.getState().startRest(SESSION, 60);
    deps.announce.mockClear();

    store.getState().stop();
    advance(60_000);

    expect(timer()).toBeNull();
    expect(deps.announce).not.toHaveBeenCalled();
  });

  it('l’écran mis en veille un instant, le repos reste juste', () => {
    store.getState().startRest(SESSION, 90);

    // Rien ne tourne pendant 40 s, puis un seul battement.
    jest.setSystemTime(START + 40_000);
    advance(1_000);

    expect(timer()).toMatchObject({ kind: 'rest', remaining: 49 });
  });
});

describe('minuteur d’une série en temps', () => {
  it('décompte 3-2-1, puis le temps descend ; à la fin, vibre et note la durée prévue', () => {
    const onEnd = jest.fn<undefined, [number]>();
    store.getState().startWork(SESSION, PLANK, onEnd);

    expect(timer()).toMatchObject({ kind: 'countdown', remaining: 3, set: PLANK });
    // Dit une fois au lancement, pas à chaque seconde.
    expect(deps.announce.mock.calls).toEqual([['Décompte : 3.']]);
    advance(1_000);
    expect(timer()).toMatchObject({ kind: 'countdown', remaining: 2 });
    advance(1_000);
    expect(timer()).toMatchObject({ kind: 'countdown', remaining: 1 });
    expect(deps.ringAt).not.toHaveBeenCalled();

    advance(1_000);
    expect(timer()).toMatchObject({ kind: 'work', remaining: 45, set: PLANK });
    expect(deps.announce).toHaveBeenLastCalledWith('C’est parti : 45 s.');
    // La sonnerie de la fin est prévue dès le départ : elle sonne même l'écran en veille.
    expect(deps.ringAt).toHaveBeenCalledWith(PLANK, START + 48_000);

    advance(13_000);
    expect(timer()).toMatchObject({ kind: 'work', remaining: 32 });

    advance(32_000);
    expect(timer()).toBeNull();
    expect(deps.vibrate).toHaveBeenCalledTimes(1);
    expect(onEnd).toHaveBeenCalledWith(45);
    expect(deps.cancelRing).not.toHaveBeenCalled();
  });

  it('« Arrêter » avant la fin note le temps tenu, arrondi à la seconde, sans sonner', () => {
    const onEnd = jest.fn<undefined, [number]>();
    store.getState().startWork(SESSION, PLANK, onEnd);
    advance(3_000);

    jest.setSystemTime(START + 3_000 + 12_600);
    store.getState().stop();

    expect(timer()).toBeNull();
    expect(onEnd).toHaveBeenCalledWith(13);
    expect(deps.cancelRing).toHaveBeenCalled();
    expect(deps.vibrate).not.toHaveBeenCalled();
    advance(60_000);
    expect(onEnd).toHaveBeenCalledTimes(1);
  });

  it('« Arrêter » à peine parti : rien n’est noté', () => {
    const onEnd = jest.fn<undefined, [number]>();
    store.getState().startWork(SESSION, PLANK, onEnd);
    advance(3_000);

    jest.setSystemTime(START + 3_000 + 400);
    store.getState().stop();

    expect(onEnd).not.toHaveBeenCalled();
    expect(deps.cancelRing).toHaveBeenCalled();
  });

  it('« Annuler » pendant le décompte : rien n’est noté ni prévu', () => {
    const onEnd = jest.fn<undefined, [number]>();
    store.getState().startWork(SESSION, PLANK, onEnd);
    advance(1_000);

    store.getState().stop();
    advance(60_000);

    expect(timer()).toBeNull();
    expect(onEnd).not.toHaveBeenCalled();
    expect(deps.ringAt).not.toHaveBeenCalled();
  });

  it('la fin peut lancer le repos de l’exercice : le minuteur est déjà fini', () => {
    store.getState().startWork(SESSION, PLANK, () => {
      store.getState().startRest(SESSION, 60);
    });

    advance(48_000);

    expect(timer()).toMatchObject({ kind: 'rest', remaining: 60 });
  });

  it('le téléphone en veille pendant tout le minuteur : la série est notée au réveil', () => {
    const onEnd = jest.fn<undefined, [number]>();
    store.getState().startWork(SESSION, PLANK, onEnd);

    jest.setSystemTime(START + 120_000);
    advance(1_000);

    expect(timer()).toBeNull();
    expect(onEnd).toHaveBeenCalledWith(45);
  });

  it('un repos demandé pendant le minuteur ne le remplace pas', () => {
    store.getState().startWork(SESSION, PLANK, jest.fn());
    advance(5_000);

    store.getState().startRest(SESSION, 60);

    expect(timer()).toMatchObject({ kind: 'work' });
  });

  it('un minuteur lancé pendant le repos le remplace', () => {
    store.getState().startRest(SESSION, 60);

    store.getState().startWork(SESSION, PLANK, jest.fn());

    expect(timer()).toMatchObject({ kind: 'countdown' });
  });

  it('une série chronométrée en cours n’est pas remplacée par une autre : elle reste notée', () => {
    const onEnd = jest.fn<undefined, [number]>();
    const other = jest.fn<undefined, [number]>();
    store.getState().startWork(SESSION, PLANK, onEnd);
    advance(5_000);

    store.getState().startWork(SESSION, { ...PLANK, setNumber: 3 }, other);

    expect(timer()).toMatchObject({ kind: 'work', set: PLANK });
    expect(deps.cancelRing).not.toHaveBeenCalled();
    advance(45_000);
    expect(onEnd).toHaveBeenCalledWith(45);
    expect(other).not.toHaveBeenCalled();
  });
});

describe('sonnerie orpheline', () => {
  it.each([
    ['sans minuteur', () => undefined],
    [
      'pendant un repos',
      () => {
        store.getState().startRest(SESSION, 60);
      },
    ],
    [
      'pendant le décompte',
      () => {
        store.getState().startWork(SESSION, PLANK, jest.fn());
      },
    ],
  ])('%s, une sonnerie restée d’un lancement précédent est retirée', (_name, before) => {
    before();

    store.getState().dropStaleRing();

    expect(deps.cancelRing).toHaveBeenCalledTimes(1);
  });

  it('pendant une série chronométrée, sa sonnerie reste', () => {
    store.getState().startWork(SESSION, PLANK, jest.fn());
    advance(3_000);

    store.getState().dropStaleRing();

    expect(deps.cancelRing).not.toHaveBeenCalled();
  });
});

describe('séance quittée', () => {
  it('efface le minuteur de la séance, sans rien noter, et retire la sonnerie prévue', () => {
    const onEnd = jest.fn<undefined, [number]>();
    store.getState().startWork(SESSION, PLANK, onEnd);
    advance(5_000);

    store.getState().clear(SESSION);
    advance(60_000);

    expect(timer()).toBeNull();
    expect(onEnd).not.toHaveBeenCalled();
    expect(deps.cancelRing).toHaveBeenCalled();
  });

  it('laisse celui d’une autre séance', () => {
    store.getState().startRest(SESSION, 60);

    store.getState().clear('another');

    expect(timer()).toMatchObject({ kind: 'rest', sessionId: SESSION });
  });
});
