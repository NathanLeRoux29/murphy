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

const CONTEXT = {
  appVersion: '0.4.0',
  platform: 'android 15',
  tools: ['web_search', 'read_page'],
  date: '2026-12-04',
};

const BUG: IssueContent = {
  kind: 'bug',
  body: 'La liste des sources reste hors de l’écran.\nAttendu : elle défile jusqu’à être visible.',
  context: CONTEXT,
};

describe('neutralized', () => {
  it.each([
    ['a mention', 'Vu avec @octocat hier.', 'Vu avec `@octocat` hier.'],
    ['a team mention', 'Voir @org/equipe.', 'Voir `@org/equipe`.'],
    ['a mention at the start', '@octocat regarde', '`@octocat` regarde'],
    ['fixes #12', 'Ça fixes #12 aussi.', 'Ça `fixes #12` aussi.'],
    ['Closes #3', 'Closes #3', '`Closes #3`'],
    ['resolved: #4', 'resolved: #4', '`resolved: #4`'],
    ['fix another repository', 'fix proprietaire/depot#7', '`fix proprietaire/depot#7`'],
    [
      'close an issue by its address',
      'close https://github.com/proprietaire/depot/issues/9',
      '`close https://github.com/proprietaire/depot/issues/9`',
    ],
  ])('quotes %s', (_, text, expected) => {
    expect(neutralized(text)).toBe(expected);
  });

  it.each([
    ['an e-mail address', 'Écris à nom@exemple.test.'],
    ['a plain issue number', "C'est comme #12."],
    ['a keyword without number', 'Il faut fix le bouton.'],
    ['a word ending like a keyword', 'prefixes #12'],
  ])('leaves %s alone', (_, text) => {
    expect(neutralized(text)).toBe(text);
  });

  it('adds no invisible character', () => {
    expect(neutralized('@octocat fixes #12')).toMatch(/^[\x20-\x7e]+$/);
  });
});

describe('issueBody', () => {
  it('splits a bug into what happens and what was expected, then the context and the footer', () => {
    expect(issueBody(BUG)).toBe(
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
        '- Outils utilisés dans la réponse : `web_search`, `read_page`',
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
    const body = issueBody({ ...BUG, body: 'Le bouton reste gris. attendu: il devient blanc.' });
    expect(body).toContain('## Ce qui se passe\n\nLe bouton reste gris.\n\n');
    expect(body).toContain('## Ce qui était attendu\n\nIl devient blanc.\n\n');
  });

  it('never splits on « attendu » inside a sentence', () => {
    const body = issueBody({ ...BUG, body: 'Le résultat attendu : rien ne bouge.' });
    expect(body).toContain('## Ce qui se passe\n\nLe résultat attendu : rien ne bouge.\n\n');
    expect(body).toContain('## Ce qui était attendu\n\nNon précisé.\n\n');
  });

  it('says what was expected is not given, rather than make it up', () => {
    const body = issueBody({ ...BUG, body: 'Le bouton reste gris.' });
    expect(body).toContain('## Ce qui était attendu\n\nNon précisé.\n\n');
  });

  it('puts an idea in one section', () => {
    const body = issueBody({ kind: 'feature', body: 'Un rappel le matin.', context: CONTEXT });
    expect(body.startsWith("## L'idée\n\nUn rappel le matin.\n\n## Contexte\n\n")).toBe(true);
    expect(body).not.toContain('Ce qui se passe');
  });

  it('says the version and the system are unknown when the app gave none, and when no tool ran', () => {
    const body = issueBody({ ...BUG, context: { tools: [], date: '2026-12-04' } });
    expect(body).toContain(
      [
        "- Version de l'appli inconnue",
        '- Système inconnu',
        '- Outils utilisés dans la réponse : aucun',
        '- Date : 2026-12-04',
      ].join('\n'),
    );
  });

  it('neutralizes the whole text, the context included', () => {
    const body = issueBody({
      kind: 'feature',
      body: 'Demander à @octocat, ça fixes #12.',
      context: { ...CONTEXT, platform: 'android @15' },
    });
    expect(body).toContain('Demander à `@octocat`, ça `fixes #12`.');
    expect(body).toContain('- Système : android `@15`');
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
