import { act, render, screen } from '@testing-library/react-native';
import {
  AccessibilityInfo,
  Animated,
  StyleSheet,
  type StyleProp,
  type ViewStyle,
} from 'react-native';

import { Murphy, MurphyWink, type MurphyMood } from '../../src/components/Murphy';
import { ACCESSORIES, type MurphyAccessory } from '../../src/format/activity';
import { mascotColors } from '../../src/theme';

const LABELS: Record<MurphyMood, string> = {
  content: 'Murphy est content',
  reflechit: 'Murphy réfléchit',
  ecrit: 'Murphy écrit',
  oups: 'Murphy a eu un souci',
  dodo: 'Murphy fait dodo',
  travaille: 'Murphy travaille',
  ecoute: 'Murphy écoute',
  parle: 'Murphy parle',
  ravi: 'Murphy est ravi',
  perplexe: 'Murphy est perplexe',
  desole: 'Murphy est désolé',
};
const MOODS = Object.keys(LABELS) as MurphyMood[];
/**
 * The moods that never move: `travaille`, `reflechit` and `ecrit` have their own animation, and
 * the faces of the hands-free mode blink (#415), but « ravi », eyes squinted, and « désolé ».
 */
const STILL_MOODS = new Set<MurphyMood>(['content', 'oups', 'dodo', 'ravi', 'desole']);
/** The faces of the hands-free mode that blink now and then (#415). */
const BLINKING_MOODS = ['ecoute', 'parle', 'perplexe'] as const;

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

  // « ravi » plisse les yeux de plaisir : deux arcs, comme le sommeil, mais vers le haut.
  it.each(MOODS.filter((mood) => mood !== 'dodo' && mood !== 'ravi'))(
    'a les yeux ouverts en %s',
    async (mood) => {
      await render(<Murphy mood={mood} size={48} />);

      const eyes = filled(mascotColors.face).filter((node) => node.type === 'RNSVGCircle');
      expect(eyes).toHaveLength(2);
    },
  );

  it('fait dodo les yeux fermés', async () => {
    await render(<Murphy mood="dodo" size={48} />);

    expect(filled(mascotColors.face)).toEqual([]);
    // Les yeux fermés sont deux arcs, tracés de la couleur du visage.
    expect(stroked(mascotColors.face).length).toBeGreaterThan(0);
  });

  // « désolé » prolonge « oups » : ni l'un ni l'autre n'a les joues roses.
  it.each(MOODS.map((mood) => [mood, mood !== 'oups' && mood !== 'desole'] as const))(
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

  it.each(MOODS.map((mood) => [mood, mood === 'dodo' || mood === 'reflechit'] as const))(
    'en %s, garde de la place en haut (le « z », la bulle de pensée) : %s',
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

describe('mascotte au travail', () => {
  // Chaque accessoire une fois : la clé sert aussi aux outils d'un service (#480).
  const ALL_ACCESSORIES: MurphyAccessory[] = [...new Set(Object.values(ACCESSORIES).flat())];
  const isReduceMotionEnabled = jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled');
  const loop = jest.spyOn(Animated, 'loop');

  beforeEach(() => {
    isReduceMotionEnabled.mockResolvedValue(false);
    loop.mockClear();
  });

  afterAll(() => {
    isReduceMotionEnabled.mockRestore();
    loop.mockRestore();
  });

  /** Lets the answer of the system on reduced motion arrive. */
  async function settle(): Promise<void> {
    await act(async () => {
      await Promise.resolve();
    });
  }

  /** The nodes drawn in the colours of the accessories. */
  function accessoryNodes(): HostNode[] {
    return [...stroked(mascotColors.tool), ...filled(mascotColors.tool)];
  }

  it.each(ALL_ACCESSORIES)('tient %s, dessiné avec les couleurs du thème', async (accessory) => {
    await render(<Murphy mood="travaille" accessory={accessory} size={48} />);
    await settle();

    expect(screen.getByRole('image', { name: 'Murphy travaille' })).toBeOnTheScreen();
    expect(accessoryNodes().length).toBeGreaterThan(0);
  });

  it('dessine chaque accessoire autrement', async () => {
    const trees = new Set<string>();
    for (const accessory of ALL_ACCESSORIES) {
      await render(<Murphy mood="travaille" accessory={accessory} size={48} />);
      await settle();
      // Le dessin seul : le nom de l'accessoire (testID) ne compte pas.
      trees.add(renderedTree().replace(`murphy-accessory-${accessory}`, ''));
    }

    expect(trees.size).toBe(ALL_ACCESSORIES.length);
  });

  it.each(ALL_ACCESSORIES)(
    'trace %s assez épais pour se lire à 24 px, comme le visage',
    async (accessory) => {
      await render(<Murphy mood="travaille" accessory={accessory} size={48} />);
      await settle();

      const widths = stroked(mascotColors.tool).map((node) => Number(node.props['strokeWidth']));
      for (const width of widths) expect(width).toBeGreaterThanOrEqual(6.5);
    },
  );

  it('baisse les yeux vers ce qu’il tient', async () => {
    await render(<Murphy mood="content" size={48} />);
    const eyeY = () =>
      Math.min(
        ...filled(mascotColors.face)
          .filter((node) => node.type === 'RNSVGCircle')
          .map((node) => Number(node.props['cy'])),
      );
    const happy = eyeY();

    await render(<Murphy mood="travaille" size={48} />);
    await settle();

    expect(eyeY()).toBeGreaterThan(happy);
  });

  it('sans accessoire donné, tient une loupe', async () => {
    await render(<Murphy mood="travaille" accessory="magnifier" size={48} />);
    await settle();
    const magnifier = renderedTree();

    await render(<Murphy mood="travaille" size={48} />);
    await settle();

    expect(renderedTree()).toBe(magnifier);
  });

  it.each(MOODS.filter((mood) => mood !== 'travaille'))(
    'en %s, ne tient rien, même si un accessoire est donné',
    async (mood) => {
      await render(<Murphy mood={mood} accessory="book" size={48} />);

      // Par son nom, et non par sa couleur : le crayon de « ecrit » a celle d'un accessoire.
      expect(
        screen.queryByTestId(/^murphy-accessory-/, { includeHiddenElements: true }),
      ).toBeNull();
    },
  );

  it('bouge un peu pendant qu’il travaille', async () => {
    await render(<Murphy mood="travaille" size={48} />);
    await settle();

    expect(loop).toHaveBeenCalled();
  });

  it.each([...STILL_MOODS])('ne bouge pas en %s', async (mood) => {
    await render(<Murphy mood={mood} size={48} />);
    await settle();

    expect(loop).not.toHaveBeenCalled();
  });

  it('ne bouge pas avec « mouvement réduit », et s’arrête quand le réglage arrive', async () => {
    isReduceMotionEnabled.mockResolvedValue(true);
    const stops: jest.Mock[] = [];
    loop.mockImplementation(() => {
      const stop = jest.fn();
      stops.push(stop);
      return { start: jest.fn(), stop, reset: jest.fn() };
    });

    await render(<Murphy mood="travaille" size={48} />);
    await settle();

    // Une boucle lancée avant la réponse du système est arrêtée, et aucune autre ne part.
    expect(stops.every((stop) => stop.mock.calls.length > 0)).toBe(true);
    expect(loop.mock.calls.length).toBe(stops.length);
    expect(stops.length).toBeLessThanOrEqual(1);
    expect(screen.getByTestId('murphy-travaille')).toBeOnTheScreen();
  });

  it('l’accessoire porte son nom, pour le retrouver', async () => {
    await render(<Murphy mood="travaille" accessory="book" size={48} />);
    await settle();

    expect(screen.getByTestId('murphy-accessory-book')).toBeOnTheScreen();
    expect(screen.queryByTestId('murphy-accessory-magnifier')).toBeNull();
  });
});

describe('mascotte qui réfléchit et écrit (#261)', () => {
  // Spies posed at each test, and taken down at once: the describe above poses its own at the
  // module level and takes them down in its `afterAll`, before these tests run.
  let isReduceMotionEnabled: jest.SpyInstance;
  let loop: jest.SpyInstance;

  beforeEach(() => {
    isReduceMotionEnabled = jest
      .spyOn(AccessibilityInfo, 'isReduceMotionEnabled')
      .mockResolvedValue(false);
    loop = jest.spyOn(Animated, 'loop');
  });

  afterEach(() => {
    loop.mockRestore();
    isReduceMotionEnabled.mockRestore();
  });

  /** Lets the answer of the system on reduced motion arrive. */
  async function settle(): Promise<void> {
    await act(async () => {
      await Promise.resolve();
    });
  }

  /** The circles drawn in `hex`, wherever they stand in the drawing. */
  function circles(hex: string): HostNode[] {
    return filled(hex).filter((node) => node.type === 'RNSVGCircle');
  }

  it('en « reflechit », une bulle de pensée : trois points gris au-dessus de la bulle', async () => {
    await render(<Murphy mood="reflechit" size={48} />);
    await settle();

    // Trois points au-dessus de la bulle, plus le petit point qui les joint à elle (y = 0).
    const dots = circles(mascotColors.thought).filter((dot) => Number(dot.props['cy']) < 0);
    expect(dots).toHaveLength(3);
    for (const dot of dots) expect(Number(dot.props['cy'])).toBeLessThan(6);
  });

  it('en « reflechit », les yeux cherchent, en boucle', async () => {
    await render(<Murphy mood="reflechit" size={48} />);
    await settle();

    expect(loop).toHaveBeenCalled();
  });

  it('les trois points de la bulle de pensée pulsent, décalés l’un après l’autre', async () => {
    const delay = jest.spyOn(Animated, 'delay');
    await render(<Murphy mood="reflechit" size={48} />);
    await settle();

    // Un point part à 0, un à 0,2 s, le troisième à 0,4 s (maquette de #261).
    const offsets = delay.mock.calls.map(([ms]) => ms);
    expect(offsets).toContain(200);
    expect(offsets).toContain(400);
    delay.mockRestore();
  });

  it('chaque point de la bulle de pensée pulse autour de lui-même', async () => {
    await render(<Murphy mood="reflechit" size={48} />);
    await settle();

    // L'origine du pulse de chaque point, dans la grille de la vue : (x − (−14)) sur 128.
    const origins = hostNodes()
      .map((node) => node.props['style'])
      .filter((style): style is Record<string, unknown> => {
        return typeof style === 'object' && style !== null && !Array.isArray(style);
      })
      .map((style) => style['transformOrigin'])
      .filter((origin): origin is string => typeof origin === 'string');
    expect(origins).toHaveLength(3);
    expect(origins).toEqual(expect.arrayContaining(['62.5% 9%', '71.9% 9%', '81.3% 9%']));
  });

  it.each([...STILL_MOODS])('en %s, n’écoute même pas le réglage des animations', async (mood) => {
    await render(<Murphy mood={mood} size={48} />);
    await settle();

    // Seules les humeurs qui bougent ont besoin du réglage : la mascotte immobile ne s'y abonne pas.
    expect(isReduceMotionEnabled).not.toHaveBeenCalled();
  });

  /** Records the loops, started or not: the dots of the thought bubble start late. */
  function recordLoops(): { starts: jest.Mock[]; stops: jest.Mock[] } {
    const starts: jest.Mock[] = [];
    const stops: jest.Mock[] = [];
    loop.mockImplementation(() => {
      const start = jest.fn();
      const stop = jest.fn();
      starts.push(start);
      stops.push(stop);
      return { start, stop, reset: jest.fn() };
    });
    return { starts, stops };
  }

  /** The loops that did start: their stop must have been called. */
  function startedLoops(starts: jest.Mock[], stops: jest.Mock[]): jest.Mock[] {
    return stops.filter((_stop, index) => (starts[index]?.mock.calls.length ?? 0) > 0);
  }

  it('en « reflechit » avec moins d’animations, tout est immobile, la bulle de pensée reste', async () => {
    isReduceMotionEnabled.mockResolvedValue(true);
    const { starts, stops } = recordLoops();
    await render(<Murphy mood="reflechit" size={48} />);
    await settle();

    // Une boucle lancée avant la réponse du système est arrêtée, et aucune autre ne part. Les
    // points décalés n'ont pas encore démarré : leur attente est annulée avec leur séquence.
    const started = startedLoops(starts, stops);
    expect(started.length).toBeGreaterThan(0);
    expect(started.every((stop) => stop.mock.calls.length > 0)).toBe(true);
    loop.mockClear();
    await settle();
    expect(loop).not.toHaveBeenCalled();
    // Trois points au-dessus de la bulle, plus le petit point qui les joint à elle (y = 0).
    expect(circles(mascotColors.thought).filter((dot) => Number(dot.props['cy']) < 0)).toHaveLength(
      3,
    );
    expect(screen.getByTestId('murphy-reflechit')).toBeOnTheScreen();
  });

  it('en « ecrit », le visage de « travaille » et un crayon en bas à droite', async () => {
    await render(<Murphy mood="ecrit" size={48} />);
    await settle();
    const written = circles(mascotColors.face).map((node) => Number(node.props['cy']));

    await render(<Murphy mood="travaille" size={48} />);
    await settle();

    // Les mêmes yeux baissés vers ce que la main fait.
    expect(written).toEqual(circles(mascotColors.face).map((node) => Number(node.props['cy'])));
  });

  it('en « ecrit », tient un crayon, qui griffonne', async () => {
    await render(<Murphy mood="ecrit" size={48} />);
    await settle();

    // Le corps du crayon, dessiné avec sa couleur propre, et sa pointe violette.
    expect(stroked(mascotColors.pencil).length).toBeGreaterThan(0);
    expect(stroked(mascotColors.body).length).toBeGreaterThan(0);
    expect(loop).toHaveBeenCalled();
  });

  it('en « ecrit » avec moins d’animations, rien ne bouge, le crayon reste', async () => {
    isReduceMotionEnabled.mockResolvedValue(true);
    const stops: jest.Mock[] = [];
    loop.mockImplementation(() => {
      const stop = jest.fn();
      stops.push(stop);
      return { start: jest.fn(), stop, reset: jest.fn() };
    });
    await render(<Murphy mood="ecrit" size={48} />);
    await settle();

    // Une boucle lancée avant la réponse du système est arrêtée, et aucune autre ne part.
    expect(stops.every((stop) => stop.mock.calls.length > 0)).toBe(true);
    loop.mockClear();
    await settle();
    expect(loop).not.toHaveBeenCalled();
    expect(stroked(mascotColors.pencil).length).toBeGreaterThan(0);
  });

  it.each(['reflechit', 'ecrit'] as const)(
    'en « %s », l’animation s’arrête au démontage',
    async (mood) => {
      const { starts, stops } = recordLoops();

      await render(<Murphy mood={mood} size={48} />);
      await settle();
      // Les points décalés de la bulle de pensée n'ont pas encore démarré : leur attente, elle,
      // est annulée au démontage avec la séquence qui la porte.
      expect(startedLoops(starts, stops).length).toBeGreaterThan(0);

      await screen.unmount();

      expect(startedLoops(starts, stops).every((stop) => stop.mock.calls.length > 0)).toBe(true);
    },
  );

  it.each(['reflechit', 'ecrit'] as const)(
    'en « %s », se tait pour le lecteur d’écran comme les autres humeurs',
    async (mood) => {
      await render(<Murphy mood={mood} size={24} accessible={false} />);

      const mascot = screen.getByTestId(`murphy-${mood}`, { includeHiddenElements: true });
      expect(mascot.props).toMatchObject({
        accessible: false,
        accessibilityElementsHidden: true,
        importantForAccessibility: 'no-hide-descendants',
      });
    },
  );
});

describe('visages des mains libres (#415)', () => {
  let isReduceMotionEnabled: jest.SpyInstance;
  let loop: jest.SpyInstance;

  beforeEach(() => {
    isReduceMotionEnabled = jest
      .spyOn(AccessibilityInfo, 'isReduceMotionEnabled')
      .mockResolvedValue(false);
    loop = jest.spyOn(Animated, 'loop');
  });

  afterEach(() => {
    loop.mockRestore();
    isReduceMotionEnabled.mockRestore();
  });

  /** Lets the answer of the system on reduced motion arrive. */
  async function settle(): Promise<void> {
    await act(async () => {
      await Promise.resolve();
    });
  }

  function circles(hex: string): HostNode[] {
    return filled(hex).filter((node) => node.type === 'RNSVGCircle');
  }

  /** The lines of the face that are not curves: eyebrows. */
  function straightStrokes(): HostNode[] {
    return stroked(mascotColors.face).filter((node) => {
      const d = node.props['d'];
      return typeof d === 'string' && !d.includes('Q');
    });
  }

  /** How far the mouth of « parle » opens, from its view: its `scaleY`. */
  function mouthOpening(): number {
    const style = StyleSheet.flatten(
      screen.getByTestId('murphy-mouth', { includeHiddenElements: true }).props[
        'style'
      ] as StyleProp<ViewStyle>,
    );
    const transform = (style?.transform ?? []) as Record<string, unknown>[];
    const scale = transform.find((step) => 'scaleY' in step)?.['scaleY'];
    if (typeof scale !== 'number') throw new Error('Bouche sans ouverture');
    return scale;
  }

  it('en « ecoute », de grands yeux attentifs avec un reflet, et un petit sourire', async () => {
    await render(<Murphy mood="ecoute" size={48} />);
    await settle();
    const listening = circles(mascotColors.face).map((node) => Number(node.props['r']));

    await render(<Murphy mood="content" size={48} />);
    const happy = circles(mascotColors.face).map((node) => Number(node.props['r']));

    expect(Math.min(...listening)).toBeGreaterThan(Math.max(...happy));
    await render(<Murphy mood="ecoute" size={48} />);
    await settle();
    expect(circles(mascotColors.shine)).toHaveLength(2);
    expect(mouthCurve()).toBe('up');
  });

  it('en « ravi », les yeux plissés et la bouche grande ouverte', async () => {
    await render(<Murphy mood="ravi" size={48} />);

    expect(circles(mascotColors.face)).toEqual([]);
    // La bouche ouverte est une forme pleine, de la couleur du visage.
    expect(filled(mascotColors.face).filter((node) => node.type === 'RNSVGPath')).toHaveLength(1);
  });

  it('en « perplexe », un sourcil levé, des yeux inégaux, une bouche en vague', async () => {
    await render(<Murphy mood="perplexe" size={48} />);
    await settle();

    const sizes = circles(mascotColors.face).map((node) => Number(node.props['r']));
    expect(new Set(sizes).size).toBe(2);
    expect(straightStrokes()).toHaveLength(1);
  });

  it('en « desole », les yeux de « oups », deux sourcils tristes et la moue', async () => {
    await render(<Murphy mood="oups" size={48} />);
    const oups = circles(mascotColors.face).map((node) => [node.props['cy'], node.props['r']]);

    await render(<Murphy mood="desole" size={48} />);

    expect(circles(mascotColors.face).map((node) => [node.props['cy'], node.props['r']])).toEqual(
      oups,
    );
    expect(mouthCurve()).toBe('down');
    expect(straightStrokes()).toHaveLength(1);
    expect(straightStrokes()[0]?.props['d']).toMatch(/M.*M/);
  });

  it.each(BLINKING_MOODS)('en « %s », cligne des yeux de temps en temps', async (mood) => {
    await render(<Murphy mood={mood} size={48} />);
    await settle();

    expect(loop).toHaveBeenCalled();
    expect(screen.getByTestId('murphy-eyes', { includeHiddenElements: true })).toBeOnTheScreen();
  });

  it.each(BLINKING_MOODS)('en « %s » avec moins d’animations, ne cligne pas', async (mood) => {
    isReduceMotionEnabled.mockResolvedValue(true);
    const stops: jest.Mock[] = [];
    loop.mockImplementation(() => {
      const stop = jest.fn();
      stops.push(stop);
      return { start: jest.fn(), stop, reset: jest.fn() };
    });
    await render(<Murphy mood={mood} size={48} />);
    await settle();

    expect(stops.every((stop) => stop.mock.calls.length > 0)).toBe(true);
    loop.mockClear();
    await settle();
    expect(loop).not.toHaveBeenCalled();
    // Les yeux restent, ouverts.
    expect(circles(mascotColors.face).length).toBeGreaterThanOrEqual(2);
  });

  it('en « parle », la bouche s’ouvre avec le volume du son et se ferme dans le silence', async () => {
    const mouth = new Animated.Value(0);
    await render(<Murphy mood="parle" size={48} mouth={mouth} />);
    await settle();
    const closed = mouthOpening();

    await act(async () => {
      mouth.setValue(1);
      await Promise.resolve();
    });

    expect(closed).toBeLessThan(0.3);
    expect(mouthOpening()).toBe(1);
    // Une ellipse sombre, sous les yeux.
    const ellipse = filled(mascotColors.face).find((node) => node.type === 'RNSVGEllipse');
    expect(Number(ellipse?.props['cy'])).toBeGreaterThan(45);
  });

  it('en « parle » sans volume donné, la bouche reste entrouverte', async () => {
    await render(<Murphy mood="parle" size={48} />);
    await settle();

    expect(mouthOpening()).toBeGreaterThan(0);
    expect(mouthOpening()).toBeLessThan(1);
  });

  it.each(['ecoute', 'parle', 'ravi', 'perplexe', 'desole'] as const)(
    'en « %s », se tait pour le lecteur d’écran quand on le lui demande',
    async (mood) => {
      await render(<Murphy mood={mood} size={24} accessible={false} />);

      const mascot = screen.getByTestId(`murphy-${mood}`, { includeHiddenElements: true });
      expect(mascot.props).toMatchObject({ accessible: false });
    },
  );
});

describe('mascotte du démarrage (clin d’œil)', () => {
  const isReduceMotionEnabled = jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled');

  beforeEach(() => {
    jest.useFakeTimers();
    isReduceMotionEnabled.mockResolvedValue(false);
  });

  afterEach(() => {
    jest.useRealTimers();
    isReduceMotionEnabled.mockResolvedValue(false);
  });

  /** Lets the answer of the system on reduced motion arrive. */
  async function settle(): Promise<void> {
    await act(async () => {
      await Promise.resolve();
    });
  }

  /** The open eyes, drawn as circles of the face's colour. */
  function openEyes(): HostNode[] {
    return filled(mascotColors.face).filter((node) => node.type === 'RNSVGCircle');
  }

  /** Whether the closed right eye is drawn, as its arc. */
  function closedEye(): boolean {
    return stroked(mascotColors.face).some(
      (node) => typeof node.props['d'] === 'string' && node.props['d'].includes('M55 39'),
    );
  }

  /** The `d` of the smile, drawn as a stroked curve other than the closed eye. */
  function smileD(): string {
    const smiles = stroked(mascotColors.face)
      .map((node) => node.props['d'])
      .filter(
        (d): d is string =>
          typeof d === 'string' && d.includes('Q') && !d.includes('M55 39') && d.startsWith('M4'),
      );
    expect(smiles).toHaveLength(1);
    return smiles[0] ?? '';
  }

  /** The scale the mascot bounces to, read from the rendered style. */
  function bounceScale(): number | undefined {
    const wrapper = hostNodes().find((node) => node.props['testID'] === 'murphy-wink');
    if (wrapper === undefined) throw new Error('Pas de mascotte du démarrage rendue');
    const style = StyleSheet.flatten(wrapper.props['style'] as StyleProp<ViewStyle>);
    const transform = style?.transform as { scale?: number }[] | undefined;
    return transform?.[0]?.scale;
  }

  it('attend les yeux ouverts, comme l’écran natif qu’elle remplace', async () => {
    await render(<MurphyWink size={48} />);
    await settle();

    expect(openEyes()).toHaveLength(2);
    expect(closedEye()).toBe(false);
    expect(smileD()).toBe('M41 50 Q50 60 59 50');
    expect(bounceScale()).toBe(1);
  });

  it('ferme l’œil droit un instant, élargit le sourire, puis rouvre', async () => {
    await render(<MurphyWink size={48} />);
    await settle();

    // L'œil se ferme ~0,4 s après que l'écran dessiné a remplacé le natif, après l'image fixe…
    await act(() => {
      jest.advanceTimersByTime(400);
    });
    expect(openEyes()).toHaveLength(1);
    expect(closedEye()).toBe(true);
    expect(smileD()).toBe('M40 49 Q50 63 60 49');

    // … et le rouvre, sans rejouer le clin d'œil ensuite.
    await act(() => {
      jest.advanceTimersByTime(1700);
    });
    expect(openEyes()).toHaveLength(2);
    expect(closedEye()).toBe(false);
    expect(smileD()).toBe('M41 50 Q50 60 59 50');
  });

  it('rebondit un peu pendant le clin d’œil, puis se pose', async () => {
    await render(<MurphyWink size={48} />);
    await settle();

    await act(() => {
      jest.advanceTimersByTime(475);
    });
    expect(bounceScale()).toBeCloseTo(1.06, 5);

    await act(() => {
      jest.advanceTimersByTime(225);
    });
    expect(bounceScale()).toBe(1);
  });

  it('ne cligne pas de l’œil quand le système demande moins d’animations', async () => {
    isReduceMotionEnabled.mockResolvedValue(true);
    await render(<MurphyWink size={48} />);
    await settle();

    await act(() => {
      jest.advanceTimersByTime(1000);
    });

    expect(openEyes()).toHaveLength(2);
    expect(closedEye()).toBe(false);
    expect(smileD()).toBe('M41 50 Q50 60 59 50');
    expect(bounceScale()).toBe(1);
  });
});
