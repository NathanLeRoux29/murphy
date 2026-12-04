import {
  groupedMemoryLine,
  isMemoryGrouped,
  memoryLine,
  memoryLineHint,
  memoryUndoLabel,
} from '../../src/format/memoryLine';
import type { ChatMemoryEvent } from '../../src/state/messages';

const FACT = '3f1c2b4a-5d6e-4f70-8a9b-000000000001';
const NEW_FACT = '3f1c2b4a-5d6e-4f70-8a9b-000000000002';

function saved(overrides: Partial<ChatMemoryEvent> = {}): ChatMemoryEvent {
  return {
    id: '6a7b8c9d-0e1f-4a2b-8c3d-000000000001',
    kind: 'saved',
    factId: FACT,
    text: 'Habite à Annecy',
    undone: false,
    ...overrides,
  } as ChatMemoryEvent;
}

const updated: ChatMemoryEvent = {
  id: '6a7b8c9d-0e1f-4a2b-8c3d-000000000002',
  kind: 'updated',
  factId: FACT,
  text: 'Habite à Grenoble',
  previous: 'Habite à Annecy',
  undone: false,
};

const forgotten: ChatMemoryEvent = {
  id: '6a7b8c9d-0e1f-4a2b-8c3d-000000000003',
  kind: 'forgotten',
  factId: FACT,
  text: 'N’aime pas le poisson',
  undone: false,
};

/** A replacement in a full card: the old fact forgotten to make room, then the new one saved. */
const madeRoom: ChatMemoryEvent = {
  id: '6a7b8c9d-0e1f-4a2b-8c3d-000000000004',
  kind: 'forgotten',
  factId: FACT,
  text: 'Lit surtout le soir',
  undone: false,
  reason: 'make_room',
  replacedBy: NEW_FACT,
};
const savedInstead = saved({
  id: '6a7b8c9d-0e1f-4a2b-8c3d-000000000005',
  factId: NEW_FACT,
  text: 'Joue au tennis le jeudi',
});

describe('ligne « Murphy a retenu »', () => {
  it('dit un fait retenu', () => {
    expect(memoryLine(saved())).toEqual({
      lead: 'Murphy a retenu',
      text: 'Habite à Annecy',
      notes: [],
      struck: false,
      label: 'Murphy a retenu : Habite à Annecy',
    });
  });

  it('dit une mise à jour avec l’ancienne valeur', () => {
    expect(memoryLine(updated)).toEqual({
      lead: 'Murphy a mis à jour',
      text: 'Habite à Grenoble',
      notes: ['(avant : Habite à Annecy)'],
      struck: false,
      label: 'Murphy a mis à jour : Habite à Grenoble, avant : Habite à Annecy',
    });
  });

  it('barre un fait oublié, le verbe portant le sens', () => {
    expect(memoryLine(forgotten)).toEqual({
      lead: 'Murphy a oublié',
      text: 'N’aime pas le poisson',
      notes: [],
      struck: true,
      label: 'Murphy a oublié : N’aime pas le poisson',
    });
  });

  it('dit qu’un fait a été oublié pour faire de la place', () => {
    expect(memoryLine(madeRoom)).toMatchObject({
      lead: 'Murphy a oublié',
      notes: ['(pour faire de la place)'],
      struck: true,
      label: 'Murphy a oublié : Lit surtout le soir, pour faire de la place',
    });
  });

  it('garde la trace d’un fait supprimé par le propriétaire', () => {
    expect(memoryLine({ ...updated, trace: { kind: 'deleted', text: 'Habite à Lyon' } })).toEqual({
      lead: 'Tu as supprimé',
      text: 'Habite à Lyon',
      notes: [],
      struck: true,
      label: 'Tu as supprimé : Habite à Lyon',
    });
  });

  it('montre un fait corrigé avec son origine, comme la maquette', () => {
    expect(
      memoryLine(saved({ trace: { kind: 'corrected', text: 'Habite à Lyon', origin: 'said' } })),
    ).toEqual({
      lead: 'Murphy a retenu',
      text: 'Habite à Lyon',
      notes: ['· Dit par toi'],
      struck: false,
      label: 'Murphy a retenu : Habite à Lyon, dit par toi',
    });
    expect(
      memoryLine({
        ...updated,
        trace: { kind: 'corrected', text: 'Habite à Lyon', origin: 'manual' },
      }),
    ).toMatchObject({
      notes: ['(avant : Habite à Annecy)', '· Ajouté par toi'],
      label: 'Murphy a mis à jour : Habite à Lyon, avant : Habite à Annecy, ajouté par toi',
    });
  });

  it.each<[string, ChatMemoryEvent, string, string, boolean]>([
    ['un fait retenu', saved({ undone: true }), 'Tu as annulé', 'Habite à Annecy', true],
    [
      'une mise à jour',
      { ...updated, undone: true },
      'Mise à jour annulée',
      'Habite à Annecy',
      false,
    ],
    [
      'un oubli',
      { ...forgotten, undone: true },
      'Remis en mémoire',
      'N’aime pas le poisson',
      false,
    ],
    [
      'un oubli pour faire de la place',
      { ...madeRoom, undone: true },
      'Remis en mémoire',
      'Lit surtout le soir',
      false,
    ],
  ])('marque l’annulation de %s', (_case, event, lead, text, struck) => {
    expect(memoryLine(event)).toEqual({
      lead,
      text,
      notes: [],
      struck,
      label: `${lead} : ${text}`,
    });
  });
});

