import { actionContent } from '../../src/format/actionCard';
import {
  MAX_ARG_ROWS,
  MAX_LIST_ITEMS,
  MAX_RAW_LENGTH,
  MAX_SHOWN_TEXT,
  mcpActionCard,
  mcpArgRows,
  mcpRawJson,
  plainServiceText,
  type McpArgValue,
} from '../../src/format/mcpCard';
import { mcpAction, mcpCard, NOTE_BODY, taskUpdateCard } from '../mcpFixtures';

/** The rows of the arguments of a card holding `args`, without titles. */
function rowsOf(args: Record<string, unknown>, titles: Record<string, string> = {}) {
  return mcpArgRows(mcpCard({ args: args as never, titles }));
}

function valueOf(args: Record<string, unknown>): McpArgValue | undefined {
  return rowsOf(args).rows[0]?.value;
}

/** How many levels a value draws: a text is one. */
function levels(value: McpArgValue | undefined): number {
  if (value === undefined || value.kind === 'text' || value.kind === 'chips') return 1;
  const inner = value.kind === 'bullets' ? value.items : value.rows.map((row) => row.value);
  return 1 + Math.max(0, ...inner.map(levels));
}

describe('mcpActionCard', () => {
  it('la carte d’un outil d’un service, ou rien pour une autre action', () => {
    expect(mcpActionCard(mcpAction())).toEqual(mcpCard());
    const proposal = { ...mcpAction().proposal };
    delete proposal.mcp;
    expect(mcpActionCard({ ...mcpAction(), proposal })).toBeNull();
  });
});

