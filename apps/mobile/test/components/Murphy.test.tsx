import { render, screen } from '@testing-library/react-native';

import { Murphy, type MurphyMood } from '../../src/components/Murphy';
import { mascotColors } from '../../src/theme';

const LABELS: Record<MurphyMood, string> = {
  content: 'Murphy est content',
  reflechit: 'Murphy réfléchit',
  oups: 'Murphy a eu un souci',
  dodo: 'Murphy fait dodo',
  travaille: 'Murphy travaille',
};
const MOODS = Object.keys(LABELS) as MurphyMood[];

/** A host node of the rendered tree, as `toJSON` gives it. */
interface HostNode {
  type: string;
  props: Record<string, unknown>;
  children: (HostNode | string)[] | null;
}

function renderedTree(): string {
  return JSON.stringify(screen.toJSON());
}

/** Every host node of the rendered tree, depth first. */
function hostNodes(): HostNode[] {
  const found: HostNode[] = [];
  const visit = (node: HostNode | string): void => {
    if (typeof node === 'string') return;
    found.push(node);
    node.children?.forEach(visit);
  };
  const json = screen.toJSON() as HostNode | HostNode[] | null;
  [json ?? []].flat().forEach(visit);
  return found;
}

/** `#RRGGBB` as react-native-svg hands it to the native view: an opaque ARGB integer. */
function argb(hex: string): number {
  return (0xff_00_00_00 | Number.parseInt(hex.slice(1), 16)) >>> 0;
}

/** The colour of a `fill` or `stroke` prop, or `null` when it has none. */
function paint(value: unknown): number | null {
  return typeof value === 'object' && value !== null && 'payload' in value
    ? (value.payload as number)
    : null;
}

function filled(hex: string): HostNode[] {
  return hostNodes().filter((node) => paint(node.props['fill']) === argb(hex));
}

function stroked(hex: string): HostNode[] {
  return hostNodes().filter((node) => paint(node.props['stroke']) === argb(hex));
}

function svgView(): HostNode {
  const svg = hostNodes().find((node) => node.type === 'RNSVGSvgView');
  if (svg === undefined) throw new Error('Aucun SVG rendu');
  return svg;
}

/**
 * The curve of a mouth drawn as `M x0 y0 Q cx cy x1 y1`: `up` when its middle is below its ends
 * (a smile, the y axis pointing down), `down` otherwise.
 */
function mouthCurve(): 'up' | 'down' {
  const curves = stroked(mascotColors.face)
    .map((node) => node.props['d'])
    .filter((d): d is string => typeof d === 'string' && d.includes('Q'));
  expect(curves).toHaveLength(1);
  const [, y0, cy] = /^M\s*[\d.]+\s+([\d.]+)\s*Q\s*[\d.]+\s+([\d.]+)/.exec(curves[0] ?? '') ?? [];
  if (y0 === undefined || cy === undefined)
    throw new Error(`Bouche illisible : ${String(curves[0])}`);
  return Number(cy) > Number(y0) ? 'up' : 'down';
}

