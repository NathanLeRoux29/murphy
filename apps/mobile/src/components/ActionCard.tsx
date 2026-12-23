import type { LucideIcon } from 'lucide-react-native';
import { useState, type ReactNode } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';

import type { CardLabel, LabelTone } from '../format/actionCard';
import { colors, fontFamily, fontSize, iconSize, MIN_TOUCH, radii, spacing } from '../theme';
import { commonStyles, HIDDEN } from './common';
import { Icon } from './Icon';
import { Ban, Check, ChevronRight, CircleCheck, CircleDot, X } from './icons';

/** How many lines of the detail show before « Lire tout ». */
const FOLDED_LINES = 3;

const ICON_SIZE = iconSize.small;

/** The colors of a label, on top of its written name. */
const LABEL_COLORS: Record<LabelTone, { color: string; backgroundColor: string }> = {
  bug: { color: colors.danger, backgroundColor: colors.dangerBackground },
  feature: { color: colors.accent, backgroundColor: colors.accentDim },
  talk: { color: colors.warning, backgroundColor: colors.warningBackground },
  scope: { color: colors.text, backgroundColor: colors.userBubble },
};

export interface ActionBodyProps {
  /** Prefixes the test ids: `<testID>-labels`, `<testID>-detail`, `<testID>-more`. */
  testID: string;
  title: string;
  /** A cancelled action: its title struck out in grey. Screen readers hear it from the line. */
  struck?: boolean;
  /** The title is said elsewhere (the heading of the card): screen readers skip it here. */
  titleHidden?: boolean;
  labels: readonly CardLabel[];
  /** The server's text, on several lines: three, until « Lire tout ». */
  detail: string;
}

/** What a card says of its action, in the card and in its detail panel: title, labels, text. */
export function ActionBody({
  testID,
  title,
  struck = false,
  titleHidden = false,
  labels,
  detail,
}: ActionBodyProps) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Text style={[styles.title, struck && commonStyles.struck]} {...(titleHidden && HIDDEN)}>
        {title}
      </Text>
      {labels.length > 0 && (
        // Read as one: « Étiquettes : bug, à discuter, mobile ». Their names are always written.
        <View
          testID={`${testID}-labels`}
          accessible
          accessibilityLabel={`Étiquettes : ${labels.map(({ text }) => text).join(', ')}`}
          style={styles.labels}
        >
          {labels.map(({ text, tone }) => (
            <Text key={text} style={[styles.label, LABEL_COLORS[tone]]}>
              {text}
            </Text>
          ))}
        </View>
      )}
      <Text
        testID={`${testID}-detail`}
        style={styles.detail}
        {...(!open && { numberOfLines: FOLDED_LINES })}
      >
        {detail}
      </Text>
      <Pressable
        testID={`${testID}-more`}
        accessibilityRole="button"
        accessibilityLabel={open ? 'Réduire' : 'Lire tout'}
        style={styles.more}
        onPress={() => {
          setOpen(!open);
        }}
      >
        {open ? (
          <Text style={styles.moreText}>Réduire</Text>
        ) : (
          <View style={styles.moreRow}>
            <Text style={styles.moreText}>Lire tout</Text>
            <Icon icon={ChevronRight} size={iconSize.small} color={colors.accent} />
          </View>
        )}
      </Pressable>
    </>
  );
}

/** The look of a button of the card: the main one is white, a deletion's is a discreet red. */
type CardButtonKind = 'primary' | 'secondary' | 'quiet' | 'danger';

export interface CardButton {
  label: string;
  kind: CardButtonKind;
  testID: string;
  onPress: () => void;
  /** A link out of the app (« Ouvrir dans Gmail »): read as a link, its icon after the label. */
  link?: { icon: LucideIcon };
}

/** What the card says of where the action stands: sending, or not confirmed. */
export interface CardStatus {
  text: string;
  tone: 'busy' | 'failed';
}

export interface ActionCardProps {
  testID: string;
  heading: string;
  /**
   * What screen readers say of the heading, the name of the card: Android ignores the name of a
   * region, not a heading's.
   */
  headerLabel: string;
  /** What the body shows: the server's title, unless `body` draws the rows of an agenda. */
  title?: string;
  labels?: readonly CardLabel[];
  detail?: string;
  /** A reminder before deciding, or `null`. */
  notice: string | null;
  status: CardStatus | null;
  /** Why the last decision failed, or `null`. */
  error: string | null;
  buttons: readonly CardButton[];
  /** Waiting for the server: every button is off. */
  disabled: boolean;
  /**
   * The body drawn instead of `ActionBody`: the rows of a card of the agenda
   * (`CalendarCardBody`), which says its own things.
   */
  body?: ReactNode;
  /** What stands between the body and the reminder: the overlaps, the choice of a scope. */
  extra?: ReactNode;
  /** A deletion: a discreet red border, and its heading icon with it. */
  danger?: boolean;
  /** A slide of a carousel: no margin of its own, the whole height of the slide. */
  flush?: boolean;
  /** Done, the card staying whole (a draft saved in Gmail): its heading green, a check. */
  done?: boolean;
  /**
   * The icon of the heading, instead of the dot: the plug of a tool of a service (maquette MCP),
   * which sets these cards apart from Murphy's own. `testID` names the drawing.
   */
  headingIcon?: { icon: LucideIcon; testID: string };
}

