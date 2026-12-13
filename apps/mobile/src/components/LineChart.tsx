import { StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, Polyline } from 'react-native-svg';

import { colors, fontFamily, spacing } from '../theme';
import { HIDDEN } from './common';

/** The drawing's own units: the chart is scaled to the width of its place, its height kept. */
const WIDTH = 300;
const PAD_X = 10;
const PAD_Y = 8;

export interface LineChartProps {
  /** The values, the oldest first. */
  values: readonly number[];
  /** The value at the bottom and at the top of the chart. */
  min: number;
  max: number;
  /** The colour of the line and its dots. */
  color: string;
  /** What the chart shows, said to screen readers: « De 10 kg à 16 kg en 4 séances ». */
  label: string;
  /** Written under the start and the end of the curve: « 10 kg », « 16 kg ». */
  startLabel?: string;
  endLabel?: string;
  /** In px. */
  height: number;
  /** Draws a dot on each value, as the curve of the progress in the mockup. */
  dots?: boolean;
}

/**
 * A small curve, as the mockup of the training draws them (sections 1 and 6): one line, a dot per
 * value when asked, and a label under each of its ends. Said to screen readers as one image, by `label`.
 */
export function LineChart({
  values,
  min,
  max,
  color,
  label,
  startLabel,
  endLabel,
  height,
  dots = false,
}: LineChartProps) {
  const span = max - min || 1;
  const step = values.length > 1 ? (WIDTH - 2 * PAD_X) / (values.length - 1) : 0;
  const points = values.map((value, index) => ({
    x: values.length > 1 ? PAD_X + index * step : WIDTH / 2,
    y: PAD_Y + ((max - value) / span) * (height - 2 * PAD_Y),
  }));
  return (
    <View accessible accessibilityRole="image" accessibilityLabel={label}>
      <Svg
        width="100%"
        height={height}
        viewBox={`0 0 ${String(WIDTH)} ${String(height)}`}
        {...HIDDEN}
      >
        <Polyline
          points={points.map(({ x, y }) => `${String(x)},${String(y)}`).join(' ')}
          fill="none"
          stroke={color}
          strokeWidth={3}
          strokeLinejoin="round"
          strokeLinecap="round"
        />
        {(dots || points.length === 1) &&
          points.map(({ x, y }, index) => <Circle key={index} cx={x} cy={y} r={4} fill={color} />)}
      </Svg>
      {(startLabel !== undefined || endLabel !== undefined) && (
        <View style={styles.labels}>
          <Text style={styles.label}>{startLabel}</Text>
          <Text style={styles.label}>{endLabel}</Text>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  labels: { flexDirection: 'row', justifyContent: 'space-between', gap: spacing[2] },
  label: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: 11,
  },
});