describe('arguments lisibles (maquette, partie 5)', () => {
  it('clé : valeur, dans l’ordre ; oui/non ; pastilles pour une liste courte', () => {
    const { rows, more } = mcpArgRows(mcpCard());

    expect(more).toBe(0);
    expect(rows.map(({ label }) => label)).toEqual(['title', 'body', 'tags', 'pinned']);
    expect(rows[0]?.value).toEqual({ kind: 'text', text: 'Révision du vélo', long: false });
    expect(rows[1]?.value).toEqual({ kind: 'text', text: NOTE_BODY, long: true });
    expect(rows[2]?.value).toEqual({ kind: 'chips', items: ['vélo', 'entretien'] });
    expect(rows[3]?.value).toEqual({ kind: 'text', text: 'non', long: false });
    expect(valueOf({ notify: true })).toEqual({ kind: 'text', text: 'oui', long: false });
  });

  it('se lit d’un bloc : « tags : vélo, entretien »', () => {
    const { rows } = mcpArgRows(mcpCard());

    expect(rows.map(({ spoken }) => spoken)).toEqual([
      'title : Révision du vélo',
      `body : ${NOTE_BODY}`,
      'tags : vélo, entretien',
      'pinned : non',
    ]);
  });

  it('le titre du schéma à la place de la clé, s’il y en a un', () => {
    const { rows } = rowsOf({ title: 'a', body: 'b' }, { title: 'Titre de la note' });

    expect(rows[0]).toMatchObject({ key: 'title', label: 'Titre de la note', titled: true });
    expect(rows[1]).toMatchObject({ key: 'body', label: 'body', titled: false });
  });

  it('ne prend pour titre que ceux de la carte, jamais ce qu’hérite un objet', () => {
    const { rows } = rowsOf({ constructor: 'x', toString: 'y' });

    expect(rows.map(({ label }) => label)).toEqual(['constructor', 'toString']);
  });

  it('les nombres et les dates restent tels qu’ils partent', () => {
    expect(valueOf({ n: 1.5e21 })).toEqual({ kind: 'text', text: '1.5e+21', long: false });
    expect(valueOf({ n: -0.25 })).toEqual({ kind: 'text', text: '-0.25', long: false });
    expect(valueOf({ due: '2027-02-28' })).toEqual({
      kind: 'text',
      text: '2027-02-28',
      long: false,
    });
  });

  it('les valeurs vides se disent', () => {
    expect(valueOf({ a: null })).toEqual({ kind: 'text', text: '(vide)', long: false });
    expect(valueOf({ a: '' })).toEqual({ kind: 'text', text: '(texte vide)', long: false });
    expect(valueOf({ a: [] })).toEqual({ kind: 'text', text: '(liste vide)', long: false });
    expect(valueOf({ a: {} })).toEqual({ kind: 'text', text: '(objet vide)', long: false });
  });

  it('un texte de plus de 3 lignes est replié', () => {
    expect(valueOf({ a: 'un\ndeux\ntrois' })).toMatchObject({ long: false });
    expect(valueOf({ a: 'un\ndeux\ntrois\nquatre' })).toMatchObject({ long: true });
    expect(valueOf({ a: 'a'.repeat(100) })).toMatchObject({ long: false });
    expect(valueOf({ a: 'a'.repeat(101) })).toMatchObject({ long: true });
  });

  it('une liste longue, ou de textes longs : une puce par ligne', () => {
    expect(valueOf({ a: ['un', 'deux', 'trois', 'quatre', 'cinq'] })).toMatchObject({
      kind: 'chips',
    });
    expect(valueOf({ a: ['un', 'deux', 'trois', 'quatre', 'cinq', 'six'] })).toEqual({
      kind: 'bullets',
      items: ['un', 'deux', 'trois', 'quatre', 'cinq', 'six'].map((text) => ({
        kind: 'text',
        text,
        long: false,
      })),
      more: 0,
    });
    expect(valueOf({ a: ['une étiquette bien trop longue'] })).toMatchObject({ kind: 'bullets' });
    expect(valueOf({ a: [true, 3] })).toEqual({ kind: 'chips', items: ['oui', '3'] });
    expect(valueOf({ a: [{ b: 1 }] })).toMatchObject({ kind: 'bullets' });
  });

  it('un objet dans un objet : ses clés en retrait (maquette, « Des arguments plus riches »)', () => {
    const { rows } = mcpArgRows(taskUpdateCard());

    expect(rows.map(({ label }) => label)).toEqual(['id', 'changes', 'notify']);
    expect(rows[1]?.value).toEqual({
      kind: 'object',
      rows: [
        {
          key: 'due',
          label: 'due',
          titled: false,
          value: { kind: 'text', text: '2027-02-28', long: false },
          spoken: 'due : 2027-02-28',
        },
        {
          key: 'checklist',
          label: 'checklist',
          titled: false,
          value: { kind: 'chips', items: ['chaîne', 'plaquettes', 'pneu arrière'] },
          spoken: 'checklist : chaîne, plaquettes, pneu arrière',
        },
      ],
      more: 0,
    });
    expect(rows[1]?.spoken).toBe('changes');
    expect(rows[2]?.value).toEqual({ kind: 'text', text: 'oui', long: false });
  });

  it('borne ce qu’elle dessine : lignes, puces et profondeur', () => {
    const many = Object.fromEntries(
      Array.from({ length: MAX_ARG_ROWS + 7 }, (_, i) => [`k${String(i)}`, i]),
    );
    expect(rowsOf(many)).toMatchObject({ more: 7 });
    expect(rowsOf(many).rows).toHaveLength(MAX_ARG_ROWS);

    const list = Array.from({ length: MAX_LIST_ITEMS + 3 }, (_, i) => `élément ${String(i)}`);
    const bullets = valueOf({ list });
    expect(bullets).toMatchObject({ kind: 'bullets', more: 3 });
    expect(bullets?.kind === 'bullets' && bullets.items).toHaveLength(MAX_LIST_ITEMS);

    // Très profond : au-delà de 3 niveaux, la suite en JSON, sur une ligne.
    const deep = { a: { b: { c: { d: { e: 1 } } } } };
    const a = valueOf(deep);
    const b = a?.kind === 'object' ? a.rows[0]?.value : undefined;
    const c = b?.kind === 'object' ? b.rows[0]?.value : undefined;
    expect(c).toEqual({ kind: 'text', text: '{"d":{"e":1}}', long: false });
  });

  it('un texte démesuré est coupé à l’affichage ; « Voir tel quel » aussi, en le disant', () => {
    const huge = 'x'.repeat(100_000);
    const value = valueOf({ huge });

    expect(value?.kind === 'text' && Array.from(value.text).length).toBeLessThanOrEqual(
      MAX_SHOWN_TEXT + 40,
    );
    expect(value).toMatchObject({ long: true });
    expect(value?.kind === 'text' && value.text.endsWith('… (coupé)')).toBe(true);
    const raw = mcpRawJson({ huge });
    expect(raw.length).toBeLessThanOrEqual(MAX_RAW_LENGTH + 40);
    expect(raw).toMatch(/… \(coupé\)$/u);
  });

  it('une imbrication pathologique ne bloque rien', () => {
    let nested: unknown = 'fond';
    for (let i = 0; i < 3000; i += 1) nested = [nested];

    const { rows } = rowsOf({ nested });
    const raw = mcpRawJson({ nested } as never);

    // Mesuré sans chrono : au plus trois niveaux dessinés, le reste en JSON sur une ligne.
    expect(rows).toHaveLength(1);
    expect(levels(rows[0]?.value)).toBeLessThanOrEqual(3);
    expect(raw).toBe(JSON.stringify({ nested }));
  });
});