/**
 * The card of an action Murphy proposes, under his reply (mockup A of « signaler »): its heading,
 * which names it (« Nouvelle issue sur le dépôt : bug, titre »), the body (`ActionBody`), a
 * reminder, where it stands and its buttons, each of 44 px. Where it stands is not a live region:
 * the card announces what the action becomes once (`ActionCards`). Generic: the content comes
 * from the action's tool (`actionContent`).
 */
export function ActionCard({
  testID,
  headerLabel,
  heading,
  title,
  labels,
  detail,
  notice,
  status,
  error,
  buttons,
  disabled,
  body,
  extra,
  danger = false,
  flush = false,
  done = false,
  headingIcon,
}: ActionCardProps) {
  return (
    <View
      testID={testID}
      style={[styles.card, danger && styles.dangerCard, flush && styles.flushCard]}
    >
      <View
        accessible
        accessibilityRole="header"
        accessibilityLabel={headerLabel}
        style={styles.heading}
      >
        <Icon
          icon={done ? CircleCheck : (headingIcon?.icon ?? CircleDot)}
          size={ICON_SIZE}
          color={done ? colors.success : danger ? colors.danger : colors.accent}
          {...(!done && headingIcon !== undefined && { testID: headingIcon.testID })}
        />
        <Text style={[styles.headingText, done && styles.headingDone]}>{heading}</Text>
      </View>
      {body ?? (
        <ActionBody
          testID={testID}
          title={title ?? ''}
          titleHidden
          labels={labels ?? []}
          detail={detail ?? ''}
        />
      )}
      {extra}
      {notice !== null && <Text style={styles.notice}>{notice}</Text>}
      {status !== null && (
        <View testID={`${testID}-status`} accessible style={styles.status}>
          {status.tone === 'busy' && <ActivityIndicator size="small" color={colors.accent} />}
          <Text style={[styles.statusText, status.tone === 'failed' && styles.failed]}>
            {status.text}
          </Text>
        </View>
      )}
      <ActionError testID={`${testID}-error`} message={error} />
      <View style={styles.buttons}>
        {buttons.map((button) => (
          <Pressable
            key={button.testID}
            testID={button.testID}
            accessibilityRole={button.link === undefined ? 'button' : 'link'}
            accessibilityLabel={button.label}
            accessibilityState={{ disabled }}
            disabled={disabled}
            style={[
              styles.button,
              BUTTON_STYLES[button.kind],
              button.link !== undefined && styles.linkButton,
              disabled && styles.off,
            ]}
            onPress={button.onPress}
          >
            <Text style={[styles.buttonText, BUTTON_TEXT_STYLES[button.kind]]}>{button.label}</Text>
            {button.link !== undefined && (
              <Icon icon={button.link.icon} size={iconSize.small} color={colors.textStrong} />
            )}
          </Pressable>
        ))}
      </View>
    </View>
  );
}

export interface ActionErrorProps {
  testID: string;
  message: string | null;
  /** Under the line of a decided action, outside a card: set in like the line. */
  inset?: boolean;
}

/** Why the last decision or change failed, read out by screen readers as it appears. */
export function ActionError({ testID, message, inset = false }: ActionErrorProps) {
  if (message === null) return null;
  return (
    <Text
      testID={testID}
      accessibilityLiveRegion="polite"
      style={[styles.error, inset && styles.errorInset]}
    >
      {message}
    </Text>
  );
}

export interface FoldedActionLineProps {
  testID: string;
  /**
   * Whether the action was done (a check), cancelled (a « banned » circle) or failed (a red cross,
   * its lead red too), for the eye only.
   */
  mark: 'done' | 'cancelled' | 'failed';
  lead: string;
  title: string;
  /** A cancelled action: grey, its title struck out. */
  cancelled: boolean;
  /**
   * The title struck out in grey all the same: an event the agenda no longer holds, deleted or
   * gone. `undefined` follows `cancelled`; a `false` keeps a cancelled deletion's title standing.
   */
  struck?: boolean | undefined;
  /** A line of a failed action: grey, no green mark of success. */
  grey?: boolean;
  /** What screen readers say of the line. */
  label: string;
  onPress: () => void;
  /** A slide of a carousel: no margin of its own. */
  flush?: boolean;
}

/**
 * The line a decided action folds into (« Issue #182 créée · titre », its check for the eye),
 * like the line « Murphy a retenu »: a button of 44 px, read as a whole, which opens the detail.
 */
