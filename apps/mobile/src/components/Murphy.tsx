import { memo, useEffect, useState, type ReactElement, type ReactNode } from 'react';
import { Animated, View } from 'react-native';
import Svg, { Circle, G, Path } from 'react-native-svg';

import { mascotColors } from '../theme';
import { useReducedMotion } from './useReducedMotion';

/** The moods of the mascot (spec §3.1), and `travaille` while a tool works (#103). */
export type MurphyMood = 'content' | 'reflechit' | 'oups' | 'dodo' | 'travaille';

/** What the mascot holds while it works (`travaille`): it depends on the tool, and varies. */
export type MurphyAccessory =
  | 'magnifier'
  | 'binoculars'
  | 'book'
  | 'newspaper'
  | 'glasses'
  | 'umbrella'
  | 'cloud'
  | 'sunglasses'
  | 'watch'
  | 'hourglass'
  | 'wrench'
  | 'gear';

export interface MurphyProps {
  mood: MurphyMood;
  /** Width and height, in px: the mascot is square. */
  size: number;
  /**
   * `true` (the default) when the mascot stands alone: it is an image that says its mood. `false`
   * when what holds it already speaks for Murphy (a reply): it is then hidden from screen readers.
   */
  accessible?: boolean;
  /** What it holds while it works (`travaille` only): a magnifier by default. */
  accessory?: MurphyAccessory | undefined;
}

/** What a screen reader says of the mascot, by mood. */
export const MURPHY_LABELS: Readonly<Record<MurphyMood, string>> = Object.freeze({
  content: 'Murphy est content',
  reflechit: 'Murphy réfléchit',
  oups: 'Murphy a eu un souci',
  dodo: 'Murphy fait dodo',
  travaille: 'Murphy travaille',
});

// Drawn on a 100 × 100 grid: a rounded bubble with a tail at the bottom left, centred, its face
// centred on x = 50. Strokes and eyes are thick enough to read at 24 px.
const VIEW_BOX = '0 0 100 100';
// The « z » of `dodo` sits above the bubble: the grid grows upwards (and sideways, to stay square).
const DODO_VIEW_BOX = '-9 -18 118 118';

const STROKE = {
  stroke: mascotColors.face,
  strokeWidth: 6.5,
  strokeLinecap: 'round',
  fill: 'none',
} as const;

/** Two round eyes, the left one at (x, y), 24 apart. */
function eyes(x: number, y: number, r: number): ReactElement {
  return (
    <>
      <Circle cx={x} cy={y} r={r} fill={mascotColors.face} />
      <Circle cx={x + 24} cy={y} r={r} fill={mascotColors.face} />
    </>
  );
}

const cheeks = (
  <>
    <Circle cx={25} cy={50} r={6} fill={mascotColors.cheek} />
    <Circle cx={75} cy={50} r={6} fill={mascotColors.cheek} />
  </>
);

const FACES: Record<MurphyMood, ReactElement> = {
  content: (
    <G>
      {eyes(38, 38, 7)}
      <Path d="M41 50 Q50 60 59 50" {...STROKE} />
      {cheeks}
    </G>
  ),
  // Eyes up and to the side, mouth flat: thinking.
  reflechit: (
    <G>
      {eyes(41, 33, 7)}
      <Path d="M45 52 L55 52" {...STROKE} />
      {cheeks}
    </G>
  ),
  // Smaller eyes, a frown, no cheeks.
  oups: (
    <G>
      {eyes(38, 40, 6)}
      <Path d="M41 57 Q50 48 59 57" {...STROKE} />
    </G>
  ),
  // Eyes down towards what it holds, a small smile: busy.
  travaille: (
    <G>
      {eyes(40, 36, 6.5)}
      <Path d="M45 51 Q50 55 55 51" {...STROKE} />
      {cheeks}
    </G>
  ),
  // Closed eyes, and a « z » above the bubble.
  dodo: (
    <G>
      <Path d="M30 39 Q38 46 46 39 M54 39 Q62 46 70 39" {...STROKE} />
      <Path d="M47 53 L53 53" {...STROKE} />
      {cheeks}
      <Path
        d="M86 -15 H101 L86 -1 H101"
        stroke={mascotColors.sleep}
        strokeWidth={5}
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      />
    </G>
  ),
};

