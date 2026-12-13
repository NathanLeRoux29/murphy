import { fireEvent, render, screen } from '@testing-library/react-native';

import { LineChart } from '../../src/components/LineChart';

/** A host node of the rendered tree, as `toJSON` gives it. */
interface HostNode {
  type: string;
  props: Record<string, unknown>;
  children: (HostNode | string)[] | null;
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

/** The dots of the curve, in px from the top left of the chart. */
function dots(): { x: number; y: number }[] {
  return hostNodes()
    .filter((node) => node.type === 'RNSVGCircle')
    .map((node) => ({ x: Number(node.props['cx']), y: Number(node.props['cy']) }));
}

function svgView(): HostNode | undefined {
  return hostNodes().find((node) => node.type === 'RNSVGSvgView');
}

/** The chart is laid out `width` px wide. */
async function layOut(width: number): Promise<void> {
  await fireEvent(screen.getByRole('image'), 'layout', {
    nativeEvent: { layout: { x: 0, y: 0, width, height: 70 } },
  });
}

describe('la petite courbe', () => {
  it('se dit en une image, par son libellé', async () => {
    await render(
      <LineChart values={[1, 2]} min={1} max={2} color="#A78BFA" label="De 1 à 2" height={46} />,
    );

    expect(screen.getByRole('image', { name: 'De 1 à 2' })).toBeOnTheScreen();
  });

  it('attend de connaître sa largeur pour se dessiner', async () => {
    await render(
      <LineChart values={[1, 2]} min={1} max={2} color="#A78BFA" label="De 1 à 2" height={46} />,
    );

    expect(svgView()).toBeUndefined();
  });

  it('s’étire sur toute la largeur de sa place, sans déformer ses points', async () => {
    await render(
      <LineChart
        values={[10, 12, 16]}
        min={10}
        max={16}
        color="#A78BFA"
        label="De 10 kg à 16 kg"
        height={70}
        dots
      />,
    );
    await layOut(320);

    // Dessinée en px, sans viewBox : un point reste un cercle, quelle que soit la largeur.
    expect(svgView()?.props).toMatchObject({ width: 320, height: 70 });
    expect(svgView()?.props['vbWidth']).toBeUndefined();
    expect(dots()).toEqual([
      { x: 10, y: 62 },
      { x: 160, y: 62 - (2 / 6) * 54 },
      { x: 310, y: 8 },
    ]);
  });

  it('centre la courbe quand toutes les valeurs sont égales', async () => {
    await render(
      <LineChart values={[14, 14]} min={14} max={14} color="#A78BFA" label="14" height={70} dots />,
    );
    await layOut(200);

    expect(dots()).toEqual([
      { x: 10, y: 35 },
      { x: 190, y: 35 },
    ]);
  });

  it('pose un seul relevé au milieu, en point', async () => {
    await render(<LineChart values={[3]} min={0} max={10} color="#A78BFA" label="3" height={46} />);
    await layOut(200);

    expect(dots()).toEqual([{ x: 100, y: 8 + (7 / 10) * 30 }]);
  });

  it('écrit ses étiquettes sous ses deux bouts', async () => {
    await render(
      <LineChart
        values={[1, 2]}
        min={1}
        max={2}
        color="#A78BFA"
        label="De 1 à 2"
        height={46}
        startLabel="il y a 2 sem."
        endLabel="hier"
      />,
    );

    expect(screen.getByText('il y a 2 sem.')).toBeOnTheScreen();
    expect(screen.getByText('hier')).toBeOnTheScreen();
  });
});
