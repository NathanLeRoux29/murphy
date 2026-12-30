import { dayParam, uuidParam } from '../../src/navigation/params';
import { CONVERSATION_ID } from '../fakeServer';

describe('paramètre d’identifiant', () => {
  it('garde une chaîne au format UUID', () => {
    expect(uuidParam(CONVERSATION_ID)).toBe(CONVERSATION_ID);
  });

  it.each([
    ['absent', undefined],
    ['vide', ''],
    ['qui n’est pas un UUID', 'far-breton'],
    ['UUID suivi d’autre chose', `${CONVERSATION_ID}x`],
    ['répété dans l’adresse', [CONVERSATION_ID, CONVERSATION_ID]],
    ['répété une seule fois', [CONVERSATION_ID]],
  ])('ignore un paramètre %s', (_case, value) => {
    expect(uuidParam(value)).toBeUndefined();
  });
});

describe('paramètre de jour', () => {
  it('garde un jour au format du serveur', () => {
    expect(dayParam('2026-12-28')).toBe('2026-12-28');
  });

  it.each([
    ['absent', undefined],
    ['vide', ''],
    ['qui n’est pas un jour', 'lundi'],
    ['qui n’existe pas', '2026-02-30'],
    ['répété dans l’adresse', ['2026-12-28', '2026-12-28']],
  ])('ignore un paramètre %s', (_case, value) => {
    expect(dayParam(value)).toBeUndefined();
  });
});
