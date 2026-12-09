import { listCountLabel, todoCountLabel } from '../../src/format/lists';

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
