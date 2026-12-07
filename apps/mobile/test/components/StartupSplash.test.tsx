import { act, render, screen } from '@testing-library/react-native';
import * as SplashScreen from 'expo-splash-screen';
import { AccessibilityInfo, StyleSheet, type StyleProp, type ViewStyle } from 'react-native';

import { SPLASH_IMAGE_WIDTH, StartupSplash } from '../../src/components/StartupSplash';
import { colors } from '../../src/theme';

jest.mock('expo-splash-screen', () => ({
  hide: jest.fn(),
}));

interface HostNode {
  type: string;
  props: Record<string, unknown>;
  children?: (HostNode | string)[] | null;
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

describe('écran de démarrage dessiné par l’appli', () => {
  const isReduceMotionEnabled = jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled');

  beforeEach(() => {
    jest.useFakeTimers();
    isReduceMotionEnabled.mockResolvedValue(false);
    jest.mocked(SplashScreen.hide).mockClear();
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

  function overlayStyle(): ViewStyle {
    const overlay = screen.getByTestId('startup-splash', { includeHiddenElements: true });
    const style = StyleSheet.flatten(overlay.props['style'] as StyleProp<ViewStyle>);
    if (style === undefined || style === null) {
      throw new Error('Style de l’écran de démarrage illisible');
    }
    return style;
  }

  it('couvre l’écran de noir, avec la mascotte à la taille de l’image native, sans se faire annoncer', async () => {
    await render(<StartupSplash onDone={jest.fn()} />);
    await settle();

    const overlay = screen.getByTestId('startup-splash', { includeHiddenElements: true });
    expect(overlay).toBeOnTheScreen();
    expect(overlayStyle()).toMatchObject({
      position: 'absolute',
      top: 0,
      bottom: 0,
      left: 0,
      right: 0,
      backgroundColor: colors.background,
      opacity: 1,
    });
    // Il ne retient pas les touchers, même pendant qu'il est affiché : l'appli derrière reste
    // utilisable.
    expect(overlay.props['pointerEvents']).toBe('none');
    // Rien d'utile à annoncer : le lecteur d'écran l'ignore, lui et ce qu'il dessine.
    expect(overlay.props).toMatchObject({
      accessible: false,
      accessibilityElementsHidden: true,
      importantForAccessibility: 'no-hide-descendants',
    });
    expect(screen.queryByRole('image')).toBeNull();

    // La mascotte est dessinée à la taille de l'image de l'écran natif (imageWidth d'app.json).
    const svg = hostNodes().find((node) => node.type === 'RNSVGSvgView');
    expect(svg).toBeDefined();
    expect(svg?.props).toMatchObject({ width: SPLASH_IMAGE_WIDTH, height: SPLASH_IMAGE_WIDTH });
  });

  it('cache l’écran natif dès qu’il est posé, pour un passage sans couture', async () => {
    await render(<StartupSplash onDone={jest.fn()} />);

    expect(SplashScreen.hide).toHaveBeenCalledTimes(1);
  });

  it('laisse le clin d’œil se jouer, puis s’efface vers l’appli', async () => {
    const onDone = jest.fn();
    await render(<StartupSplash onDone={onDone} />);
    await settle();

    // Pendant le clin d'œil, il reste opaque.
    await act(() => {
      jest.advanceTimersByTime(640);
    });
    expect(onDone).not.toHaveBeenCalled();
    expect(overlayStyle().opacity).toBe(1);

    // Puis le fondu le laisse place, et il avertit qu'il peut disparaître.
    await act(() => {
      jest.advanceTimersByTime(280);
    });
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(overlayStyle().opacity).toBe(0);
  });

  it('s’efface tout de suite quand le système demande moins d’animations', async () => {
    isReduceMotionEnabled.mockResolvedValue(true);
    const onDone = jest.fn();
    await render(<StartupSplash onDone={onDone} />);
    await settle();

    await act(() => {
      jest.advanceTimersByTime(100);
    });
    expect(onDone).not.toHaveBeenCalled();

    await act(() => {
      jest.advanceTimersByTime(160);
    });
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(overlayStyle().opacity).toBe(0);
  });
});
