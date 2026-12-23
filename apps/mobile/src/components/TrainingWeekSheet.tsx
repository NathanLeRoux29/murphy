import type { TrainingProfile } from '@murphy/shared';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import {
  phaseRankLabel,
  programWeekState,
  weekSheetComing,
  weekSheetDays,
  type ProgramPosition,
} from '../format/training';
import { colors, fontFamily, fontSize, iconSize, radii, spacing, trainingColors } from '../theme';
import { BottomSheet } from './BottomSheet';
import { Icon } from './Icon';
import { Clock, Flag } from './icons';
import { StartDiscussionButton } from './StartDiscussionButton';

export interface TrainingWeekSheetProps {
  position: ProgramPosition;
  /** The day and the hour of the review; Sunday at 19 h without a profile. */
  profile: TrainingProfile | null;
  weekNumber: number;
  onClose: () => void;
  /** « Voir dans l’Historique »: the tab « Historique », on this week. */
  onShowHistory: (weekNumber: number) => void;
}

/**
 * The sheet of a week of the program (#472, spec « La feuille d’une semaine », mockup section 2):
 * its dates, its phase and its rank there, what the phase works on, and for a week to come when
 * its sessions arrive — at the review of the week before. Nothing is made up: neither sessions nor
 * distances, only what the program already knows. A week to come opens a discussion about it, a
 * week done its history, the current week its sessions, just under the card.
 */
export function TrainingWeekSheet({
  position,
  profile,
  weekNumber,
  onClose,
  onShowHistory,
}: TrainingWeekSheetProps) {
  const { program } = position;
  const phase = program.phases.find(
    ({ startWeek, endWeek }) => startWeek <= weekNumber && weekNumber <= endWeek,
  );
  const rank = phaseRankLabel(program, weekNumber);
  const coming = weekSheetComing(position, profile, weekNumber);
  const state = programWeekState(position, weekNumber);
  return (
    <BottomSheet
      testID="training-week-sheet"
      title={`Semaine ${String(weekNumber)}`}
      subtitle={weekSheetDays(position, weekNumber)}
      onClose={onClose}
    >
      {rank !== null && (
        <View style={styles.chip}>
          <Icon icon={Flag} size={iconSize.step} color={colors.accent} />
          <Text style={styles.chipText}>{rank}</Text>
        </View>
      )}
      {phase !== undefined && (
        <View>
          <Text style={styles.key}>Ce qu’elle travaille</Text>
          <Text style={phase.focus === null ? styles.none : styles.focus}>
            {phase.focus ?? 'Pas encore décrite.'}
          </Text>
        </View>
      )}
      {coming !== null && (
        <View style={styles.soon}>
          <Icon icon={Clock} size={18} color={colors.accent} />
          <Text testID="training-week-coming" style={styles.soonText}>
            {coming.map((part, index) =>
              part.strong ? (
                <Text key={index} style={styles.strong}>
                  {part.text}
                </Text>
              ) : (
                part.text
              ),
            )}
          </Text>
        </View>
      )}
      {state === 'upcoming' && (
        <StartDiscussionButton
          label="En parler avec Murphy"
          message={`Parle-moi de la semaine ${String(weekNumber)} de mon programme.`}
          onStarted={onClose}
        />
      )}
      {state === 'done' && (
        <SheetButton
          label="Voir dans l’Historique"
          primary
          onPress={() => {
            onClose();
            onShowHistory(weekNumber);
          }}
        />
      )}
      {state === 'current' && <SheetButton label="Voir ses séances" primary onPress={onClose} />}
      <SheetButton testID="training-week-sheet-close" label="Fermer" onPress={onClose} />
    </BottomSheet>
  );
}

/** A wide button of the sheet, 48 px high: violet, or outlined (`primary` false). */
function SheetButton({
  label,
  primary = false,
  onPress,
  testID,
}: {
  label: string;
  primary?: boolean;
  onPress: () => void;
  /** For the end-to-end flows. */
  testID?: string;
}) {
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={[styles.button, primary ? styles.primary : styles.secondary]}
      onPress={onPress}
    >
      <Text style={[styles.buttonText, primary && styles.primaryText]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderWidth: 1,
    borderColor: trainingColors.goalLine,
    borderRadius: 999,
    backgroundColor: trainingColors.todayRow,
  },
  chipText: { color: colors.text, fontFamily: fontFamily.semiBold, fontSize: fontSize.caption },
  key: {
    color: colors.textSecondary,
    fontFamily: fontFamily.bold,
    fontSize: 12,
    letterSpacing: 0.5,
    textTransform: 'uppercase',
  },
  focus: {
    marginTop: 2,
    color: colors.text,
    fontFamily: fontFamily.regular,
    fontSize: 15,
    lineHeight: 22,
  },
  none: {
    marginTop: 2,
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: 15,
    fontStyle: 'italic',
  },
  soon: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    paddingHorizontal: spacing[3],
    paddingVertical: 10,
    borderRadius: radii.card,
    backgroundColor: colors.accentDim,
  },
  soonText: {
    flex: 1,
    color: colors.text,
    fontFamily: fontFamily.regular,
    fontSize: 14,
    lineHeight: 20,
  },
  strong: { color: colors.textStrong, fontFamily: fontFamily.bold },
  button: {
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing[4],
    borderRadius: radii.card,
  },
  primary: { backgroundColor: colors.accent },
  secondary: { borderWidth: 1, borderColor: colors.borderStrong },
  buttonText: {
    color: colors.textStrong,
    fontFamily: fontFamily.bold,
    fontSize: fontSize.body,
    textAlign: 'center',
  },
  primaryText: { color: colors.onPrimaryButton },
});