/** The lines of an accessory: light, on the ground of the screen and on the bubble. */
const TOOL_STROKE = {
  stroke: mascotColors.tool,
  strokeWidth: 6,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
} as const;
const TOOL_LINE = { ...TOOL_STROKE, fill: 'none' } as const;
/** A closed shape of an accessory: dark inside, so it stands out on the bubble. */
const TOOL_SHAPE = { ...TOOL_STROKE, fill: mascotColors.toolFill } as const;

/** A pair of glasses on the eyes of `travaille`: clear lenses, or dark ones in the sun. */
function glasses(lens: 'clear' | 'dark'): ReactElement {
  const frame = lens === 'clear' ? TOOL_LINE : TOOL_SHAPE;
  return (
    <G>
      <Circle cx={40} cy={36} r={11} {...frame} />
      <Circle cx={64} cy={36} r={11} {...frame} />
      <Path d="M51 35 Q52 32 53 35 M29 34 L18 30 M75 34 L86 30" {...TOOL_LINE} />
    </G>
  );
}

// Drawn at the bottom right of the bubble, where a hand would hold them, except the glasses.
const ACCESSORY_DRAWINGS: Record<MurphyAccessory, ReactElement> = {
  magnifier: (
    <G>
      <Circle cx={72} cy={66} r={13} {...TOOL_SHAPE} />
      <Path d="M81 75 L93 87" {...TOOL_LINE} strokeWidth={8} />
    </G>
  ),
  binoculars: (
    <G>
      <Path d="M64 62 H82" {...TOOL_LINE} strokeWidth={8} />
      <Circle cx={62} cy={76} r={10} {...TOOL_SHAPE} />
      <Circle cx={84} cy={76} r={10} {...TOOL_SHAPE} />
    </G>
  ),
  book: (
    <G>
      <Path d="M56 64 Q66 58 76 64 Q86 58 96 64 V88 Q86 82 76 88 Q66 82 56 88 Z" {...TOOL_SHAPE} />
      <Path d="M76 64 V88" {...TOOL_LINE} />
    </G>
  ),
  newspaper: (
    <G>
      {/* A page from (58, 56) to (94, 90), with corners of radius 4. */}
      <Path
        d="M62 56 H90 A4 4 0 0 1 94 60 V86 A4 4 0 0 1 90 90 H62 A4 4 0 0 1 58 86 V60 A4 4 0 0 1 62 56 Z"
        {...TOOL_SHAPE}
      />
      <Path d="M65 66 H87 M65 74 H87 M65 82 H79" {...TOOL_LINE} strokeWidth={4} />
    </G>
  ),
  glasses: glasses('clear'),
  umbrella: (
    <G>
      <Path d="M56 72 A20 20 0 0 1 96 72 Z" {...TOOL_SHAPE} />
      <Path d="M76 72 V90 Q76 96 70 94" {...TOOL_LINE} />
    </G>
  ),
  cloud: (
    <Path
      d="M62 90 H88 A10 10 0 0 0 87 70 A13 13 0 0 0 63 73 A9 9 0 0 0 62 90 Z"
      {...TOOL_STROKE}
      strokeWidth={3}
      fill={mascotColors.tool}
    />
  ),
  sunglasses: glasses('dark'),
  watch: (
    <G>
      <Path d="M76 52 V58 M76 88 V94" {...TOOL_LINE} strokeWidth={9} />
      <Circle cx={76} cy={73} r={15} {...TOOL_SHAPE} />
      <Path d="M76 65 V73 L82 77" {...TOOL_LINE} strokeWidth={4} />
    </G>
  ),
  hourglass: (
    <G>
      <Path d="M65 56 H87 L76 74 L87 92 H65 L76 74 Z" {...TOOL_SHAPE} strokeWidth={5} />
      <Path d="M60 56 H92 M60 92 H92" {...TOOL_LINE} />
      <Path d="M70 90 L76 83 L82 90 Z" fill={mascotColors.tool} />
    </G>
  ),
  wrench: (
    <G>
      <Path d="M62 92 L80 74" {...TOOL_LINE} strokeWidth={9} />
      <Path d="M78 60 A12 12 0 1 0 94 76" {...TOOL_LINE} strokeWidth={7} />
    </G>
  ),
  gear: (
    <G>
      <Path
        d="M78 56 V62 M78 86 V92 M60 74 H66 M90 74 H96 M65 61 L69 65 M87 83 L91 87 M65 87 L69 83 M87 65 L91 61"
        {...TOOL_LINE}
      />
      <Circle cx={78} cy={74} r={11} {...TOOL_SHAPE} />
      <Circle cx={78} cy={74} r={3.5} fill={mascotColors.tool} />
    </G>
  ),
};

