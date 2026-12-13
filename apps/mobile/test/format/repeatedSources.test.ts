import type { ReplySource } from '@murphy/shared';

import { withoutRepeatedSources } from '../../src/format/repeatedSources';

const ARTICLE = 'https://www.lemonde.fr/planete/article/2026/12/06/tempete-bretagne.html';
const FORECAST = 'https://meteofrance.com/previsions-meteo-france/brest/29200';

const SOURCES: readonly ReplySource[] = [
  { kind: 'web', number: 1, url: ARTICLE, title: 'Tempête sur la Bretagne', site: 'lemonde.fr' },
  {
    kind: 'web',
    number: 2,
    url: FORECAST,
    title: 'Prévisions météo Brest',
    site: 'meteofrance.com',
  },
  {
    kind: 'conversation',
    number: 3,
    conversationId: '00000000-0000-4000-8000-000000000001',
    messageId: '00000000-0000-4000-8000-000000000002',
    title: 'Recette du far breton',
    date: '2026-12-01T10:00:00.000Z',
  },
];

const BODY = 'Une tempête touche la Bretagne [1], avec des rafales à 120 km/h à Brest [2].';

/** The text as the app shows it once the reply has ended. */
function done(text: string, sources: readonly ReplySource[] = SOURCES): string {
  return withoutRepeatedSources(text, sources, true);
}

/** The text as the app shows it while the reply is still coming. */
function streaming(text: string, sources: readonly ReplySource[] = SOURCES): string {
  return withoutRepeatedSources(text, sources, false);
}

describe('section finale de sources qui ne fait que répéter les sources affichées', () => {
  it.each([
    ['titre en gras avec deux-points', '**Sources :**\n- [1] Le Monde\n- [2] Météo-France'],
    ['deux-points hors du gras', '**Sources** :\n- [1] Le Monde\n- [2] Météo-France'],
    ['titre Markdown', '## Sources\n\n1. [1] lemonde.fr\n2. [2] meteofrance.com'],
    ['titre Markdown de niveau 3', '### Références\n\n- [1]\n- [2]'],
    ['ligne « Sources : » avec les numéros', 'Sources : [1], [2]'],
    ['ligne « Sources : » avec les noms', 'Sources : Le Monde [1], Météo-France [2]'],
    ['au singulier', 'Source : [1]'],
    [
      '« Références » en gras sans deux-points',
      '**Références**\n- [1] « Tempête sur la Bretagne »',
    ],
    ['« Référence » au singulier', 'Référence : [2] Prévisions météo Brest'],
    ['en italique', '*Sources*\n- [1]\n- [2]'],
    ['soulignés', '__Sources__ :\n[1] Le Monde — Tempête sur la Bretagne'],
    ['en capitales', 'SOURCES :\n- [1]\n- [2]'],
    ['espace insécable avant les deux-points', 'Sources : [1][2]'],
    [
      'liens vers les pages citées',
      `## Sources\n- [Le Monde](${ARTICLE})\n- [Météo-France](${FORECAST})`,
    ],
    ['adresses nues', `Sources :\n- ${ARTICLE}\n- ${FORECAST}.`],
    ['adresses entre chevrons', `Sources :\n- <${ARTICLE}>\n- <${FORECAST}>`],
    [
      'adresses en http, sans www ni barre finale',
      'Sources :\n- http://lemonde.fr/planete/article/2026/12/06/tempete-bretagne.html\n- https://meteofrance.com/previsions-meteo-france/brest/29200/',
    ],
    ['une discussion citée', 'Sources :\n- [3] Discussion « Recette du far breton »'],
    ['les sites seuls, sans numéro', 'Sources :\n- Le Monde\n- Météo-France'],
    ['un tableau', '**Sources**\n\n| N° | Source |\n| --- | --- |\n| [1] | Le Monde |'],
    ['un titre sans rien dessous', '**Sources :**'],
  ])('masque la section : %s', (_case, section) => {
    expect(done(`${BODY}\n\n${section}`)).toBe(BODY);
  });

  it('masque aussi le trait horizontal posé juste avant', () => {
    expect(done(`${BODY}\n\n---\n\n**Sources :**\n- [1] Le Monde`)).toBe(BODY);
    expect(done(`${BODY}\n\n***\n**Sources :**\n- [1] Le Monde`)).toBe(BODY);
  });

  it('masque une ligne « Sources : » collée au dernier paragraphe', () => {
    expect(done(`${BODY}\nSources : [1], [2]`)).toBe(BODY);
  });

  it('ne touche jamais le reste de la réponse', () => {
    const body =
      '# Météo\n\nSources : le vent vient de l’ouest [1].\n\n**Sources d’énergie** : le solaire [2].\n\n```\nSources : [1]\n```\n\n- [1] Le Monde';
    expect(done(`${body}\n\n**Sources :**\n- [1] Le Monde`)).toBe(body);
  });

  it('ne masque que la dernière section quand il y en a deux', () => {
    const first = `${BODY}\n\nSources : [1]\n\nEt la suite, avec une précision [2].`;
    expect(done(`${first}\n\nSources : [2]`)).toBe(first);
  });
});

