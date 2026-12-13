import { describe, expect, it } from 'vitest';
import { fakeEverkineticFile } from '../../test/fakeEverkinetic.js';
import {
  EVERKINETIC_LICENSE,
  ImportError,
  buildCatalog,
  exerciseIdFor,
  exerciseTranslationsSchema,
  isSafeSvg,
  type ExerciseTranslations,
} from './everkinetic';

function upstream(): unknown[] {
  return JSON.parse(fakeEverkineticFile('dist/exercises.json').toString('utf8')) as unknown[];
}

const translations: ExerciseTranslations = {
  license: 'CC BY-SA 4.0',
  muscles: {
    'pectoralis major': 'pectoraux',
    'triceps brachii': 'triceps',
    quadriceps: 'quadriceps',
    'glutaeus maximus': 'fessiers',
  },
  equipment: { barbell: 'barre', 'flat bench': 'banc plat' },
  exercises: {
    'bench-press': {
      name: 'Développé couché à la barre',
      steps: ['Allonge-toi sur un banc plat.', 'Descends la barre jusqu’à la poitrine.'],
      mistakes: ['Faire rebondir la barre sur la poitrine.'],
    },
    'barbell-squat': {
      name: 'Squat à la barre',
      steps: ['Place la barre sur tes épaules.', 'Descends.'],
      mistakes: [],
      startDrawing: 'tension',
    },
  },
};

function catalog() {
  return buildCatalog(upstream(), translations);
}

function refusal(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    if (error instanceof ImportError) return error.message;
    throw error;
  }
  throw new Error('Not refused.');
}

describe('exerciseIdFor', () => {
  it('derives a stable UUID (version 5) from the slug', () => {
    expect(exerciseIdFor('bench-press')).toBe('4d6bbc5b-8835-5380-a648-b0a9953b2047');
    expect(exerciseIdFor('bench-press')).toBe(exerciseIdFor('bench-press'));
    expect(exerciseIdFor('barbell-squat')).not.toBe(exerciseIdFor('bench-press'));
  });
});

describe('buildCatalog', () => {
  it('keeps the first entry of a slug given twice', () => {
    const { entries } = catalog();
    expect(entries.map((entry) => entry.exercise.slug)).toEqual([
      'bench-press',
      'barbell-squat',
      'seated-curl',
    ]);
    expect(entries[0]?.english?.name).toBe('Bench Press');
  });

  it('takes the French texts, muscles and equipment of a translated entry', () => {
    const [bench] = catalog().entries;
    expect(bench).toEqual({
      exercise: {
        id: exerciseIdFor('bench-press'),
        slug: 'bench-press',
        name: 'Développé couché à la barre',
        translated: true,
        primaryMuscles: ['pectoraux'],
        secondaryMuscles: ['triceps'],
        equipment: ['barre', 'banc plat'],
        level: null,
        source: 'everkinetic',
        steps: ['Allonge-toi sur un banc plat.', 'Descends la barre jusqu’à la poitrine.'],
        mistakes: ['Faire rebondir la barre sur la poitrine.'],
        images: { start: 'exercises/bench-press-start.svg', end: 'exercises/bench-press-end.svg' },
        license: EVERKINETIC_LICENSE,
      },
      english: {
        name: 'Bench Press',
        primaryMuscles: ['pectoralis major'],
        secondaryMuscles: ['triceps brachii'],
        equipment: ['barbell', 'flat bench'],
      },
    });
  });

  it('keeps the English of an entry without translation, marked, its markup removed', () => {
    const curl = catalog().entries[2]?.exercise;
    expect(curl).toMatchObject({
      name: 'Seated Curl',
      translated: false,
      steps: ['Sit on a bench.', 'Curl the dumbbell & squeeze.'],
      mistakes: [],
      // The untranslated terms stay English, lowercased, each one once.
      primaryMuscles: ['biceps brachii', 'forearm'],
      equipment: ['dumbbell', 'dumbbells'],
    });
  });

  it('gives no drawing to an entry with one drawing or none', () => {
    const curl = catalog().entries[2]?.exercise;
    expect(curl?.images).toBeNull();
  });

  it('maps the relaxation drawing to the start by default, the tension one when told', () => {
    const { drawings } = catalog();
    expect(drawings).toEqual([
      { source: 'dist/svg/0001-relaxation.svg', target: 'exercises/bench-press-start.svg' },
      { source: 'dist/svg/0001-tension.svg', target: 'exercises/bench-press-end.svg' },
      { source: 'dist/svg/0002-tension.svg', target: 'exercises/barbell-squat-start.svg' },
      { source: 'dist/svg/0002-relaxation.svg', target: 'exercises/barbell-squat-end.svg' },
    ]);
  });

  it('refuses a drawing path that climbs out or names another exercise', () => {
    for (const svg of [
      ['svg/../../0001-relaxation.svg', 'svg/0001-tension.svg'],
      ['svg/0002-relaxation.svg', 'svg/0002-tension.svg'],
      ['svg/0001-relaxation.svg', 'svg/0001-relaxation.svg'],
      ['/etc/0001-relaxation.svg', 'svg/0001-tension.svg'],
    ]) {
      const entries = upstream();
      entries[0] = { ...(entries[0] as object), svg };
      expect(refusal(() => buildCatalog(entries, translations))).toBe(
        'Everkinetic : chemin de dessin inattendu pour bench-press.',
      );
    }
  });

  it('refuses data that are not the catalog of Everkinetic', () => {
    expect(refusal(() => buildCatalog({ exercises: [] }, translations))).toBe(
      "Everkinetic : le fichier des exercices n'a pas la forme attendue.",
    );
    const entries = upstream();
    entries[1] = { ...(entries[1] as object), name: '../squat' };
    expect(refusal(() => buildCatalog(entries, translations))).toBe(
      "Everkinetic : le fichier des exercices n'a pas la forme attendue.",
    );
  });

  it('refuses an entry the shared schema refuses', () => {
    const long = {
      ...translations,
      exercises: {
        'bench-press': { name: 'x'.repeat(121), steps: ['Une étape.'], mistakes: [] },
      },
    };
    expect(refusal(() => buildCatalog(upstream(), long))).toBe(
      "Everkinetic : l'exercice bench-press est invalide.",
    );
  });
});

