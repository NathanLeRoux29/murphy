import { describe, expect, it } from 'vitest';
import {
  actionMarker,
  bearsMarker,
  ISSUE_FOOTER,
  issueBody,
  issueLabels,
  neutralized,
  withMarker,
  type IssueContent,
} from './issueText.js';

const ACTION_ID = '0b9f6f0e-3a51-4c49-9f0a-6d2f5a1e8c47';

/** The repository Murphy reports to: its own references stay links. */
const REPO = 'proprietaire/depot';

const CONTEXT = {
  appVersion: '0.4.0',
  platform: 'android 15',
  previousTools: ['web_search', 'read_page'],
  tools: [],
  date: '2026-12-04',
};

const BUG: IssueContent = {
  kind: 'bug',
  body: 'La liste des sources reste hors de l’écran.\nAttendu : elle défile jusqu’à être visible.',
  context: CONTEXT,
};

/** The full-width at sign, number sign and slash: visible, but never a mention nor a reference. */
const AT = '\uFF20';
const HASH = '\uFF03';
const SLASH = '\uFF0F';

describe('neutralized', () => {
  it.each([
    ['a mention', 'Vu avec @octocat hier.', `Vu avec ${AT}octocat hier.`],
    ['a team mention', 'Voir @org/equipe.', `Voir ${AT}org/equipe.`],
    ['a mention at the start', '@octocat regarde', `${AT}octocat regarde`],
    ['an escaped mention', 'Vu avec \\@octocat.', `Vu avec \\${AT}octocat.`],
    ['a mention between spaced backticks', 'Vu avec ` @octocat `.', `Vu avec \` ${AT}octocat \`.`],
    ['a mention after a backtick', 'a`@octocat', `a\`${AT}octocat`],
    ['inline code holding a mention', 'Lance `npm @octocat`.', `Lance \`npm ${AT}octocat\`.`],
    ['an e-mail address', 'Écris à nom@exemple.test.', `Écris à nom${AT}exemple.test.`],
    ['a scoped package', "import '@murphy/shared'", `import '${AT}murphy/shared'`],
    ['a decimal entity', '&#64;octocat', '&amp;#64;octocat'],
    ['a padded decimal entity', '&#0064;octocat', '&amp;#0064;octocat'],
    ['a hexadecimal entity', '&#x40;octocat', '&amp;#x40;octocat'],
    ['a capital hexadecimal entity', '&#X40;octocat', '&amp;#X40;octocat'],
    ['a numeric entity without semicolon', '&#64octocat', '&amp;#64octocat'],
    ['a named entity', '&commat;octocat', '&amp;commat;octocat'],
    ['fixes #12', 'Ça fixes #12 aussi.', `Ça fixes ${HASH}12 aussi.`],
    ['Closes #3', 'Closes #3', `Closes ${HASH}3`],
    ['resolved: #4', 'resolved: #4', `resolved: ${HASH}4`],
    ['fix another repository', 'fix proprietaire/depot#7', `fix proprietaire/depot${HASH}7`],
    ['fix GH-8', 'fix GH-8', 'fix GH\uFF0D8'],
    [
      'close an issue by its address',
      'close https://github.com/proprietaire/depot/issues/9',
      `close https://github.com/proprietaire/depot/issues${SLASH}9`,
    ],
    ['a reference to another repository', 'voir autre/depot#12', 'voir autre/depot\uFF0312'],
    [
      'the address of an issue of another repository',
      'voir https://github.com/autre/depot/issues/5',
      'voir https://github.com/autre/depot/issues\uFF0F5',
    ],
    [
      'the address of a pull request of another repository, without scheme',
      'voir www.github.com/autre/depot/pull/6',
      'voir www.github.com/autre/depot/pull\uFF0F6',
    ],
  ])('neutralizes %s', (_, text, expected) => {
    expect(neutralized(text, REPO)).toBe(expected);
  });

  it.each([
    ['a plain issue number', "C'est comme #12."],
    ['a keyword without number', 'Il faut fix le bouton.'],
    ['a word ending like a keyword', 'prefixes #12'],
    ['an ampersand', 'R&D & co'],
    ['backticks', 'Lance `pnpm check`.'],
    ['a reference to its own repository', 'voir proprietaire/depot#12'],
    ['a reference to its own repository, in other case', 'voir Proprietaire/Depot#12'],
    ['the address of one of its own issues', 'voir https://github.com/proprietaire/depot/issues/5'],
  ])('leaves %s alone', (_, text) => {
    expect(neutralized(text, REPO)).toBe(text);
  });

  it('adds no invisible character, and no backtick', () => {
    const text = neutralized('@octocat fixes #12', REPO);
    expect(text).toBe(`${AT}octocat fixes ${HASH}12`);
    expect(text).not.toMatch(/[\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF`]/);
  });
});

describe('issueBody', () => {
  it('splits a bug into what happens and what was expected, then the context and the footer', () => {
    expect(issueBody(BUG, REPO)).toBe(
      [
        '## Ce qui se passe',
        '',
        'La liste des sources reste hors de l’écran.',
        '',
        '## Ce qui était attendu',
        '',
        'Elle défile jusqu’à être visible.',
        '',
        '## Contexte',
        '',
        "- Version de l'appli : 0.4.0",
        '- Système : android 15',
        '- Outils de la réponse précédente : `web_search`, `read_page`',
        '- Date : 2026-12-04',
        '',
        ISSUE_FOOTER,
      ].join('\n'),
    );
    expect(ISSUE_FOOTER).toBe(
      "Créée par Murphy depuis l'appli, à discuter avant toute réalisation.",
    );
  });

  it('reads « Attendu : » after a sentence on the same line too', () => {
    const body = issueBody(
      { ...BUG, body: 'Le bouton reste gris. attendu: il devient blanc.' },
      REPO,
    );
    expect(body).toContain('## Ce qui se passe\n\nLe bouton reste gris.\n\n');
    expect(body).toContain('## Ce qui était attendu\n\nIl devient blanc.\n\n');
  });

  it('never splits on « attendu » inside a sentence', () => {
    const body = issueBody({ ...BUG, body: 'Le résultat attendu : rien ne bouge.' }, REPO);
    expect(body).toContain('## Ce qui se passe\n\nLe résultat attendu : rien ne bouge.\n\n');
    expect(body).toContain('## Ce qui était attendu\n\nNon précisé.\n\n');
  });

  it('says what was expected is not given, rather than make it up', () => {
    const body = issueBody({ ...BUG, body: 'Le bouton reste gris.' }, REPO);
    expect(body).toContain('## Ce qui était attendu\n\nNon précisé.\n\n');
  });

  it('puts an idea in one section', () => {
    const body = issueBody(
      { kind: 'feature', body: 'Un rappel le matin.', context: CONTEXT },
      REPO,
    );
    expect(body.startsWith("## L'idée\n\nUn rappel le matin.\n\n## Contexte\n\n")).toBe(true);
    expect(body).not.toContain('Ce qui se passe');
  });

  it('says the version and the system are unknown when the app gave none, and when no tool ran', () => {
    const body = issueBody(
      {
        ...BUG,
        context: { previousTools: [], tools: [], date: '2026-12-04' },
      },
      REPO,
    );
    expect(body).toContain(
      [
        "- Version de l'appli inconnue",
        '- Système inconnu',
        '- Outils de la réponse précédente : aucun',
        '- Date : 2026-12-04',
      ].join('\n'),
    );
  });

  it('adds the tools of the reply under way, when it used some', () => {
    const body = issueBody({ ...BUG, context: { ...CONTEXT, tools: ['datetime'] } }, REPO);
    expect(body).toContain(
      [
        '- Outils de la réponse précédente : `web_search`, `read_page`',
        '- Outils de cette réponse : `datetime`',
        '- Date : 2026-12-04',
      ].join('\n'),
    );
  });

  it('neutralizes the whole text, the context included', () => {
    const body = issueBody(
      {
        kind: 'feature',
        body: 'Demander à @octocat, ça fixes #12.',
        context: { ...CONTEXT, platform: 'android @15' },
      },
      REPO,
    );
    expect(body).toContain(`Demander à ${AT}octocat, ça fixes ${HASH}12.`);
    expect(body).toContain(`- Système : android ${AT}15`);
    expect(body).not.toContain('@');
  });
});

describe('issueLabels', () => {
  it.each([
    ['bug', undefined, ['bug', 'à discuter']],
    ['feature', undefined, ['feature', 'à discuter']],
    ['bug', 'mobile', ['bug', 'à discuter', 'mobile']],
    ['feature', 'server', ['feature', 'à discuter', 'serveur']],
    ['bug', 'shared', ['bug', 'à discuter', 'shared']],
  ] as const)('labels a %s of %s', (kind, scope, labels) => {
    expect(issueLabels(kind, scope)).toEqual(labels);
  });
});

describe('the marker of an action', () => {
  it('is a hidden comment, at the end of the text', () => {
    expect(actionMarker(ACTION_ID)).toBe(`<!-- murphy-action: ${ACTION_ID} -->`);
    expect(withMarker('Texte.', ACTION_ID)).toBe(`Texte.\n\n<!-- murphy-action: ${ACTION_ID} -->`);
  });

  it('is found at the end of a text only', () => {
    const marked = withMarker('Texte.', ACTION_ID);
    expect(bearsMarker(marked, ACTION_ID)).toBe(true);
    expect(bearsMarker(`${marked}\r\n`, ACTION_ID)).toBe(true);
    expect(bearsMarker(`${marked}\n\nAutre chose.`, ACTION_ID)).toBe(false);
    expect(bearsMarker(withMarker('Texte.', 'autre'), ACTION_ID)).toBe(false);
    expect(bearsMarker(null, ACTION_ID)).toBe(false);
  });
});