describe('section finale de sources gardée', () => {
  it.each([
    [
      'un lien vers une page non citée',
      '**Sources :**\n- [1] Le Monde\n- [Wikipédia](https://fr.wikipedia.org/wiki/Brest)',
    ],
    ['une adresse nue non citée', 'Sources :\n- [1]\n- https://fr.wikipedia.org/wiki/Brest'],
    [
      'un lien vers l’accueil du site seulement',
      'Sources :\n- [Le Monde](https://www.lemonde.fr/)',
    ],
    ['du texte en plus', 'Sources :\n- [1] Le Monde, qui précise que le chiffre est provisoire'],
    [
      'une phrase après les numéros',
      'Sources : [1], [2]. N’hésite pas si tu veux plus de détails !',
    ],
    ['un numéro sans source, neutralisé', 'Sources :\n- [1]\n- \\[5] Ouest-France'],
    ['une date de consultation', 'Sources :\n- [1] Le Monde, consulté le 6 décembre 2026'],
    ['un bloc de code', 'Sources :\n```\ncurl https://exemple.test\n```'],
    ['une image', `Sources :\n- ![logo](${ARTICLE})`],
    ['une phrase après la liste', '**Sources :**\n- [1] Le Monde\n\nBonne journée !'],
    [
      'une phrase qui commence par « Sources : »',
      'Sources : l’INSEE indique que le chômage baisse.',
    ],
  ])('garde la section : %s', (_case, section) => {
    const text = `${BODY}\n\n${section}`;
    expect(done(text)).toBe(text);
  });

  it.each([
    ['« Sources » suivi d’autre chose', 'Sources d’énergie renouvelable [1]'],
    ['un titre qui n’est pas « Sources »', '## Sources d’inspiration\n- [1]'],
    ['un élément de liste', '- Sources : [1]'],
    ['une citation Markdown', '> Sources : [1]'],
    ['un bloc indenté de code', '    Sources : [1]'],
  ])('ne prend pas pour une section : %s', (_case, tail) => {
    const text = `${BODY}\n\n${tail}`;
    expect(done(text)).toBe(text);
  });

  it('ne lit pas de section dans un bloc de code', () => {
    const text = `${BODY}\n\n\`\`\`\nSources : [1]\n\`\`\``;
    expect(done(text)).toBe(text);
    const open = `${BODY}\n\n~~~md\n**Sources :**\n- [1]`;
    expect(done(open)).toBe(open);
  });

  it('garde tout quand la réponse n’a pas de sources affichées', () => {
    const text = `Une réponse.\n\n**Sources :**\n- Le Monde`;
    expect(done(text, [])).toBe(text);
  });

  it('garde une réponse qui n’est faite que de la section', () => {
    expect(done('Sources : [1], [2]')).toBe('Sources : [1], [2]');
    expect(done('\n\n**Sources :**\n- [1]')).toBe('\n\n**Sources :**\n- [1]');
  });

  it('garde un trait horizontal qui souligne un titre', () => {
    // Collé au paragraphe d'avant, « --- » en fait un titre : il n'est pas à part.
    const text = `${BODY}\n---\n**Sources :**\n- [1]`;
    expect(done(text)).toBe(`${BODY}\n---`);
  });

  it('rend la réponse telle quelle sans section', () => {
    expect(done(BODY)).toBe(BODY);
    expect(done('')).toBe('');
  });
});