describe('mascotte Murphy', () => {
  it.each(MOODS)('se dessine en %s, avec un libellé en français', async (mood) => {
    await render(<Murphy mood={mood} size={48} />);

    const mascot = screen.getByRole('image', { name: LABELS[mood] });
    expect(mascot).toBeOnTheScreen();
    expect(mascot.props).toMatchObject({ accessible: true });
    expect(screen.getByTestId(`murphy-${mood}`)).toBe(mascot);
    // Le dessin est fait en SVG, dans la mascotte.
    expect(renderedTree()).toMatch(/RNSVG/);
  });

  it('dessine un visage différent pour chaque humeur', async () => {
    const trees = new Set<string>();
    for (const mood of MOODS) {
      await render(<Murphy mood={mood} size={48} />);
      trees.add(renderedTree().replace(LABELS[mood], '').replace(`murphy-${mood}`, ''));
    }

    expect(trees.size).toBe(MOODS.length);
  });

  it.each(MOODS.filter((mood) => mood !== 'dodo'))('a les yeux ouverts en %s', async (mood) => {
    await render(<Murphy mood={mood} size={48} />);

    const eyes = filled(mascotColors.face).filter((node) => node.type === 'RNSVGCircle');
    expect(eyes).toHaveLength(2);
  });

  it('fait dodo les yeux fermés', async () => {
    await render(<Murphy mood="dodo" size={48} />);

    expect(filled(mascotColors.face)).toEqual([]);
    // Les yeux fermés sont deux arcs, tracés de la couleur du visage.
    expect(stroked(mascotColors.face).length).toBeGreaterThan(0);
  });

  it.each(MOODS.map((mood) => [mood, mood !== 'oups'] as const))(
    'en %s, joues roses : %s',
    async (mood, cheeks) => {
      await render(<Murphy mood={mood} size={48} />);

      const pink = filled(mascotColors.cheek).filter((node) => node.type === 'RNSVGCircle');
      expect(pink).toHaveLength(cheeks ? 2 : 0);
    },
  );

  it('sourit quand il est content', async () => {
    await render(<Murphy mood="content" size={48} />);

    expect(mouthCurve()).toBe('up');
  });

  it('fait la moue quand il a eu un souci', async () => {
    await render(<Murphy mood="oups" size={48} />);

    expect(mouthCurve()).toBe('down');
  });

  it.each(MOODS.map((mood) => [mood, mood === 'dodo'] as const))(
    'en %s, « z » du sommeil : %s',
    async (mood, sleeping) => {
      await render(<Murphy mood={mood} size={48} />);

      expect(stroked(mascotColors.sleep).length > 0).toBe(sleeping);
    },
  );

  it.each(MOODS.map((mood) => [mood, mood === 'travaille'] as const))(
    'en %s, tient une loupe : %s',
    async (mood, magnifier) => {
      await render(<Murphy mood={mood} size={48} />);

      // La loupe : un cercle vide tracé de la couleur du visage, et son manche.
      const lens = stroked(mascotColors.face).filter((node) => node.type === 'RNSVGCircle');
      expect(lens).toHaveLength(magnifier ? 1 : 0);
    },
  );

  it('est une bulle violette', async () => {
    await render(<Murphy mood="content" size={48} />);

    expect(filled(mascotColors.body).length).toBeGreaterThan(0);
  });

  it.each(MOODS)('en %s, se dessine dans une boîte carrée (viewBox)', async (mood) => {
    await render(<Murphy mood={mood} size={48} />);

    const { vbWidth, vbHeight } = svgView().props;
    expect(typeof vbWidth).toBe('number');
    expect(vbWidth).toBeGreaterThan(0);
    expect(vbHeight).toBe(vbWidth);
  });

  it.each(MOODS.map((mood) => [mood, mood === 'dodo'] as const))(
    'en %s, garde de la place en haut pour le « z » : %s',
    async (mood, roomAbove) => {
      await render(<Murphy mood={mood} size={48} />);

      expect((svgView().props['minY'] as number) < 0).toBe(roomAbove);
    },
  );

  it('prend la taille demandée, carrée', async () => {
    await render(<Murphy mood="content" size={96} />);

    expect(screen.getByTestId('murphy-content')).toHaveStyle({ width: 96, height: 96 });
    expect(svgView().props).toMatchObject({ width: 96, height: 96 });
  });

  it('peut se taire pour le lecteur d’écran, quand son contexte annonce déjà Murphy', async () => {
    await render(<Murphy mood="reflechit" size={24} accessible={false} />);

    const mascot = screen.getByTestId('murphy-reflechit', { includeHiddenElements: true });
    expect(mascot.props).toMatchObject({
      accessible: false,
      accessibilityElementsHidden: true,
      importantForAccessibility: 'no-hide-descendants',
    });
    expect(mascot.props['accessibilityLabel']).toBeUndefined();
    expect(mascot.props['accessibilityRole']).toBeUndefined();
    expect(screen.queryByRole('image', { includeHiddenElements: true })).toBeNull();
  });
});
