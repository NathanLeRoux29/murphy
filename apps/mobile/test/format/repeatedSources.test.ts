import { renumberCitations, type ReplySource } from '@murphy/shared';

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
    ['espace insécable avant les deux-points', 'Sources\u00a0: [1][2]'],
    [
      'liens vers les pages citées',
      `## Sources\n- [Le Monde](${ARTICLE})\n- [Météo-France](${FORECAST})`,
    ],
    [
      'liens en http, sans www ni barre finale',
      'Sources :\n- [Le Monde](http://lemonde.fr/planete/article/2026/12/06/tempete-bretagne.html)\n- [Météo-France](https://meteofrance.com/previsions-meteo-france/brest/29200/)',
    ],
    ['les sites seuls, sans numéro', 'Sources :\n- Le Monde\n- Météo-France'],
    ['un tableau', '**Sources**\n\n| N° | Source |\n| --- | --- |\n| [1] | Le Monde |'],
    ['un titre sans rien dessous', '**Sources :**'],
    ['le site et le titre, sans numéro', '**Sources :**\n- Le Monde — Tempête sur la Bretagne'],
    ['plusieurs sites sur une ligne, sans numéro', 'Sources :\n- Le Monde, Météo-France'],
    ['des lignes qui commencent par le numéro', '## Sources\n\n[1] Le Monde\n[2] Météo-France'],
  ])('masque la section : %s', (_case, section) => {
    expect(done(`${BODY}\n\n${section}`)).toBe(BODY);
  });

  it('masque aussi le trait horizontal posé juste avant', () => {
    expect(done(`${BODY}\n\n---\n\n**Sources :**\n- [1] Le Monde`)).toBe(BODY);
    expect(done(`${BODY}\n\n***\n**Sources :**\n- [1] Le Monde`)).toBe(BODY);
  });

  it('masque la discussion citée plus haut', () => {
    const body = 'Le far se fait avec des pruneaux [3].';
    expect(done(`${body}\n\nSources :\n- [3] Discussion « Recette du far breton »`)).toBe(body);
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
    // La pastille ne montre pas les adresses : le propriétaire a pu les demander.
    ['les adresses des pages citées, écrites en entier', `Sources :\n- ${ARTICLE}\n- ${FORECAST}`],
    ['des adresses entre chevrons', `Sources :\n- <${ARTICLE}>`],
    ['une source que le texte au-dessus ne cite pas', 'Sources : [1], [2], [3]'],
    ['un mot qui n’est qu’un morceau du nom d’un site', 'Sources : [1] l’onde de tempête'],
    ['un titre Markdown dans la section', '**Sources :** [2]\n\n## Prévisions\n\nMétéo Brest [2]'],
    ['une entrée trop longue', `Sources :\n- [1] ${'tempête '.repeat(61)}`],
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

  it.each([
    [
      'plusieurs sources sur une ligne de la liste',
      '## Sources\n\n- [1] Le Monde et [2] Météo-France',
    ],
    ['des mots d’une autre source que celle de la ligne', 'Sources :\n- [1] Prévisions Brest'],
    ['un paragraphe après une ligne « Sources : »', 'Sources : [1]\n\nLe Monde [1].'],
    ['des paragraphes séparés sous le titre', '## Sources\n\nLe Monde [1]\n\nMétéo-France [2]'],
  ])('garde la section : %s', (_case, section) => {
    const text = `${BODY}\n\n${section}`;
    expect(done(text)).toBe(text);
  });

  it('garde une liste sans numéro qui ne nomme aucun site, même si ses mots sont dans une adresse', () => {
    const food: ReplySource[] = [
      {
        kind: 'web',
        number: 1,
        url: 'https://sante.exemple.test/vitamine-d/poissons-gras-oeufs-champignons',
        title: 'Où trouver la vitamine D',
        site: 'sante.exemple.test',
      },
      {
        kind: 'web',
        number: 2,
        url: 'https://nutrition.exemple.test/vitamine-d',
        title: 'La vitamine D',
        site: 'nutrition.exemple.test',
      },
    ];
    const text =
      'La vitamine D se trouve surtout dans quelques aliments [1][2] :\n\n**Sources :**\n- Poissons gras\n- Oeufs\n- Champignons';
    expect(done(text, food)).toBe(text);
  });

  it('lit vite une entrée pleine de crochets ouverts', () => {
    const entries = Array.from({ length: 100 }, () => `- ${'['.repeat(2900)}](crochets`).join('\n');
    const text = `${BODY}\n\nSources :\n${entries}`;
    const before = performance.now();
    expect(done(text)).toBe(text);
    expect(streaming(text)).toBe(BODY);
    expect(performance.now() - before).toBeLessThan(250);
  });

  it('masque une liste aérée, un élément par paragraphe', () => {
    expect(done(`${BODY}\n\n## Sources\n\n1. [1] Le Monde\n\n2. [2] Météo-France`)).toBe(BODY);
  });

  it('garde une liste de sources que le texte au-dessus ne cite pas', () => {
    const books: ReplySource[] = [
      {
        kind: 'web',
        number: 1,
        url: 'https://www.babelio.com/livres/Hugo-Les-Miserables/1',
        title: 'Les Misérables - Victor Hugo - Babelio',
        site: 'babelio.com',
      },
      {
        kind: 'web',
        number: 2,
        url: 'https://www.babelio.com/livres/Hugo-Notre-Dame-de-Paris/2',
        title: 'Notre-Dame de Paris - Victor Hugo - Babelio',
        site: 'babelio.com',
      },
    ];
    const text =
      'Voici deux classiques à lire :\n\n## Références\n\n1. *Les Misérables*, Victor Hugo [1]\n2. *Notre-Dame de Paris*, Victor Hugo [2]';
    expect(done(text, books)).toBe(text);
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

  it('attend la fin pour juger une section dont les sources ne sont pas toutes connues', () => {
    // La source d'un lien n'est connue qu'une fois citée : elle peut l'être plus loin.
    const text = `${BODY}\n\nSources :\n- [Wikipédia](https://fr.wikipedia.org/wiki/Brest)\n- [1] Le`;
    expect(streaming(text)).toBe(BODY);
    expect(done(text)).toBe(text);
  });

  it('cache une section en cours avant même que des sources soient citées', () => {
    expect(streaming('Une tempête.\n\nSources :\n- [1', [])).toBe('Une tempête.');
  });

  it.each([
    ['une adresse écrite en entier', `Sources :\n- ${ARTICLE}\n- [2`],
    ['un titre Markdown', 'Sources : [1]\n\n## Prévisions\n\nMét'],
    ['un numéro sans source', 'Sources :\n- \\[5] Ouest-France\n- [2'],
    ['une image', `Sources :\n- ![logo](${ARTICLE})\n- [2`],
  ])('montre tout de suite une section qui ne répétera jamais les sources : %s', (_case, tail) => {
    const text = `${BODY}\n\n${tail}`;
    expect(streaming(text)).toBe(text);
  });

  it('montre la suite d’une ligne « Sources : » au milieu de la réponse dès qu’un paragraphe suit', () => {
    const text = `# Météo\n\nSources : le vent vient de l’ouest [1].\n\nIl fera`;
    expect(streaming(text)).toBe(text);
  });

  it.each([['**Sources**\n\nLes sources du Nil'], ['## Sources\n\nLe Nil Blanc [1]\n']])(
    'montre aussitôt un paragraphe sous un titre seul : %s',
    (tail) => {
      const text = `${BODY}\n\n${tail}`;
      expect(streaming(text)).toBe(text);
    },
  );

  it.each([['- [1'], ['1'], ['[1'], ['|']])(
    'attend un élément de liste en cours sous un titre seul : %s',
    (start) => {
      expect(streaming(`${BODY}\n\n## Sources\n\n${start}`)).toBe(BODY);
    },
  );

  it('cache un trait suivi d’une ligne d’espaces insécables', () => {
    expect(streaming(`${BODY}\n\n---\n\u00a0`)).toBe(BODY);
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
   * What the app shows at each piece of `text`, then once the reply has ended, renumbered with the
   * sources it cites so far as the app does: nothing shown ever goes away again (the spaces at the
   * end aside), so that the section never blinks.
   */
  function expectNoBlink(text: string): void {
    const shown: string[] = [];
    for (let length = 0; length <= text.length; length += 1) {
      const cited = renumberCitations(text.slice(0, length), SOURCES);
      shown.push(streaming(cited.text, cited.sources));
    }
    const cited = renumberCitations(text, SOURCES);
    shown.push(done(cited.text, cited.sources));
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
    ['une réponse qui ne cite qu’à la fin', 'Une tempête.\n\nSources :\n- [1] Le Monde\n'],
    [
      'une source citée dans la section seulement',
      `Tempête [1].\n\nSources :\n- [Météo-France](${FORECAST})\n- [2] Météo-France`,
    ],
    ['une adresse écrite en entier', `${BODY}\n\nSources :\n- [1] Le Monde\n- ${ARTICLE}`],
    ['un trait puis des espaces insécables', `${BODY}\n\n---\n\u00a0\n**Sources :**\n- [1]`],
    [
      'une réponse qui commence par « Source : »',
      'Source : Le Monde [1]\nIl fera beau à Brest demain [1].\n\nSources : [1]',
    ],
    [
      'une ligne « Sources : » au milieu de la réponse',
      `# Météo\n\nSources : le vent vient de l’ouest [1].\n\nIl fera 12 degrés à Brest [2].\n\nPense au parapluie.`,
    ],
    ['une réponse qui commence par une liste de sources', 'Références\n- [1] Le Monde\nSources :'],
    [
      'un paragraphe sous un titre seul',
      `${BODY}\n\n**Sources**\n\nLes sources du Nil sont deux rivières [1].`,
    ],
    ['un paragraphe qui commence par un numéro', `${BODY}\n\n## Sources\n\n12 degrés à Brest [2].`],
    ['une liste aérée', `${BODY}\n\n## Sources\n\n1. [1] Le Monde\n\n2. [2] Météo-France`],
  ])('ne fait jamais clignoter : %s', (_case, text) => {
    expectNoBlink(text);
  });
});
