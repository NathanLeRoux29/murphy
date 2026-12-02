// Les noms attendus en punycode sont calculés par Node (`domainToASCII`) : les types Node ne sont
// chargés qu'ici, pas dans l'appli.
/// <reference types="node" />
import { domainToASCII } from 'node:url';

import { displaySite, siteInitial } from '../../src/format/sites';

describe('nom de site affiché', () => {
  it.each([
    'exemple.fr',
    'recettes.exemple.test',
    // Une seule écriture, accents compris.
    'münchen.de',
    'café-crème.fr',
    // Tout en cyrillique, domaine de premier niveau compris.
    '\u044f\u043d\u0434\u0435\u043a\u0441.\u0440\u0444',
    // Tout en grec.
    '\u03b5\u03bb\u03bb\u03b7\u03bd\u03b9\u03ba\u03ac.\u03b5\u03bb',
    // Japonais : kanji, hiragana, katakana et latin vont ensemble.
    '\u4f8b\u3048.jp',
    '\u30c6\u30b9\u30c8\u30fc.example',
    // Coréen : hangul, hanja et latin.
    '\ud55c\uad6d\u8a9e.kr',
    // Chinois : han et latin.
    '\u4e2d\u6587.com',
    // Adresses IP : chiffres et ponctuation seulement.
    '192.0.2.10',
    '2001:db8::1',
  ])('garde %s tel quel : une seule écriture, ou un mélange permis', (site) => {
    expect(displaySite(site)).toBe(site);
  });

  it.each([
    // Le « a » est cyrillique : l'adresse imite apple.com.
    '\u0430pple.com',
    // Cyrillique et latin dans le même nom, même sur deux parties.
    '\u043f\u0440\u0438\u043c\u0435\u0440.com',
    // Grec et latin.
    'g\u03bfogle.com',
    // Un « o » cyrillique au milieu d'un nom accentué.
    'münch\u043en.de',
    // Hangul et katakana ne vont pas ensemble.
    '\ud55c\u30c6.kr',
    // Arménien et latin.
    '\u0570ttps.example',
  ])('montre %s en punycode : plusieurs écritures', (site) => {
    expect(displaySite(site)).toBe(domainToASCII(site));
    expect(displaySite(site)).toMatch(/^[a-z0-9.-]+$/);
  });

  it('montre « xn--pple-43d.com » pour l’imitation de apple.com', () => {
    expect(displaySite('\u0430pple.com')).toBe('xn--pple-43d.com');
  });

  it.each([
    // Une barre de fraction qui imite une barre oblique.
    'exemple.com\u2044faux.fr',
    // Un signe qui n'est ni une lettre ni un chiffre.
    'café\u2605.fr',
  ])('montre %s en punycode : un caractère qui n’est ni une lettre ni un chiffre', (site) => {
    expect(displaySite(site)).toMatch(/^[a-z0-9.-]*xn--[a-z0-9.-]+$/);
  });

  it('montre en punycode un nom dans une écriture que l’appli ne connaît pas', () => {
    // Du cherokee, dont plusieurs lettres imitent des lettres latines.
    expect(displaySite('\u13a0\u13c2\u13b3.example')).toMatch(/^xn--[a-z0-9-]+\.example$/);
  });

  it('encode chaque partie selon la RFC 3492, comme Node', () => {
    const sites = [
      'bücher.\u0430pple.com',
      '\u0430\u0440\u0440\u04cf\u0435.com',
      'été.\u0441\u043e\u043c',
      'aéèêë\u03b1.fr',
      '\u4f8b\u3048\u0430.jp',
    ];
    for (const site of sites) expect(displaySite(site)).toBe(domainToASCII(site));
  });
});

describe('initiale d’un site', () => {
  it.each([
    ['recettes.exemple.test', 'R'],
    ['münchen.de', 'M'],
    ['été.fr', 'É'],
    ['\u044f\u043d\u0434\u0435\u043a\u0441.\u0440\u0444', '\u042f'],
    ['192.0.2.10', '1'],
    // L'imitation de apple.com : l'initiale vient du punycode.
    ['\u0430pple.com', 'X'],
  ])('%s donne %s', (site, initial) => {
    expect(siteInitial(site)).toBe(initial);
  });

  it('prend le caractère entier, même hors du plan de base', () => {
    expect(siteInitial('\u{20000}\u4e2d.cn')).toBe('\u{20000}');
  });
});