/** How far the mascot tilts each way while it works, and how long one swing takes. */
const WOBBLE_DEGREES = 6;
const WOBBLE_MS = 450;
const WOBBLE_PAUSE_MS = 900;

/**
 * Tilts what it holds gently to and fro, again and again: the mascot at work. Still when the
 * system asks for fewer animations.
 */
function Wobble({ children }: { children: ReactNode }) {
  const reduceMotion = useReducedMotion();
  const [turn] = useState(() => new Animated.Value(0));
  useEffect(() => {
    turn.setValue(0);
    if (reduceMotion) return undefined;
    const swing = (toValue: number, duration: number) =>
      Animated.timing(turn, { toValue, duration, useNativeDriver: true });
    const animation = Animated.loop(
      Animated.sequence([
        swing(1, WOBBLE_MS / 2),
        swing(-1, WOBBLE_MS),
        swing(0, WOBBLE_MS / 2),
        Animated.delay(WOBBLE_PAUSE_MS),
      ]),
    );
    animation.start();
    return () => {
      animation.stop();
    };
  }, [turn, reduceMotion]);
  const rotate = turn.interpolate({
    inputRange: [-1, 1],
    outputRange: [`-${String(WOBBLE_DEGREES)}deg`, `${String(WOBBLE_DEGREES)}deg`],
  });
  return <Animated.View style={{ transform: [{ rotate }] }}>{children}</Animated.View>;
}

/**
 * The mascot: a purple speech bubble with a face for each mood. It is provisional (spec §3.1):
 * everything about it stays in this component, so it can be redrawn without touching the screens.
 */
export const Murphy = memo(function Murphy({
  mood,
  size,
  accessible = true,
  accessory = 'magnifier',
}: MurphyProps) {
  const drawing = (
    <Svg width={size} height={size} viewBox={mood === 'dodo' ? DODO_VIEW_BOX : VIEW_BOX}>
      <G fill={mascotColors.body}>
        {/* A rounded rectangle, from (6, 6) to (94, 74), with corners of radius 26. */}
        <Path d="M32 6 H68 A26 26 0 0 1 94 32 V48 A26 26 0 0 1 68 74 H32 A26 26 0 0 1 6 48 V32 A26 26 0 0 1 32 6 Z" />
        <Path d="M22 66 L16 94 L46 72 Z" />
      </G>
      {FACES[mood]}
      {mood === 'travaille' && (
        <G testID={`murphy-accessory-${accessory}`}>{ACCESSORY_DRAWINGS[accessory]}</G>
      )}
    </Svg>
  );
  return (
    <View
      testID={`murphy-${mood}`}
      {...(accessible
        ? { accessible, accessibilityRole: 'image', accessibilityLabel: MURPHY_LABELS[mood] }
        : {
            accessible,
            accessibilityElementsHidden: true,
            importantForAccessibility: 'no-hide-descendants',
          })}
      style={{ width: size, height: size }}
    >
      {mood === 'travaille' ? <Wobble>{drawing}</Wobble> : drawing}
    </View>
  );
});
