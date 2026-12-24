import type { LucideIcon } from 'lucide-react-native';
import { StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, Polyline } from 'react-native-svg';

import {
  progressRowLabel,
  type ProgressLine,
  type ProgressLineKind,
  type ProgressTrend,
} from '../format/trainingProgress';
import { colors, fontFamily, fontSize, iconSize, spacing } from '../theme';
import { HIDDEN } from './common';
import { Icon } from './Icon';
import { ArrowDown, ArrowUp, Dumbbell, Footprints, PersonStanding, Timer } from './icons';
import { IconTile, trainingStyles } from './TrainingParts';

/** The icon of each kind of line (mockup, part 2): with a load, body weight, timed, the runs. */
const KIND_ICONS: Record<ProgressLineKind, LucideIcon> = {
  load: Dumbbell,
  reps: PersonStanding,
  duration: Timer,
  run: Footprints,
};

/** The mini-curve of the mockup: 64 × 28 px, its line kept off the edges. */
const SPARK_WIDTH = 64;
const SPARK_HEIGHT = 28;
const SPARK_PAD_X = 3;
const SPARK_PAD_Y = 4;

/**
 * The mini-curve of a line, the oldest value at left, the highest at the top: a single value is
 * a dot at the right end, as in the mockup. Nothing without a value. Hidden from screen readers:
 * the line says its last value and its trend.
 */
export function Sparkline({ values }: { values: readonly number[] }) {
  if (values.length === 0) return null;
  const min = Math.min(...values);
  const span = Math.max(...values) - min;
  const step = values.length > 1 ? (SPARK_WIDTH - 2 * SPARK_PAD_X) / (values.length - 1) : 0;
  const points = values.map((value, index) => ({
    x: values.length > 1 ? SPARK_PAD_X + index * step : SPARK_WIDTH - SPARK_PAD_X,
    y:
      span === 0
        ? SPARK_HEIGHT / 2
        : SPARK_PAD_Y + ((min + span - value) / span) * (SPARK_HEIGHT - 2 * SPARK_PAD_Y),
  }));
  const [only] = points;
  return (
    <Svg testID="progress-sparkline" width={SPARK_WIDTH} height={SPARK_HEIGHT} {...HIDDEN}>
      {points.length === 1 && only !== undefined ? (
        <Circle cx={only.x} cy={only.y} r={3} fill={colors.accent} />
      ) : (
        <Polyline
          points={points.map(({ x, y }) => `${String(x)},${String(y)}`).join(' ')}
          fill="none"
          stroke={colors.accent}
          strokeWidth={2.5}
          strokeLinejoin="round"
          strokeLinecap="round"
        />
      )}
    </Svg>
  );
}

const TREND_COLORS: Record<ProgressTrend['tone'], string> = {
  better: colors.success,
  worse: colors.danger,
  same: colors.textSecondary,
  first: colors.textSecondary,
};

/** The trend under the last value: a green arrow up, a red one down, or grey without arrow. */
function Trend({ trend }: { trend: ProgressTrend }) {
  const color = TREND_COLORS[trend.tone];
  const arrow = trend.tone === 'better' ? ArrowUp : trend.tone === 'worse' ? ArrowDown : null;
  return (
    <View style={styles.trend}>
      {arrow !== null && <Icon icon={arrow} size={iconSize.row} color={color} />}
      <Text style={[styles.trendText, { color }]}>{trend.text}</Text>
    </View>
  );
}

/**
 * A line of the progress (mockup, parts 1 and 2): the icon of its kind, its name and its measure
 * (with the count of sessions on the Progrès screen), its mini-curve, its last value and its
 * trend. Said in one go to screen readers.
 */
export function ProgressRow({ line, withCount }: { line: ProgressLine; withCount: boolean }) {
  return (
    <View
      testID="progress-row"
      accessible
      accessibilityLabel={progressRowLabel(line)}
      style={trainingStyles.row}
    >
      <IconTile icon={KIND_ICONS[line.kind]} />
      <View style={trainingStyles.rowTexts}>
        <Text numberOfLines={1} style={trainingStyles.rowName}>
          {line.name}
        </Text>
        <Text style={trainingStyles.rowMeta}>
          {withCount ? `${line.measure} · ${line.count}` : line.measure}
        </Text>
      </View>
      <Sparkline values={line.values} />
      {line.value !== null && line.trend !== null && (
        <View style={styles.value}>
          <Text style={styles.valueText}>{line.value}</Text>
          <Trend trend={line.trend} />
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  value: { minWidth: 64, alignItems: 'flex-end' },
  valueText: { color: colors.textStrong, fontFamily: fontFamily.bold, fontSize: fontSize.body },
  trend: { flexDirection: 'row', alignItems: 'center', gap: spacing[1] / 2 },
  trendText: { fontFamily: fontFamily.medium, fontSize: 12 },
});
