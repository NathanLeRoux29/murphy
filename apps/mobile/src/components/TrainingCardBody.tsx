import type { TrainingCard } from '@murphy/shared';
import type { LucideIcon } from 'lucide-react-native';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import {
  trainingBody,
  type TrainingLine,
  type TrainingLineTone,
  type TrainingPlanItem,
} from '../format/trainingCard';
import { colors, fontFamily, fontSize, iconSize, MIN_TOUCH, spacing } from '../theme';
import { commonStyles, HIDDEN } from './common';
import { Icon } from './Icon';
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  Dot,
  Plus,
  SquarePen,
  TriangleAlert,
  X,
} from './icons';

/**
 * The body of a card of Murphy's training tools (maquette de l'étape Entraînement, sections 4, 5,
 * 7 et 8): the bold line of what it acts on, then its lines — the changes in green when they add,
 * in yellow when they take away, postpone or remove, a neutral dot when neither, a check for a
 * session kept, a pain above 5 out of 10 in red, each with its icon and read as a whole by screen
 * readers, never by its color alone —, a phase whose sentence a card adds with a green plus, a
 * value before struck out above the new one, what a phase works on in discreet under it, the note
 * of the agenda, the sessions it plans on demand, and the profile it replaces and the program it
 * archives written out in yellow above the buttons. Plain
 * text, always, never cut: the texts that carry the words of the model or the server (`-title`,
 * `-line-N-text`, `-line-N-old`, `-line-N-sub`, `-plan-text`, `-warn-text`) are shown as written,
 * arrows and signs included.
 */

/** The icon and the color of each tone; `null`: a plain line, no icon. */
const TONES: Record<
  TrainingLineTone,
  { icon: LucideIcon; color: string; iconColor: string } | null
> = {
  plain: null,
  added: { icon: Plus, color: colors.textStrong, iconColor: colors.success },
  up: { icon: ArrowUp, color: colors.success, iconColor: colors.success },
  down: { icon: ArrowDown, color: colors.warning, iconColor: colors.warning },
  same: { icon: Dot, color: colors.text, iconColor: colors.textSecondary },
  kept: { icon: Check, color: colors.text, iconColor: colors.textSecondary },
  postponed: { icon: ArrowRight, color: colors.warning, iconColor: colors.warning },
  removed: { icon: X, color: colors.warning, iconColor: colors.warning },
  revised: { icon: SquarePen, color: colors.text, iconColor: colors.textSecondary },
  high: { icon: TriangleAlert, color: colors.danger, iconColor: colors.danger },
};

export interface TrainingCardBodyProps {
  /** Prefixes the test ids: `<testID>-line-1`, `<testID>-warn`, `<testID>-plan`… */
  testID: string;
  card: TrainingCard;
  /** Struck out in grey: cancelled, or what it acted on is gone. Screen readers hear it elsewhere. */
  struck?: boolean;
  /** The title is said elsewhere (the heading of the card): screen readers skip it here. */
  titleHidden?: boolean;
}

function Line({ testID, line }: { testID: string; line: TrainingLine }) {
  const tone = TONES[line.tone];
  const color = tone?.color ?? (line.old === undefined ? colors.text : colors.textStrong);
  return (
    <View testID={testID} accessible accessibilityLabel={line.label} style={styles.line}>
      {tone !== null && (
        <View style={styles.icon}>
          <Icon
            icon={tone.icon}
            size={iconSize.small}
            color={tone.iconColor}
            testID={`${testID}-icon`}
          />
        </View>
      )}
      <View style={styles.lineText}>
        {line.old !== undefined && (
          <Text testID={`${testID}-old`} style={[styles.text, styles.old]}>
            {line.old}
          </Text>
        )}
        <Text
          testID={`${testID}-text`}
          style={[styles.text, line.old !== undefined && styles.newText, { color }]}
        >
          {line.text}
        </Text>
        {line.sub !== undefined && (
          <Text testID={`${testID}-sub`} style={styles.sub}>
            {line.sub}
          </Text>
        )}
      </View>
    </View>
  );
}

