import type { CalendarCard, CalendarCardEvent } from '@murphy/shared';
import type { LucideIcon } from 'lucide-react-native';
import type { ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { overlapsLine, slotLong, slotShort, uncheckedLine } from '../format/calendarCard';
import { colors, fontFamily, fontSize, iconSize, spacing } from '../theme';
import { commonStyles, HIDDEN } from './common';
import { Icon } from './Icon';
import { AlignLeft, Clock, MapPin, Repeat, TriangleAlert } from './icons';

/**
 * The body of a card of the agenda (mockup of the 2026-12-05, part A): the event recalled in
 * full, one row per field — the hours, the recurrence, the place, the calendar with its color
 * dot and its note, the description —, the changed values drawn « before → after » (the old one
 * struck out in grey, the new one below), and the overlaps written out in yellow above the
 * buttons. The text of the agenda never becomes a link nor Markdown: plain text, always.
 */

/** The decorative icons of the rows, Lucide's (issue #273); screen readers skip them. */
function RowIcon({ icon }: { icon: LucideIcon }) {
  return <Icon icon={icon} size={iconSize.small} color={colors.textSecondary} />;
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
      <View style={styles.icon}>{icon}</View>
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
  // Une suppression « tous les suivants » dit à partir de quand l'agenda change (maquette, partie
  // 4) ; une création qui se répète, à partir de quel jour elle commence (maquette du 2026-12-10,
  // partie 2), en tête de ligne.
  const repeats = card.operation === 'create' && card.recurrence !== undefined;
  const fromHere = (card.operation === 'delete' && card.scope === 'following') || repeats;
  const nowSlot = slotShort(event);
  // Un créneau sur plusieurs jours commence déjà par « du » : « à partir du ven. 11 déc. … au
  // dim. … », sans « du » doublé.
  const fromWords = repeats ? 'À partir' : 'à partir';
  const fromText = fromHere ? `${fromWords} ${nowSlot.startsWith('du ') ? '' : 'du '}` : '';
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
  // Ce qui chevauche, puis les agendas qui n'ont pas pu être lus : jamais donnés pour libres.
  const warn =
    card.operation === 'delete'
      ? []
      : [
          ...(card.overlaps === undefined ? [] : [overlapsLine(card.overlaps, repeats)]),
          ...(card.uncheckedCalendars === undefined
            ? []
            : [uncheckedLine(card.uncheckedCalendars)]),
        ];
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
        <Row testID={`${testID}-when`} label={when.label} icon={<RowIcon icon={Clock} />}>
          {when.old === null ? (
            <Text style={styles.rowText}>{when.now}</Text>
          ) : (
            <Change old={<Text style={[styles.rowText, styles.old]}>{when.old}</Text>}>
              <Text style={[styles.rowText, styles.newText]}>{when.now}</Text>
            </Change>
          )}
        </Row>
        {card.recurrence !== undefined && (
          <Row
            testID={`${testID}-recurrence`}
            label={card.recurrence}
            icon={<RowIcon icon={Repeat} />}
          >
            <Text style={styles.rowText}>{card.recurrence}</Text>
          </Row>
        )}
        {(place.now !== '' || (place.old !== null && place.old !== '')) && (
          <Row testID={`${testID}-place`} label={place.label} icon={<RowIcon icon={MapPin} />}>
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
          <Row
            testID={`${testID}-description`}
            label={description.label}
            icon={<RowIcon icon={AlignLeft} />}
          >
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
      {warn.length > 0 && (
        <View testID={`${testID}-warn`} accessible style={styles.warn}>
          <View style={styles.warnIcon}>
            <Icon icon={TriangleAlert} size={iconSize.small} color={colors.warning} />
          </View>
          <View style={styles.warnLines}>
            {warn.map((line) => (
              <Text key={line} style={styles.warnText}>
                {line}
              </Text>
            ))}
          </View>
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
  warnIcon: { width: iconSize.small, marginTop: 1 },
  warnLines: { flexShrink: 1, gap: 2 },
  warnText: {
    color: colors.warning,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.caption,
  },
});
