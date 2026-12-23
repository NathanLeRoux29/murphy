import { StyleSheet, Text, View } from 'react-native';

import {
  programWeekState,
  timelineGroups,
  timelineLabel,
  type ProgramPosition,
  type ProgramWeekState,
} from '../format/training';
import { colors, fontFamily, spacing, trainingColors } from '../theme';

/** The narrowest group of the timeline, so that the name of a short phase still shows. */
const MIN_GROUP_WIDTH = 54;

/**
 * The timeline of the program (#472, mockup section 1): a cell per week, grouped by phase with
 * the phase's name under it — the weeks done in violet, the current one in white, those to come in
 * grey. It is not touched (its cells are too small): screen readers hear it in one piece, and not
 * at all once the phases show (`hidden`), which say the same.
 */
export function TrainingTimeline({
  position,
  hidden,
}: {
  position: ProgramPosition;
  hidden: boolean;
}) {
  const groups = timelineGroups(position.program);
  const currentGroup = groups.find((group) =>
    group.weeks.some((week) => programWeekState(position, week) === 'current'),
  );
  return (
    <View
      testID="training-timeline"
      accessible={!hidden}
      accessibilityLabel={timelineLabel(position)}
      accessibilityElementsHidden={hidden}
      importantForAccessibility={hidden ? 'no-hide-descendants' : 'yes'}
      style={styles.timeline}
    >
      {groups.map((group) => (
        <View key={group.weeks[0]} style={[styles.group, { flexGrow: group.weeks.length }]}>
          <View style={styles.cells}>
            {group.weeks.map((week) => (
              <View
                key={week}
                testID={`training-timeline-week-${String(week)}`}
                style={[styles.cell, cellStyles[programWeekState(position, week)]]}
              />
            ))}
          </View>
          {group.name !== null && (
            <Text
              numberOfLines={1}
              style={[styles.name, group === currentGroup && styles.nameCurrent]}
            >
              {group.name}
            </Text>
          )}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  timeline: { flexDirection: 'row', gap: 6, marginTop: spacing[2] },
  group: { flexBasis: 0, minWidth: MIN_GROUP_WIDTH, gap: 3 },
  cells: { flexDirection: 'row', gap: 2 },
  cell: { flex: 1, height: 8, borderRadius: 3 },
  name: { color: colors.textSecondary, fontFamily: fontFamily.regular, fontSize: 11 },
  nameCurrent: { color: colors.textStrong, fontFamily: fontFamily.bold },
});

const cellStyles = StyleSheet.create<Record<ProgramWeekState, object>>({
  done: { backgroundColor: colors.accent },
  current: { backgroundColor: colors.textStrong },
  upcoming: { backgroundColor: trainingColors.timelineUpcoming },
});
