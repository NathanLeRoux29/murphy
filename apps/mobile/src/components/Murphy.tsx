import { memo, type ReactElement } from 'react';
import { View } from 'react-native';
import Svg, { Circle, G, Path } from 'react-native-svg';

import { mascotColors } from '../theme';

/** The moods of the mascot (spec §3.1). */
export type MurphyMood = 'content' | 'reflechit' | 'oups' | 'dodo';

export interface MurphyProps {
  mood: MurphyMood;
  /** Width and height, in px: the mascot is square. */
  size: number;
}

const LABELS: Record<MurphyMood, string> = {
  content: 'Murphy est content',
  reflechit: 'Murphy réfléchit',
  oups: 'Murphy a eu un souci',
  dodo: 'Murphy fait dodo',
};

// Drawn on a 100 × 100 grid: a rounded bubble with a tail at the bottom left, its face centred
// on x = 46.
const STROKE = {
  stroke: mascotColors.face,
  strokeWidth: 5,
  strokeLinecap: 'round',
  fill: 'none',
} as const;

const cheeks = (
  <G fill={mascotColors.cheek}>
    <Circle cx={24} cy={57} r={5} />
    <Circle cx={68} cy={57} r={5} />
  </G>
);

const FACES: Record<MurphyMood, ReactElement> = {
  content: (
    <G>
      <G fill={mascotColors.face}>
        <Circle cx={34} cy={44} r={5.5} />
        <Circle cx={58} cy={44} r={5.5} />
      </G>
      <Path d="M38 55 Q46 63 54 55" {...STROKE} />
      {cheeks}
    </G>
  ),
  // Eyes up and to the side, mouth flat: thinking.
  reflechit: (
    <G>
      <G fill={mascotColors.face}>
        <Circle cx={37} cy={39} r={5.5} />
        <Circle cx={61} cy={39} r={5.5} />
      </G>
      <Path d="M41 58 L51 58" {...STROKE} />
      {cheeks}
    </G>
  ),
  // Small eyes, frown, no cheeks.
  oups: (
    <G>
      <G fill={mascotColors.face}>
        <Circle cx={34} cy={45} r={4.5} />
        <Circle cx={58} cy={45} r={4.5} />
      </G>
      <Path d="M38 61 Q46 53 54 61" {...STROKE} />
    </G>
  ),
  // Closed eyes, and a « z » above the bubble.
  dodo: (
    <G>
      <Path d="M28 44 Q34 49 40 44 M52 44 Q58 49 64 44" {...STROKE} />
      <Path d="M43 58 L49 58" {...STROKE} />
      {cheeks}
      <Path
        testID="murphy-sleep"
        d="M80 4 H94 L80 16 H94"
        stroke={mascotColors.sleep}
        strokeWidth={4}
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
export const Murphy = memo(function Murphy({ mood, size }: MurphyProps) {
  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={LABELS[mood]}
      style={{ width: size, height: size }}
    >
      <Svg width={size} height={size} viewBox="0 0 100 100">
        <G fill={mascotColors.body}>
          {/* A rounded rectangle, from (6, 18) to (86, 78), with corners of radius 24. */}
          <Path d="M30 18 H62 A24 24 0 0 1 86 42 V54 A24 24 0 0 1 62 78 H30 A24 24 0 0 1 6 54 V42 A24 24 0 0 1 30 18 Z" />
          <Path d="M20 70 L14 94 L42 76 Z" />
        </G>
        {FACES[mood]}
      </Svg>
    </View>
  );
});
