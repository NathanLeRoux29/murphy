import type { CalendarCard, CalendarCardEvent } from '@murphy/shared';
import type { ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, Path } from 'react-native-svg';
import type { SvgProps } from 'react-native-svg';

import { overlapsLine, slotLong, slotShort } from '../format/calendarCard';
import { colors, fontFamily, fontSize, spacing } from '../theme';
import { commonStyles, HIDDEN } from './common';

/**
 * The body of a card of the agenda (mockup of the 2026-12-05, part A): the event recalled in
 * full, one row per field — the hours, the recurrence, the place, the calendar with its color
 * dot and its note, the description —, the changed values drawn « before → after » (the old one
 * struck out in grey, the new one below), and the overlaps written out in yellow above the
 * buttons. The text of the agenda never becomes a link nor Markdown: plain text, always.
 */

const ICON = 16;

/** The decorative icons of the rows, drawn like the mockup's; screen readers skip them. */
function Icon({ children, ...rest }: SvgProps) {
  return (
    <Svg width={ICON} height={ICON} viewBox="0 0 24 24" {...rest}>
      {children}
    </Svg>
  );
}

const STROKE = {
  fill: 'none',
  stroke: colors.textSecondary,
  strokeWidth: 2,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
};

function ClockIcon() {
  return (
    <Icon>
      <Circle cx={12} cy={12} r={8.5} {...STROKE} />
      <Path d="M12 7.5V12l3 2" {...STROKE} />
    </Icon>
  );
}

function RepeatIcon() {
  return (
    <Icon>
      <Path d="M17 3l3 3-3 3" {...STROKE} />
      <Path d="M4 11V9a3 3 0 013-3h13" {...STROKE} />
      <Path d="M7 21l-3-3 3-3" {...STROKE} />
      <Path d="M20 13v2a3 3 0 01-3 3H4" {...STROKE} />
    </Icon>
  );
}

function PinIcon() {
  return (
    <Icon>
      <Path d="M12 21s-6.5-6-6.5-11a6.5 6.5 0 0113 0c0 5-6.5 11-6.5 11z" {...STROKE} />
      <Circle cx={12} cy={10} r={2.3} {...STROKE} />
    </Icon>
  );
}

function TextIcon() {
  return (
    <Icon>
      <Path d="M5 7h14M5 12h14M5 17h9" {...STROKE} />
    </Icon>
  );
}

function WarnIcon() {
  return (
    <Icon>
      <Path d="M12 3.5L2.5 20h19z" {...STROKE} />
      <Path d="M12 10v4.5" {...STROKE} />
      <Circle cx={12} cy={17.3} r={1.1} fill={colors.warning} />
    </Icon>
  );
}

export interface CalendarCardBodyProps {
  /** Prefixes the test ids: `<testID>-when`, `<testID>-calendar`, `<testID>-warn`… */
  testID: string;
  card: CalendarCard;
  /** The title the card shows: the event's, or the question of a deletion. */
  title: string;
  /** Struck out in grey: the event is gone from the agenda. Screen readers hear it elsewhere. */
  struck?: boolean;
  /** The title is said elsewhere (the heading of the card): screen readers skip it here. */
  titleHidden?: boolean;
}

/** One row of the body: its decorative icon, and its text read as a whole by screen readers. */
function Row({
  testID,
  label,
  icon,
  children,
}: {
  testID?: string;
  label: string;
  icon: ReactNode;
  children: ReactNode;
}) {
  return (
    <View testID={testID} accessible accessibilityLabel={label} style={styles.row}>
      <View {...HIDDEN} style={styles.icon}>
        {icon}
      </View>
      {children}
    </View>
  );
}

/** The values a row reads: the new ones, or the old ones struck out above them. */
function Change({ old, children }: { old: ReactNode; children: ReactNode }) {
  return (
    <View style={styles.change}>
      {old}
      {children}
    </View>
  );
}

