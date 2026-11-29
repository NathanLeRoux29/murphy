import { render, screen } from '@testing-library/react-native';

import { Murphy, type MurphyMood } from '../../src/components/Murphy';
import { mascotColors } from '../../src/theme';

const LABELS: Record<MurphyMood, string> = {
  content: 'Murphy est content',
  reflechit: 'Murphy réfléchit',
  oups: 'Murphy a eu un souci',
  dodo: 'Murphy fait dodo',
};
const MOODS = Object.keys(LABELS) as MurphyMood[];

function renderedTree(): string {
  return JSON.stringify(screen.toJSON());
}

describe('mascotte Murphy', () => {
  it.each(MOODS)('se dessine en %s, avec un libellé en français', async (mood) => {
    await render(<Murphy mood={mood} size={48} />);

    const mascot = screen.getByLabelText(LABELS[mood]);
    expect(mascot).toBeOnTheScreen();
    expect(mascot.props).toMatchObject({ accessible: true, accessibilityRole: 'image' });
    // Le dessin est fait en SVG, dans la mascotte.
    expect(renderedTree()).toMatch(/RNSVG/);
  });

  it('dessine un visage différent pour chaque humeur', async () => {
    const trees = new Set<string>();
    for (const mood of MOODS) {
      await render(<Murphy mood={mood} size={48} />);
      trees.add(renderedTree().replace(LABELS[mood], ''));
    }

    expect(trees.size).toBe(MOODS.length);
  });

  it('prend la taille demandée, carrée', async () => {
    await render(<Murphy mood="content" size={96} />);

    expect(screen.getByLabelText('Murphy est content')).toHaveStyle({ width: 96, height: 96 });
    expect(renderedTree()).toMatch(/"width":96/);
    expect(renderedTree()).not.toMatch(/"width":48/);
  });

  it('est une bulle violette, aux couleurs du thème', async () => {
    await render(<Murphy mood="content" size={48} />);

    const tree = renderedTree();
    // react-native-svg passe les couleurs à la vue native sous forme d'entier ARGB.
    expect(tree).toContain(fill(mascotColors.body));
    expect(tree).toContain(fill(mascotColors.face));
    expect(tree).toContain(fill(mascotColors.cheek));
    // La bouche est un trait, de la couleur du visage.
    expect(tree).toContain(stroke(mascotColors.face));
  });

  it('dessine le « z » du dodo dans sa couleur, lisible sur le fond', async () => {
    await render(<Murphy mood="dodo" size={48} />);

    expect(JSON.stringify(screen.getByTestId('murphy-sleep').props)).toContain(
      stroke(mascotColors.sleep),
    );
  });

  it('fait dodo les yeux fermés, avec un « z », et seulement en dodo', async () => {
    await render(<Murphy mood="dodo" size={48} />);
    expect(screen.getByTestId('murphy-sleep')).toBeOnTheScreen();

    for (const mood of MOODS.filter((other) => other !== 'dodo')) {
      await render(<Murphy mood={mood} size={48} />);
      expect(screen.queryByTestId('murphy-sleep')).toBeNull();
    }
  });
});

/**
 * Une couleur `#RRGGBB` telle que react-native-svg la transmet à la vue native : un entier ARGB
 * opaque, dans `fill` ou `stroke`.
 */
function paint(prop: 'fill' | 'stroke', hex: string): string {
  const argb = (0xff_00_00_00 | Number.parseInt(hex.slice(1), 16)) >>> 0;
  return `"${prop}":{"type":0,"payload":${String(argb)}}`;
}

function fill(hex: string): string {
  return paint('fill', hex);
}

function stroke(hex: string): string {
  return paint('stroke', hex);
}
