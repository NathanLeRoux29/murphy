import { uuidParam } from '../../src/navigation/params';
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
