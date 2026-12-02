import { act, render, screen } from '@testing-library/react-native';
import { AccessibilityInfo, Text } from 'react-native';

import { useReducedMotion } from '../../src/components/useReducedMotion';

// Mocks of React Native's Jest preset, given an answer by each test.
const isReduceMotionEnabled = jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled');
const addEventListener = jest.spyOn(AccessibilityInfo, 'addEventListener');
const remove = jest.fn();
let listener: ((enabled: boolean) => void) | undefined;

beforeEach(() => {
  remove.mockReset();
  listener = undefined;
  isReduceMotionEnabled.mockResolvedValue(false);
  addEventListener.mockImplementation((event: string, handler: (enabled: boolean) => void) => {
    if (event === 'reduceMotionChanged') listener = handler;
    return { remove };
  });
});

function Probe() {
  return <Text>{useReducedMotion() ? 'réduit' : 'normal'}</Text>;
}

async function settle() {
  await act(async () => {
    await Promise.resolve();
  });
}

describe('useReducedMotion', () => {
  it('lit le réglage du système', async () => {
    isReduceMotionEnabled.mockResolvedValue(true);
    await render(<Probe />);
    await settle();

    expect(screen.getByText('réduit')).toBeOnTheScreen();
  });

  it('suit le réglage quand il change', async () => {
    await render(<Probe />);
    await settle();
    expect(screen.getByText('normal')).toBeOnTheScreen();

    await act(() => {
      listener?.(true);
    });

    expect(screen.getByText('réduit')).toBeOnTheScreen();
  });

  it('cesse d’écouter une fois démonté, et ignore une réponse arrivée trop tard', async () => {
    let answer: (enabled: boolean) => void = () => undefined;
    isReduceMotionEnabled.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    await render(<Probe />);

    await screen.unmount();
    answer(true);
    await settle();

    expect(remove).toHaveBeenCalledTimes(1);
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it('reste à « normal » si le système ne répond pas', async () => {
    isReduceMotionEnabled.mockRejectedValue(new Error('indisponible'));
    await render(<Probe />);
    await settle();

    expect(screen.getByText('normal')).toBeOnTheScreen();
  });
});