describe('pendant que la réponse arrive', () => {
  it('cache une section en cours qui ne répète que des sources', () => {
    expect(streaming(`${BODY}\n\n**Sources :**\n- [1] Le Monde\n- [2] Mét`)).toBe(BODY);
  });

  it('cache dès les premières lettres d’un titre de section', () => {
    for (const start of ['S', 'Sour', 'Sources', '**', '**Réf', '## ', '#', '---', '-', '*']) {
      expect(streaming(`${BODY}\n\n${start}`)).toBe(BODY);
    }
  });

  it('montre la ligne dès qu’elle n’est plus un titre de section', () => {
    const text = `${BODY}\n\nSouvent`;
    expect(streaming(text)).toBe(text);
  });

  it('montre une section en cours qui dit autre chose que les sources', () => {
    const text = `${BODY}\n\nSources :\n- [Wikipédia](https://fr.wikipedia.org/wiki/Brest)\n- [1] Le`;
    expect(streaming(text)).toBe(text);
  });

  it('ne cache rien dans un bloc de code', () => {
    const text = `${BODY}\n\n\`\`\`\nSour`;
    expect(streaming(text)).toBe(text);
  });

  it('garde le texte d’avant tel quel quand rien n’est à cacher', () => {
    expect(streaming(`${BODY}\n`)).toBe(`${BODY}\n`);
    expect(streaming(`${BODY}\n\nUne suite`)).toBe(`${BODY}\n\nUne suite`);
  });

  /**
   * What the app shows at each piece of `text`, then once the reply has ended: nothing shown ever
   * goes away again (the spaces at the end aside), so that the section never blinks.
   */
  function expectNoBlink(text: string): void {
    const shown: string[] = [];
    for (let length = 0; length <= text.length; length += 1) {
      shown.push(streaming(text.slice(0, length)));
    }
    shown.push(done(text));
    for (let at = 1; at < shown.length; at += 1) {
      const later = shown[at] ?? '';
      for (const before of shown.slice(0, at)) {
        if (!later.startsWith(before.trimEnd())) {
          throw new Error(`« ${before} » disparaît dans « ${later} »`);
        }
      }
    }
  }

  it.each([
    ['une section répétée', `${BODY}\n\n**Sources :**\n- [1] Le Monde\n- [2] Météo-France\n`],
    ['une section précédée d’un trait', `${BODY}\n\n---\n\n## Sources\n\n1. [1]\n2. [2]`],
    ['une ligne « Sources : »', `${BODY}\n\nSources : Le Monde [1], Météo-France [2]`],
    [
      'une section gardée',
      `${BODY}\n\nSources :\n- [1] Le Monde\n- [Wiki](https://fr.wikipedia.org/)`,
    ],
    ['une section suivie d’une phrase', `${BODY}\n\nSources : [1]\n\nBonne journée !`],
    [
      'des titres et des traits',
      `# Sous-titre\n\n${BODY}\n\n---\n\n**Souvenirs** : [2]\n\n***Sources***\n[1]`,
    ],
    ['un bloc de code', `${BODY}\n\n\`\`\`\nSources : [1]\n\`\`\`\n\nSources : [2]`],
  ])('ne fait jamais clignoter : %s', (_case, text) => {
    expectNoBlink(text);
  });
});