describe('Voir tel quel', () => {
  it('le JSON exact, indenté', () => {
    expect(mcpRawJson(taskUpdateCard().args)).toBe(
      [
        '{',
        '  "id": "t-4821",',
        '  "changes": {',
        '    "due": "2027-02-28",',
        '    "checklist": [',
        '      "chaîne",',
        '      "plaquettes",',
        '      "pneu arrière"',
        '    ]',
        '  },',
        '  "notify": true',
        '}',
      ].join('\n'),
    );
  });

  it('écrit aussi DEL et les contrôles C1 en \\u (#493)', () => {
    const args = { title: 'a\u007Fb\u0085c\u009Fd' };
    const raw = mcpRawJson(args);

    expect(raw).toContain('a\\u007fb\\u0085c\\u009fd');
    expect(JSON.parse(raw)).toEqual(args);
  });

  it('coupe à 20 000 caractères sans casser un émoji en deux (#493)', () => {
    // `{\n  "t": "` fait 10 caractères : le premier émoji tombe à cheval sur la coupure.
    const args = { t: `${'x'.repeat(MAX_RAW_LENGTH - 11)}🚲🚲` };
    const raw = mcpRawJson(args);

    expect(raw).toMatch(/x… \(coupé\)$/u);
    expect(raw).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/u);
  });

  it('écrit les caractères invisibles en \\u, sans changer ce qui part', () => {
    const args = { title: 'abc\u202Edef\u200B' };
    const raw = mcpRawJson(args);

    expect(raw).toContain('abc\\u202edef\\u200b');
    expect(JSON.parse(raw)).toEqual(args);
  });
});

describe('plainServiceText', () => {
  it('rend visibles les caractères qui retournent ou cachent le texte', () => {
    expect(plainServiceText('note\u202Egpj.exe')).toBe('note\uFFFDgpj.exe');
    expect(plainServiceText('a\u0007b\u2066c')).toBe('a\uFFFDb\uFFFDc');
  });

  it('garde les retours à la ligne, les tabulations et les émojis composés', () => {
    expect(plainServiceText('un\ndeux\tTrois 👨‍👩‍👧')).toBe('un\ndeux\tTrois 👨‍👩‍👧');
  });

  it('s’applique aux arguments affichés', () => {
    expect(valueOf({ a: 'x\u202Ey' })).toMatchObject({ text: 'x\uFFFDy' });
    expect(rowsOf({ 'k\u202E': 1 }).rows[0]?.label).toBe('k\uFFFD');
  });
});