export function FoldedActionLine({
  testID,
  mark,
  lead,
  title,
  cancelled,
  struck,
  grey = false,
  label,
  onPress,
  flush = false,
}: FoldedActionLineProps) {
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={[styles.line, flush && styles.flushLine]}
      onPress={onPress}
    >
      <View testID={`${testID}-mark`} {...HIDDEN}>
        <Icon
          icon={MARKS[mark]}
          size={iconSize.step}
          color={
            mark === 'failed'
              ? colors.danger
              : !cancelled && !grey
                ? colors.success
                : colors.textSecondary
          }
          testID={`${testID}-${mark}`}
        />
      </View>
      <Text style={[styles.lead, mark === 'failed' && styles.failedLead]}>{lead}</Text>
      <Text
        testID={`${testID}-title`}
        style={[styles.lineTitle, (struck ?? cancelled) && commonStyles.struck]}
        numberOfLines={1}
      >
        {`· ${title}`}
      </Text>
      <Icon icon={ChevronRight} size={iconSize.small} color={colors.textSecondary} />
    </Pressable>
  );
}

/** The icon of each mark of a folded line. */
const MARKS: Record<FoldedActionLineProps['mark'], LucideIcon> = {
  done: Check,
  cancelled: Ban,
  failed: X,
};

const styles = StyleSheet.create({
  card: {
    gap: spacing[2],
    marginHorizontal: spacing[4],
    marginVertical: spacing[1],
    paddingHorizontal: spacing[3] + 2,
    paddingVertical: spacing[3],
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.card,
    backgroundColor: colors.surface,
  },
  /** A deletion: a discreet red border, the mockup's. */
  dangerCard: { borderColor: colors.dangerBorder },
  /** A slide of a carousel: the slide sets the margins, the card fills its height. */
  flushCard: { flexGrow: 1, marginHorizontal: 0 },
  heading: { flexDirection: 'row', alignItems: 'center', gap: spacing[2] },
  headingText: {
    color: colors.textSecondary,
    fontFamily: fontFamily.bold,
    fontSize: fontSize.caption,
  },
  headingDone: { color: colors.success },
  title: { color: colors.textStrong, fontFamily: fontFamily.bold, fontSize: fontSize.body },
  labels: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing[1] + 2 },
  label: {
    overflow: 'hidden',
    paddingHorizontal: spacing[2],
    paddingVertical: 1,
    borderRadius: radii.card,
    fontFamily: fontFamily.bold,
    fontSize: fontSize.caption,
  },
  detail: { color: colors.text, fontFamily: fontFamily.regular, fontSize: fontSize.caption + 1 },
  more: { alignSelf: 'flex-start', minHeight: MIN_TOUCH, justifyContent: 'center' },
  moreText: { color: colors.accent, fontFamily: fontFamily.semiBold, fontSize: fontSize.caption },
  /** « Lire tout » and its chevron, on one line. */
  moreRow: { flexDirection: 'row', alignItems: 'center', gap: spacing[1] },
  notice: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
  status: { flexDirection: 'row', alignItems: 'center', gap: spacing[2], minHeight: MIN_TOUCH },
  statusText: {
    flexShrink: 1,
    color: colors.textSecondary,
    fontFamily: fontFamily.medium,
    fontSize: fontSize.caption,
  },
  failed: { color: colors.danger },
  error: { color: colors.danger, fontFamily: fontFamily.medium, fontSize: fontSize.caption },
  errorInset: { marginHorizontal: spacing[4] },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing[2] },
  button: {
    minHeight: MIN_TOUCH,
    minWidth: MIN_TOUCH,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: spacing[3] + 2,
    borderRadius: radii.control,
  },
  /** A link's label and its icon, on one line. */
  linkButton: { flexDirection: 'row', gap: spacing[1] + 2 },
  off: { opacity: 0.45 },
  buttonText: { fontFamily: fontFamily.semiBold, fontSize: fontSize.body },
  line: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[2],
    minHeight: MIN_TOUCH,
    marginHorizontal: spacing[4],
    marginVertical: spacing[1],
    paddingHorizontal: spacing[2] + 2,
    paddingVertical: spacing[1] + 2,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.bubble,
    backgroundColor: colors.surface,
  },
  /** A slide of a carousel: the slide sets the margins. */
  flushLine: { marginHorizontal: 0 },
  lead: { color: colors.text, fontFamily: fontFamily.semiBold, fontSize: fontSize.caption },
  failedLead: { color: colors.danger },
  lineTitle: {
    flex: 1,
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
});

const BUTTON_STYLES = StyleSheet.create({
  primary: { flexGrow: 1, backgroundColor: colors.primaryButton },
  secondary: { borderWidth: 1, borderColor: colors.borderStrong },
  quiet: {},
  /** A deletion: its main button is a discreet red, on the red the card already carries. */
  danger: {
    flexGrow: 1,
    backgroundColor: colors.dangerBackground,
    borderWidth: 1,
    borderColor: colors.dangerBorderSoft,
  },
});

const BUTTON_TEXT_STYLES = StyleSheet.create({
  primary: { color: colors.onPrimaryButton },
  secondary: { color: colors.textStrong },
  quiet: { color: colors.textSecondary },
  danger: { color: colors.dangerSoft },
});
