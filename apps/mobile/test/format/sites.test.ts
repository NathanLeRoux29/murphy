import { siteInitial } from '../../src/format/sites';

describe('initiale d’un site', () => {
  it.each([
    ['recettes.exemple.test', 'R'],
    ['m\u00fcnchen.de', 'M'],
    ['\u00e9t\u00e9.fr', '\u00c9'],
    ['\u044f\u043d\u0434\u0435\u043a\u0441.\u0440\u0444', '\u042f'],
    ['192.0.2.10', '1'],
    // Un site que le serveur garde en punycode.
    ['xn--pple-43d.com', 'X'],
  ])('%s donne %s', (site, initial) => {
    expect(siteInitial(site)).toBe(initial);
  });

  it('prend le caractère entier, même hors du plan de base', () => {
    expect(siteInitial('\u{20000}\u4e2d.cn')).toBe('\u{20000}');
  });
});
