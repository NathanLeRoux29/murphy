import {
  listCardAisles,
  listCardKey,
  listCardValue,
  listCountLabel,
  todoCountLabel,
} from '../../src/format/lists';
import { listCard } from '../fakeServer';

describe('les compteurs des listes', () => {
  describe('todoCountLabel', () => {
    it.each([
      [0, '0 à faire'],
      [1, '1 à faire'],
      [5, '5 à faire'],
    ])('dit « %s » pour %i éléments à faire', (count, expected) => {
      expect(todoCountLabel(count)).toBe(expected);
    });
  });

  describe('listCountLabel', () => {
    it('dit combien d’éléments restent à faire', () => {
      expect(listCountLabel(4, 6)).toBe('4 à faire');
    });

    it('dit « tout est fait » quand il ne reste que des cochés', () => {
      expect(listCountLabel(0, 3)).toBe('tout est fait');
    });

    it('dit « vide » pour une liste sans élément', () => {
      expect(listCountLabel(0, 0)).toBe('vide');
    });
  });
});

describe('la carte d’une action de Murphy sur une liste (#277)', () => {
  describe('listCardKey', () => {
    it.each([
      ['created', 'créée'],
      ['renamed', 'renommée'],
      ['added', 'ajouté'],
      ['checked', 'coché'],
      ['unchecked', 'décoché'],
      ['removed_item', 'retiré'],
    ] as const)('dit « %s » avec le nom de la liste : « Courses · %s »', (action, verb) => {
      expect(listCardKey(listCard(action, 'Courses'))).toBe(`Courses · ${verb}`);
    });
  });

  describe('listCardValue', () => {
    it('donne les textes des éléments touchés, à la suite', () => {
      const card = listCard('added', 'Courses', [{ text: 'Lait' }, { text: '6 œufs' }]);
      expect(listCardValue(card)).toBe('Lait, 6 œufs');
    });

    it('ne dit rien d’une création ni d’un renommage : la clé porte déjà le nom', () => {
      expect(listCardValue(listCard('created', 'Courses'))).toBeUndefined();
      expect(listCardValue(listCard('renamed', 'Épicerie'))).toBeUndefined();
    });
  });

  describe('listCardAisles (#602)', () => {
    it('un ajout avec des rayons : une ligne par élément, son rayon devant', () => {
      const card = listCard('added', 'Courses', [
        { text: 'Lait', aisle: 'dairy' },
        { text: 'Papier toilette', aisle: 'hygiene' },
        { text: 'Piles' },
      ]);
      expect(listCardAisles(card)).toEqual([
        { aisle: 'Crèmerie', text: 'Lait' },
        { aisle: 'Hygiène', text: 'Papier toilette' },
        { aisle: null, text: 'Piles' },
      ]);
    });

    it('sans aucun rayon, ou sans élément : rien, la ligne de valeur reste', () => {
      expect(listCardAisles(listCard('added', 'Noël', [{ text: 'Guirlande' }]))).toBeNull();
      expect(listCardAisles(listCard('created', 'Courses'))).toBeNull();
    });
  });
});
