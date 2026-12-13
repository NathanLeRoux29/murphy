import {
  cropViewBox,
  DEFAULT_FRAME_RATIO,
  frameRatio,
  pathBounds,
  prepareDrawing,
  type Bounds,
} from '../../src/format/exerciseDrawing';

const INK = '#EDEDED';

/** An Everkinetic drawing as the catalog serves it: a white sheet with holes, the figure in grey. */
const DRAWING =
  '<svg width="194pt" height="400" viewBox="0 0 194 300" xmlns="http://www.w3.org/2000/svg">' +
  '<g fill="#FFF"><path d="M0 0h194v300H0V0m50 50h20v20H50z"/></g>' +
  '<g fill="#333"><path d="M60 40h30v200H60z"/><path d="m100 100 l10 10 h-5"/></g>' +
  '</svg>';

describe('pathBounds', () => {
  it('suit les commandes absolues et relatives, lignes et déplacements', () => {
    expect(pathBounds('M10 20 L30 40 h5 v-50 H0 V100 z')).toEqual({
      minX: 0,
      minY: -10,
      maxX: 35,
      maxY: 100,
    });
  });

  it('lit les nombres collés des chemins minifiés', () => {
    // 98.98 125.9, puis c : (-4.53, 3.29), (-4.06, 9.68), (-2.48, 14.41), puis .5.5 = (0.5, 0.5).
    const bounds = pathBounds('M98.98 125.9c-4.53 3.29-4.06 9.68-2.48 14.41l.5.5');
    expect(bounds?.minX).toBeCloseTo(94.45);
    expect(bounds?.maxX).toBeCloseTo(98.98);
    expect(bounds?.minY).toBeCloseTo(125.9);
    expect(bounds?.maxY).toBeCloseTo(140.81);
  });

  it('répète la commande implicite : un M suivi de paires trace des lignes', () => {
    expect(pathBounds('m10 10 5 5 5 5')).toEqual({ minX: 10, minY: 10, maxX: 20, maxY: 20 });
  });

  it('compte les points de contrôle des courbes : la boîte ne rogne jamais une courbe', () => {
    // S reflète (20, -10) en (20, 10) ; T reflète (50, -20) autour de (60, 0) en (70, 20).
    expect(pathBounds('M0 0 C0 -10 20 -10 20 0 S40 10 40 0 Q50 -20 60 0 T80 0')).toEqual({
      minX: 0,
      minY: -20,
      maxX: 80,
      maxY: 20,
    });
  });

  it('lit les arcs, drapeaux collés compris, jusqu’à leur point d’arrivée', () => {
    expect(pathBounds('M0 0a5 5 0 0110 10A5 5 0 1 0 30 0')).toEqual({
      minX: 0,
      minY: 0,
      maxX: 30,
      maxY: 10,
    });
  });

  it('reprend au début du sous-chemin après un z', () => {
    expect(pathBounds('M10 10 h10 z l-5 -5')).toEqual({ minX: 5, minY: 5, maxX: 20, maxY: 10 });
  });

  it('ne rend rien pour un chemin vide ou illisible', () => {
    expect(pathBounds('')).toBeUndefined();
    expect(pathBounds('n’importe quoi')).toBeUndefined();
    // Des nombres sans commande pour les répéter, un nombre ou un drapeau qui manque.
    expect(pathBounds('10 10')).toBeUndefined();
    expect(pathBounds('M0 0z 5 5')).toBeUndefined();
    expect(pathBounds('M0 0 L5')).toBeUndefined();
    expect(pathBounds('M0 0 a5 5 0 2 1 3 3')).toBeUndefined();
  });
});

describe('prepareDrawing', () => {
  it('efface le fond blanc et passe le trait sombre à l’encre claire', () => {
    const { xml } = prepareDrawing(DRAWING, INK);
    expect(xml).not.toContain('#FFF"');
    expect(xml).not.toContain('#333');
    expect(xml).toContain('<g fill="none">');
    expect(xml).toContain(`<g fill="${INK}">`);
  });

  it('donne l’encre aux tracés sans couleur, noirs par défaut', () => {
    const { xml } = prepareDrawing('<svg viewBox="0 0 10 10"><path d="M1 1h2"/></svg>', INK);
    expect(xml.startsWith(`<svg fill="${INK}" `)).toBe(true);
  });

  it('classe chaque couleur par sa clarté, styles et traits compris', () => {
    const { xml } = prepareDrawing(
      '<svg viewBox="0 0 10 10"><g fill="#fff"><path d="M0 0h1"/></g>' +
        '<g fill="#40413f" stroke="#2e2e2c"><path d="M1 1h2" style="fill: white; stroke:black"/></g>' +
        '<path fill="none" d="M2 2h1"/></svg>',
      INK,
    );
    expect(xml).toContain('<g fill="none">');
    expect(xml).toContain(`<g fill="${INK}" stroke="${INK}">`);
    expect(xml).toContain(`style="fill:none; stroke:${INK}"`);
    expect(xml).toContain('<path fill="none" d="M2 2h1"/>');
  });

  it('borne le personnage sur ses seuls traits sombres, sans la feuille blanche', () => {
    expect(prepareDrawing(DRAWING, INK).bounds).toEqual({
      minX: 60,
      minY: 40,
      maxX: 110,
      maxY: 240,
    });
  });

  it('garde le cadre du dessin quand rien ne se borne', () => {
    const drawing = prepareDrawing('<svg viewBox="0 0 194 300"><g fill="#FFF"></g></svg>', INK);
    expect(drawing.bounds).toBeUndefined();
    expect(drawing.viewBox).toEqual({ minX: 0, minY: 0, maxX: 194, maxY: 300 });
  });
});

describe('cropViewBox', () => {
  const start: Bounds = { minX: 60, minY: 40, maxX: 110, maxY: 240 };
  const end: Bounds = { minX: 40, minY: 120, maxX: 150, maxY: 250 };

  it('cadre les deux positions ensemble, avec une marge : le personnage ne saute pas', () => {
    // Réunion : 40..150 × 40..250 ; marge de 4 % du plus grand côté (210) : 8,4.
    expect(cropViewBox([start, end])).toBe('31.6 31.6 126.8 226.8');
  });

  it('ne rend rien sans boîte : le dessin garde son propre cadre', () => {
    expect(cropViewBox([])).toBeUndefined();
  });
});

describe('frameRatio', () => {
  it('suit la proportion du cadrage : le personnage remplit le cadre', () => {
    expect(frameRatio('0 0 110 100')).toBeCloseTo(1.1);
    expect(frameRatio('5 5 90 100')).toBeCloseTo(0.9);
  });

  it('reste entre 0,8 (debout) et 1,4 (allongé)', () => {
    expect(frameRatio('54 34 42 162')).toBe(0.8);
    expect(frameRatio('0 0 300 100')).toBe(1.4);
  });

  it('garde la proportion par défaut sans cadrage lisible', () => {
    expect(frameRatio(undefined)).toBe(DEFAULT_FRAME_RATIO);
    expect(frameRatio('0 0 0 0')).toBe(DEFAULT_FRAME_RATIO);
    expect(frameRatio('n’importe quoi')).toBe(DEFAULT_FRAME_RATIO);
  });
});