/** A session planned; each of its texts is `<testID>-text`: it carries the model's words. */
function PlanSession({ testID, session }: { testID: string; session: TrainingPlanItem }) {
  const textID = `${testID}-text`;
  return (
    <View style={styles.session}>
      <View accessible accessibilityLabel={session.label}>
        <Text testID={textID} style={styles.sessionWhen}>
          {session.when}
        </Text>
        <Text testID={textID} style={styles.sessionTitle}>
          {session.title}
        </Text>
      </View>
      {session.details.map((detail, index) => (
        // Their place is their key: the plan never changes under a card.
        <Text key={index} testID={textID} style={styles.sessionDetail}>
          {detail}
        </Text>
      ))}
    </View>
  );
}

export function TrainingCardBody({
  testID,
  card,
  struck = false,
  titleHidden = false,
}: TrainingCardBodyProps) {
  const body = trainingBody(card);
  const [open, setOpen] = useState(false);
  const { plan } = body;
  const toggleLabel =
    plan === null ? '' : open ? plan.toggle.replace(/^Voir/u, 'Masquer') : plan.toggle;
  return (
    <>
      <Text
        testID={`${testID}-title`}
        style={[styles.title, struck && commonStyles.struck]}
        {...(titleHidden && HIDDEN)}
      >
        {body.title}
      </Text>
      {body.lines.length > 0 && (
        <View style={styles.lines}>
          {body.lines.map((line, index) => (
            <Line key={index} testID={`${testID}-line-${String(index + 1)}`} line={line} />
          ))}
        </View>
      )}
      {body.note !== null && <Text style={styles.note}>{body.note}</Text>}
      {plan !== null && (
        <>
          <Pressable
            testID={`${testID}-plan-toggle`}
            accessibilityRole="button"
            accessibilityLabel={toggleLabel}
            accessibilityState={{ expanded: open }}
            style={styles.toggle}
            onPress={() => {
              setOpen(!open);
            }}
          >
            <Text style={styles.toggleText}>{toggleLabel}</Text>
            <Icon
              icon={open ? ChevronDown : ChevronRight}
              size={iconSize.small}
              color={colors.accent}
            />
          </Pressable>
          {open && (
            <View testID={`${testID}-plan`} style={styles.plan}>
              {plan.sessions.map((session, index) => (
                <PlanSession key={index} testID={`${testID}-plan`} session={session} />
              ))}
            </View>
          )}
        </>
      )}
      {body.warning !== null && (
        <View testID={`${testID}-warn`} accessible style={styles.warn}>
          <View style={styles.warnIcon}>
            <Icon icon={TriangleAlert} size={iconSize.small} color={colors.warning} />
          </View>
          <Text testID={`${testID}-warn-text`} style={styles.warnText}>
            {body.warning}
          </Text>
        </View>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  title: { color: colors.textStrong, fontFamily: fontFamily.bold, fontSize: fontSize.body },
  lines: { gap: spacing[1] },
  line: { flexDirection: 'row', gap: spacing[2], alignItems: 'flex-start' },
  icon: { width: iconSize.small, marginTop: 2 },
  lineText: { flexShrink: 1, gap: 2 },
  text: { color: colors.text, fontFamily: fontFamily.regular, fontSize: fontSize.caption + 1 },
  old: { color: colors.textSecondary, textDecorationLine: 'line-through' },
  newText: { fontFamily: fontFamily.semiBold },
  sub: { color: colors.textSecondary, fontFamily: fontFamily.regular, fontSize: fontSize.caption },
  note: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
  toggle: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: spacing[1],
    minHeight: MIN_TOUCH,
  },
  toggleText: { color: colors.accent, fontFamily: fontFamily.semiBold, fontSize: fontSize.caption },
  plan: { gap: spacing[2] },
  session: { gap: 2 },
  sessionWhen: {
    color: colors.textSecondary,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.caption,
  },
  sessionTitle: {
    color: colors.textStrong,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.caption + 1,
  },
  sessionDetail: {
    color: colors.text,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
  warn: {
    flexDirection: 'row',
    gap: spacing[2],
    alignItems: 'flex-start',
    backgroundColor: colors.warningBackground,
    borderRadius: 8,
    paddingHorizontal: spacing[2] + 2,
    paddingVertical: spacing[2],
  },
  warnIcon: { width: iconSize.small, marginTop: 1 },
  warnText: {
    flexShrink: 1,
    color: colors.warning,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.caption,
  },
});
