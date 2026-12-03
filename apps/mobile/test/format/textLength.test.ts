import { countedLength } from '../../src/format/textLength';

describe('longueur comptée d’un texte', () => {
  it('compte en points de code : un émoji compte pour un', () => {
    expect(countedLength('😀')).toBe(1);
    expect(countedLength('Habite à Annecy 😀')).toBe(17);
  });

  it('ne compte pas les espaces du début et de la fin, comme les schémas partagés', () => {
    expect(countedLength('  Joue au tennis \n')).toBe(14);
    expect(countedLength('   ')).toBe(0);
  });
});