describe('exerciseTranslationsSchema', () => {
  it('refuses a step on several lines and an unknown drawing', () => {
    const entry = { name: 'Squat', steps: ['Une\nétape.'], mistakes: [] };
    const base = { license: 'CC BY-SA 4.0', muscles: {}, equipment: {} };
    expect(
      exerciseTranslationsSchema.safeParse({ ...base, exercises: { squat: entry } }).success,
    ).toBe(false);
    const drawing = { ...entry, steps: ['Une étape.'], startDrawing: 'middle' };
    expect(
      exerciseTranslationsSchema.safeParse({ ...base, exercises: { squat: drawing } }).success,
    ).toBe(false);
  });
});

describe('isSafeSvg', () => {
  const svg = (body: string) => Buffer.from(body);

  it('accepts a plain drawing, after a declaration if any', () => {
    expect(isSafeSvg(svg('<svg viewBox="0 0 1 1"><path d="M0 0"/></svg>\n'))).toBe(true);
    expect(isSafeSvg(svg('<?xml version="1.0"?>\n<svg><g/></svg>'))).toBe(true);
  });

  it('accepts the elements of a plain drawing, and a use pointing inside the drawing', () => {
    const body = [
      '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">',
      '<title>Squat</title><desc>Start</desc>',
      '<defs><linearGradient id="l"><stop offset="0"/></linearGradient>',
      '<radialGradient id="r"><stop offset="1"/></radialGradient>',
      '<clipPath id="c"><rect width="1" height="1"/></clipPath>',
      '<path id="p" d="M0 0"/></defs>',
      '<style>path { stroke: #000; }</style>',
      '<g><circle r="1"/><ellipse rx="1" ry="1"/><line x2="1"/>',
      '<polyline points="0 0 1 1"/><polygon points="0 0 1 1 1 0"/></g>',
      '<use href="#p"/><use xlink:href="#p"/>',
      '</svg>',
    ].join('');
    expect(isSafeSvg(svg(body))).toBe(true);
  });

  it('refuses every element outside the plain ones, whatever its prefix or its case', () => {
    for (const body of [
      '<svg><s:script xmlns:s="http://www.w3.org/2000/svg">alert(1)</s:script></svg>',
      '<svg><s:foreignObject><h:iframe src="https://example.org"/></s:foreignObject></svg>',
      '<svg><s:foreignObject><h:img src="https://example.org/x.png"/></s:foreignObject></svg>',
      '<svg><SCRIPT>alert(1)</SCRIPT></svg>',
      '<svg><s:path d="M0 0"/></svg>',
      '<svg><text>x</text></svg>',
      '<svg><animate attributeName="href" to="javascript:alert(1)"/></svg>',
      '<svg><set attributeName="x" to="1"/></svg>',
      '<svg><use href="https://example.org/x.svg#p"/></svg>',
      '<svg><use xlink:href="data:image/svg+xml,x"/></svg>',
      '<svg><use/></svg>',
    ]) {
      expect(isSafeSvg(svg(body)), body).toBe(false);
    }
  });

  it('refuses a name hidden behind a character that is no separator for XML', () => {
    for (const sep of ['\uFEFF', '\u1680', '\u00A0', '\u2028']) {
      for (const element of ['script', 'foreignObject', 'iframe']) {
        const body = `<svg><g${sep}:${element} xmlns:g${sep}="http://www.w3.org/2000/svg">alert(1)</g${sep}:${element}></svg>`;
        expect(isSafeSvg(svg(body)), JSON.stringify(body)).toBe(false);
      }
    }
  });

  it('refuses any character outside printable ASCII, and the controls but tab and line breaks', () => {
    expect(isSafeSvg(svg('<svg><title>Départ</title></svg>'))).toBe(false);
    expect(isSafeSvg(svg('<svg><path d="M0 0"/>\u0000</svg>'))).toBe(false);
    expect(
      isSafeSvg(
        svg('<svg><style>path { fill: ur\u001b(Bl(https://example.org/x); }</style></svg>'),
      ),
    ).toBe(false);
    expect(isSafeSvg(svg('<svg>\t<g/>\r\n</svg>\n'))).toBe(true);
  });

  it('accepts only an XML declaration in UTF-8, and no other processing instruction', () => {
    expect(isSafeSvg(svg('<?xml version="1.0" encoding="UTF-8"?>\n<svg><g/></svg>'))).toBe(true);
    expect(isSafeSvg(svg('<?xml version="1.0" encoding="utf-8"?>\n<svg><g/></svg>'))).toBe(true);
    for (const body of [
      '<?xml-stylesheet type="text/xsl" href="https://example.org/x.xsl"?>\n<svg><g/></svg>',
      '<?xml version="1.0" encoding="ISO-2022-JP"?>\n<svg><g/></svg>',
      "<?xml version='1.0' encoding='Shift_JIS'?><svg><g/></svg>",
      '<?xmlfoo?><svg><g/></svg>',
      '<?xml version="1.0"?><?xml-stylesheet href="x.css"?><svg><g/></svg>',
      '<svg><?xml-stylesheet href="x.css"?><g/></svg>',
    ]) {
      expect(isSafeSvg(svg(body)), body).toBe(false);
    }
  });

  it('refuses the escapes that would hide a reference to the outside', () => {
    for (const body of [
      '<svg><style>path { fill: \\75 rl(https://example.org/x); }</style></svg>',
      '<svg><path style="fill:u&#114;l(https://example.org/x)"/></svg>',
      '<svg><style>@\\69 mport "https://example.org/x.css";</style></svg>',
      '<svg><style>path { fill: image-set("https://example.org/x.png" 1x); }</style></svg>',
      '<svg><path src="https://example.org/x"/></svg>',
      '<svg><style><![CDATA[@import "https://example.org/x.css";]]></style></svg>',
    ]) {
      expect(isSafeSvg(svg(body)), body).toBe(false);
    }
  });

  it('refuses what is not a drawing, or what could run or fetch something', () => {
    for (const body of [
      '<html><svg></svg></html>',
      '<svg><script>alert(1)</script></svg>',
      '<svg onload="alert(1)"></svg>',
      '<svg><a href="https://example.org">x</a></svg>',
      '<svg><image xlink:href="data:image/png;base64,AAAA"/></svg>',
      '<svg><foreignObject><p>x</p></foreignObject></svg>',
      '<!DOCTYPE svg [<!ENTITY x "y">]><svg>&x;</svg>',
      '<svg><path style="fill:url(https://example.org/x)"/></svg>',
      '<svg><g/>',
      '<svgx></svgx>',
    ]) {
      expect(isSafeSvg(svg(body)), body).toBe(false);
    }
    expect(isSafeSvg(Buffer.from([0x3c, 0x73, 0x76, 0x67, 0xff, 0x3e]))).toBe(false);
  });
});