describe('indice de la ligne', () => {
  it('propose de corriger ou supprimer un fait encore là', () => {
    expect(memoryLineHint(saved())).toBe('Ouvre le panneau pour corriger ou supprimer');
    expect(memoryLineHint(updated)).toBe('Ouvre le panneau pour corriger ou supprimer');
    expect(memoryLineHint({ ...forgotten, undone: true })).toBe(
      'Ouvre le panneau pour corriger ou supprimer',
    );
  });

  it('propose d’annuler un oubli', () => {
    expect(memoryLineHint(forgotten)).toBe('Ouvre le panneau pour annuler');
  });

  it('ouvre seulement le panneau d’un fait parti', () => {
    expect(memoryLineHint(saved({ undone: true }))).toBe('Ouvre le panneau');
    expect(memoryLineHint(saved({ trace: { kind: 'deleted', text: 'Habite à Annecy' } }))).toBe(
      'Ouvre le panneau',
    );
  });
});

describe('lignes groupées', () => {
  it('montre une ligne par fait jusqu’à deux', () => {
    expect(isMemoryGrouped([saved()])).toBe(false);
    expect(isMemoryGrouped([madeRoom, savedInstead])).toBe(false);
    expect(isMemoryGrouped([saved(), updated, forgotten])).toBe(true);
  });

  it('dit combien de choses Murphy a retenues', () => {
    const three = [saved(), savedInstead, saved({ id: 'c', text: 'Aime le thé' })];
    expect(groupedMemoryLine(three)).toBe('Murphy a retenu 3 choses');
  });

  it('nomme les mises à jour et les oublis quand ils sont seuls', () => {
    expect(groupedMemoryLine([updated, updated, updated])).toBe('Murphy a mis à jour 3 choses');
    expect(groupedMemoryLine([forgotten, forgotten, madeRoom, forgotten])).toBe(
      'Murphy a oublié 4 choses',
    );
  });

  it('dit un mélange sans se tromper de verbe', () => {
    expect(groupedMemoryLine([madeRoom, savedInstead, updated])).toBe(
      'Murphy a changé 3 choses dans sa mémoire',
    );
  });
});

describe('annuler depuis le panneau', () => {
  it('ne retient plus un fait retenu', () => {
    expect(memoryUndoLabel(saved(), [saved()])).toBe('Annuler : ne pas le retenir');
  });

  it('revient à l’ancienne valeur d’une mise à jour', () => {
    expect(memoryUndoLabel(updated, [updated])).toBe('Annuler : revenir à « Habite à Annecy »');
  });

  it('se souvient de nouveau d’un fait oublié', () => {
    expect(memoryUndoLabel(forgotten, [forgotten])).toBe('Annuler : s’en souvenir de nouveau');
  });

  it('nomme l’échange d’un remplacement, depuis l’un ou l’autre de ses événements', () => {
    const siblings = [madeRoom, savedInstead];
    expect(memoryUndoLabel(savedInstead, siblings)).toBe(
      'Annuler : remettre « Lit surtout le soir »',
    );
    expect(memoryUndoLabel(madeRoom, siblings)).toBe(
      'Annuler : le remettre à la place de « Joue au tennis le jeudi »',
    );
  });

  it('reste simple quand l’autre moitié du remplacement manque', () => {
    expect(memoryUndoLabel(madeRoom, [madeRoom])).toBe('Annuler : s’en souvenir de nouveau');
  });

  it('ne propose rien après une annulation ou une action du propriétaire', () => {
    expect(memoryUndoLabel(saved({ undone: true }), [])).toBeNull();
    expect(
      memoryUndoLabel(
        saved({ trace: { kind: 'corrected', text: 'Habite à Lyon', origin: 'said' } }),
        [],
      ),
    ).toBeNull();
    expect(
      memoryUndoLabel(saved({ trace: { kind: 'deleted', text: 'Habite à Annecy' } }), []),
    ).toBeNull();
  });
});
