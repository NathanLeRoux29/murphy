import { memo, type ReactElement } from 'react';
import { View } from 'react-native';
import Svg, { Circle, G, Path } from 'react-native-svg';

import { mascotColors } from '../theme';

/** The moods of the mascot (spec §3.1), and `travaille` while a tool runs (plan B). */
export type MurphyMood = 'content' | 'reflechit' | 'oups' | 'dodo' | 'travaille';

export interface MurphyProps {
  mood: MurphyMood;
  /** Width and height, in px: the mascot is square. */
  size: number;
  /**
   * `true` (the default) when the mascot stands alone: it is an image that says its mood. `false`
   * when what holds it already speaks for Murphy (a reply): it is then hidden from screen readers.
   */
  accessible?: boolean;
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
  // A magnifying glass held over the right eye, which looks bigger through it; mouth flat.
  travaille: (
    <G>
      <Circle cx={38} cy={36} r={6} fill={mascotColors.face} />
      <Circle cx={62} cy={36} r={8} fill={mascotColors.face} />
      <Circle cx={62} cy={36} r={13} {...STROKE} strokeWidth={5} />
      <Path d="M62 49 L62 63" {...STROKE} strokeWidth={7} />
      <Path d="M34 54 L46 54" {...STROKE} />
      {/* The cheeks move aside, clear of the glass. */}
      <Circle cx={24} cy={52} r={6} fill={mascotColors.cheek} />
      <Circle cx={80} cy={54} r={6} fill={mascotColors.cheek} />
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

/**
 * The mascot: a purple speech bubble with a face for each mood. It is provisional (spec §3.1):
 * everything about it stays in this component, so it can be redrawn without touching the screens.
 */
export const Murphy = memo(function Murphy({ mood, size, accessible = true }: MurphyProps) {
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
      <Svg width={size} height={size} viewBox={mood === 'dodo' ? DODO_VIEW_BOX : VIEW_BOX}>
        <G fill={mascotColors.body}>
          {/* A rounded rectangle, from (6, 6) to (94, 74), with corners of radius 26. */}
          <Path d="M32 6 H68 A26 26 0 0 1 94 32 V48 A26 26 0 0 1 68 74 H32 A26 26 0 0 1 6 48 V32 A26 26 0 0 1 32 6 Z" />
          <Path d="M22 66 L16 94 L46 72 Z" />
        </G>
        {FACES[mood]}
      </Svg>
    </View>
  );
});