describe('contenu de la carte (actionContent)', () => {
  it('en attente : « Utiliser un outil de Notes de test », Valider, pas de modification', () => {
    const content = actionContent(mcpAction());

    expect(content).toMatchObject({
      heading: 'Utiliser un outil de Notes de test',
      headerLabel: 'Utiliser un outil de Notes de test : note_create',
      confirmLabel: 'Valider',
      runningText: 'Notes de test travaille…',
      editable: false,
      notice: null,
      line: null,
      final: true,
    });
  });

  it('fait : la ligne « Fait · note_create · Révision du vélo »', () => {
    const content = actionContent(
      mcpAction(mcpCard(), { state: 'done', result: { label: 'Révision du vélo' } }),
    );

    expect(content.line).toEqual({
      mark: 'done',
      lead: 'Fait',
      label: 'Fait : note_create · Révision du vélo. Ouvrir le détail',
    });
    expect(content.lineTitle).toBe('note_create · Révision du vélo');
    expect(content.lineStruck).toBe(false);
    expect(content.announcement).toBe('Fait : note_create · Révision du vélo');
    expect(content.heading).toBe('Fait · Notes de test');
  });

  it('sans résumé, la ligne ne nomme que l’outil', () => {
    const card = mcpCard();
    delete card.summary;
    expect(actionContent(mcpAction(card, { state: 'done' })).lineTitle).toBe('note_create');
  });

  it('annulée : « Annulé · note_create · Révision du vélo », le titre non barré', () => {
    const content = actionContent(mcpAction(mcpCard(), { state: 'cancelled' }));

    expect(content.line).toMatchObject({ mark: 'cancelled', lead: 'Annulé' });
    expect(content.lineStruck).toBe(false);
    expect(content.announcement).toBe('Annulé');
    expect(content.heading).toBe('Annulé · Notes de test');
    expect(content.cancelledText).toBe('Annulé : rien n’est parti vers Notes de test.');
  });

  it('en échec : « Échec · note_create · … », jamais « Réessayer » (final)', () => {
    const content = actionContent(
      mcpAction(mcpCard(), {
        state: 'failed',
        failure: 'refused',
        serviceError: 'Étiquette inconnue : entretien',
      }),
    );

    expect(content.line).toMatchObject({ mark: 'failed', lead: 'Échec' });
    expect(content.lineTitle).toBe('note_create · Révision du vélo');
    expect(content.heading).toBe('Échec · Notes de test');
    expect(content.final).toBe(true);
    expect(content.failedText).toBe(
      'Notes de test a répondu par une erreur : « Étiquette inconnue : entretien ».',
    );
    expect(content.announcement).toBe(
      'Échec : Notes de test a répondu par une erreur : « Étiquette inconnue : entretien ».',
    );
  });

  it.each([
    // Pas de réponse, pas à temps, trop grosse ou illisible : le même motif côté serveur.
    ['outage', 'Notes de test n’a pas répondu à temps, ou pas comme attendu.'],
    [
      'disconnected',
      'Notes de test refuse l’accès de Murphy : vérifie sa clé dans Réglages › Services.',
    ],
    ['gone', 'Cet outil, ou Notes de test, n’est plus disponible.'],
    ['refused', 'Notes de test a répondu par une erreur.'],
    [undefined, 'Notes de test a répondu par une erreur.'],
    // Jamais pour l'appel d'un service (rien à revoir) : un texte qui n'invente pas d'erreur.
    ['changed', 'L’action n’a pas abouti.'],
  ] as const)('échec %s sans erreur du service : « %s »', (failure, text) => {
    const action = mcpAction(mcpCard(), {
      state: 'failed',
      ...(failure !== undefined && { failure }),
    });
    expect(actionContent(action).failedText).toBe(text);
  });

  it('l’erreur du service gagne sur le motif, même pour un délai', () => {
    const action = mcpAction(mcpCard(), {
      state: 'failed',
      failure: 'outage',
      serviceError: 'Trop de requêtes',
    });
    expect(actionContent(action).failedText).toBe(
      'Notes de test a répondu par une erreur : « Trop de requêtes ».',
    );
  });

  it('les textes du service sont rendus visibles avant d’être montrés', () => {
    const action = mcpAction(mcpCard({ service: 'Notes\u202E', tool: 'x\u2066' }), {
      state: 'failed',
      serviceError: 'a\u202Eb',
    });
    const content = actionContent(action);

    expect(content.heading).toBe('Échec · Notes\uFFFD');
    expect(content.lineTitle).toBe('x\uFFFD · Révision du vélo');
    expect(content.failedText).toContain('« a\uFFFDb »');
  });
});