export function CalendarCardBody({
  testID,
  card,
  title,
  struck = false,
  titleHidden = false,
}: CalendarCardBodyProps) {
  const event = card.event;
  const before = card.before;
  const moved =
    card.operation === 'update' &&
    before !== undefined &&
    ((before.start !== undefined && before.start !== event.start) ||
      (before.end !== undefined && before.end !== event.end) ||
      (before.allDay !== undefined && before.allDay !== event.allDay));
  // Une suppression « tous les suivants » dit à partir de quand l'agenda change (maquette, partie 4).
  const fromHere = card.operation === 'delete' && card.scope === 'following';
  const nowSlot = slotShort(event);
  // Un créneau sur plusieurs jours commence déjà par « du » : « à partir du ven. 11 déc. … au
  // dim. … », sans « du » doublé.
  const fromText = fromHere ? (nowSlot.startsWith('du ') ? 'à partir ' : 'à partir du ') : '';
  const when: { label: string; old: string | null; now: string } = moved
    ? {
        label: `Avant : ${slotLong({
          start: before.start ?? event.start,
          end: before.end ?? event.end,
          allDay: before.allDay ?? event.allDay,
        })}. Après : ${slotLong(event)}`,
        old: slotShort({
          start: before.start ?? event.start,
          end: before.end ?? event.end,
          allDay: before.allDay ?? event.allDay,
        }),
        now: nowSlot,
      }
    : {
        label: `${fromText}${slotLong(event)}`,
        old: null,
        now: `${fromText}${nowSlot}`,
      };
  const place =
    card.operation === 'update' &&
    before?.location !== undefined &&
    before.location !== event.location
      ? {
          label: `Avant : ${before.location ?? '(sans lieu)'}. Après : ${event.location ?? '(sans lieu)'}`,
          old: before.location ?? '',
          now: event.location ?? '',
        }
      : { label: event.location ?? '', old: null, now: event.location ?? '' };
  const description =
    card.operation === 'update' &&
    before?.description !== undefined &&
    before.description !== event.description
      ? {
          label: `Avant : ${before.description ?? '(sans description)'}. Après : ${event.description ?? '(sans description)'}`,
          old: before.description ?? '',
          now: event.description ?? '',
        }
      : { label: event.description ?? '', old: null, now: event.description ?? '' };
  const previousCalendar =
    card.operation === 'update' &&
    before?.calendar !== undefined &&
    before.calendar.ref !== event.calendar.ref
      ? before.calendar
      : undefined;
  const calendarName = (one: CalendarCardEvent['calendar']): string =>
    `Agenda ${one.name}${one.primary ? ' (principal)' : ''}`;
  const warn =
    card.operation === 'delete' || card.overlaps === undefined ? null : overlapsLine(card.overlaps);
  return (
    <>
      {card.operation === 'update' && before?.title !== undefined && (
        // The title changed too: the old one struck out above the new one the card shows, the
        // pair read as « Avant / Après » by screen readers (the new one is said by the header).
        <View
          testID={`${testID}-title-change`}
          accessible
          accessibilityLabel={`Avant : ${before.title}. Après : ${title}`}
          style={styles.change}
        >
          <Text style={[styles.rowText, styles.old]}>{before.title}</Text>
        </View>
      )}
      <Text style={[styles.title, struck && commonStyles.struck]} {...(titleHidden && HIDDEN)}>
        {title}
      </Text>
      <View style={styles.rows}>
        <Row testID={`${testID}-when`} label={when.label} icon={<ClockIcon />}>
          {when.old === null ? (
            <Text style={styles.rowText}>{when.now}</Text>
          ) : (
            <Change old={<Text style={[styles.rowText, styles.old]}>{when.old}</Text>}>
              <Text style={[styles.rowText, styles.newText]}>{when.now}</Text>
            </Change>
          )}
        </Row>
        {card.recurrence !== undefined && (
          <Row testID={`${testID}-recurrence`} label={card.recurrence} icon={<RepeatIcon />}>
            <Text style={styles.rowText}>{card.recurrence}</Text>
          </Row>
        )}
        {(place.now !== '' || (place.old !== null && place.old !== '')) && (
          <Row testID={`${testID}-place`} label={place.label} icon={<PinIcon />}>
            {place.old === null || place.old === '' ? (
              <Text style={styles.rowText}>{place.now}</Text>
            ) : (
              <Change old={<Text style={[styles.rowText, styles.old]}>{place.old}</Text>}>
                <Text style={[styles.rowText, styles.newText]}>{place.now}</Text>
              </Change>
            )}
          </Row>
        )}
        <Row
          testID={`${testID}-calendar`}
          label={
            previousCalendar === undefined
              ? calendarName(event.calendar)
              : `Avant : ${calendarName(previousCalendar)}. Après : ${calendarName(event.calendar)}`
          }
          icon={
            <View testID={`${testID}-calendar-dot`} style={styles.dotWrap}>
              <View
                testID={`${testID}-calendar-dot-fill`}
                style={[
                  styles.dotFill,
                  { backgroundColor: event.calendar.color ?? colors.textSecondary },
                ]}
              />
            </View>
          }
        >
          <View style={styles.change}>
            {previousCalendar !== undefined && (
              <Text style={[styles.rowText, styles.old]}>{calendarName(previousCalendar)}</Text>
            )}
            <Text style={styles.rowText}>{calendarName(event.calendar)}</Text>
          </View>
        </Row>
        {(description.now !== '' || (description.old !== null && description.old !== '')) && (
          <Row testID={`${testID}-description`} label={description.label} icon={<TextIcon />}>
            {description.old === null || description.old === '' ? (
              <Text style={styles.rowText}>{description.now}</Text>
            ) : (
              <Change old={<Text style={[styles.rowText, styles.old]}>{description.old}</Text>}>
                <Text style={[styles.rowText, styles.newText]}>{description.now}</Text>
              </Change>
            )}
          </Row>
        )}
      </View>
      {warn !== null && (
        <View testID={`${testID}-warn`} accessible style={styles.warn}>
          <View {...HIDDEN} style={styles.warnIcon}>
            <WarnIcon />
          </View>
          <Text style={styles.warnText}>{warn}</Text>
        </View>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  title: { color: colors.textStrong, fontFamily: fontFamily.bold, fontSize: fontSize.body },
  rows: { gap: spacing[1] },
  row: { flexDirection: 'row', gap: spacing[2], alignItems: 'flex-start' },
  icon: { width: 16, marginTop: 2 },
  change: { gap: 2 },
  rowText: { color: colors.text, fontFamily: fontFamily.regular, fontSize: fontSize.caption + 1 },
  old: { color: colors.textSecondary, textDecorationLine: 'line-through' },
  newText: { color: colors.textStrong, fontFamily: fontFamily.semiBold },
  dotWrap: { width: 10, height: 10, borderRadius: 3, overflow: 'hidden' },
  dotFill: { width: 10, height: 10 },
  warn: {
    flexDirection: 'row',
    gap: spacing[2],
    alignItems: 'flex-start',
    backgroundColor: colors.warningBackground,
    borderRadius: 8,
    paddingHorizontal: spacing[2] + 2,
    paddingVertical: spacing[2],
  },
  warnIcon: { width: 16, marginTop: 1 },
  warnText: {
    color: colors.warning,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.caption,
  },
});
