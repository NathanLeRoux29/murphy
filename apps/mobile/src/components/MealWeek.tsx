import {
  addDays,
  MEALS,
  MEAL_LABELS,
  weekDays,
  weekStart,
  type Meal,
  type MealSlot,
  type MealWeek as Week,
} from '@murphy/shared';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { Image, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { recipePhotoSource } from '../api/photos';
import { localDateOf } from '../format/greetings';
import {
  firstMealWeek,
  mealDayLabel,
  mealSlotLabel,
  mealWeekLabel,
  proposeWeekMessage,
  slotServings,
  slotTitle,
} from '../format/meals';
import { servingsLabel } from '../format/recipes';
import { keptWeekLabel } from '../format/training';
import { readMeals } from '../meals/offline';
import { mealWeekCopy } from '../meals/weekCopy';
import { syncMeals } from '../reminders/app';
import { useSettingsStore } from '../settings/store';
import { useSharedFilesStore } from '../share/store';
import { useConversationStore } from '../state/conversations';
import { colors, fontFamily, fontSize, iconSize, MIN_TOUCH, radii, spacing } from '../theme';
import { isOffline } from '../training/offline';
import { Icon } from './Icon';
import {
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Package,
  Plus,
  ShoppingCart,
  Sparkle,
} from './icons';
import { MealSlotSheet } from './MealSlotSheet';
import { OfflineBand, useOffline, useOwnOfflineBand, useRereadOnReconnect } from './OfflineBand';
import { RefreshFailed } from './RefreshFailed';
import { useFocusLoad } from './useFocusLoad';

/** The week shown, and when its copy was kept (`null` for what the server just gave). */
interface WeekRead {
  week: Week;
  keptAt: string | null;
}

/** The copy of the current week kept on the phone, when it is that of `current`. */
async function weekFromCopy(current: string): Promise<WeekRead | null> {
  const copy = await mealWeekCopy.read();
  if (copy?.week.start !== current) return null;
  return { week: copy.week, keptAt: copy.savedAt };
}

/**
 * Reads the week of `start` from the server; the current week is kept on the phone. Out of reach,
 * the current week is read from that copy, and without one the failure stays.
 */
async function readWeek(start: string, current: string): Promise<WeekRead> {
  const started = mealWeekCopy.startRead();
  try {
    const week = await readMeals((api) => api.getWeek(start));
    if (week.start === current) void mealWeekCopy.keepWeek(started, week);
    // Les notifications de la Cuisine suivent chaque lecture des semaines qu'elles regardent (#602).
    if (week.start === current || week.start === addDays(current, 7)) void syncMeals({ week });
    return { week, keptAt: null };
  } catch (error) {
    const kept = start === current && isOffline(error) ? await weekFromCopy(current) : null;
    if (kept === null) throw error;
    return kept;
  }
}

/** Starts a new discussion with the request ready and not sent, as a share does (`share/store`). */
function proposeWeek(start: string): void {
  useSharedFilesStore.getState().receive([], proposeWeekMessage(start));
}

/**
 * The tab Semaine of the Cuisine page (#600, mockup section 1): the week from Monday to Sunday,
 * a row a day and two slots, lunch and dinner; today in violet, the days gone by dimmed but still
 * open. The arrows lead to the weeks gone by (as far as the history goes) and to the next one, no
 * further. A week without a meal says « Rien de prévu » and proposes Murphy; « Faire les courses »
 * opens the shopping of the week shown (#601), its Monday in the address; « Proposer » opens a
 * new discussion with the request ready. A slot opens its sheet. Read again as the page comes on
 * focus and after each change. Without the network, the current week is read from its copy, under
 * the band « Hors connexion ».
 */
export function MealWeek() {
  // The phone's day and the week shown: the day is read again each time the page comes on focus,
  // so that an app left open past midnight shows the new one, and the new week if it was on the
  // current one.
  const [{ today, start }, setView] = useState(() => {
    const day = localDateOf(new Date());
    return { today: day, start: weekStart(day) };
  });
  const current = weekStart(today);
  useFocusEffect(
    useCallback(() => {
      setView((view) => {
        const day = localDateOf(new Date());
        if (day === view.today) return view;
        const wasCurrent = view.start === weekStart(view.today);
        return { today: day, start: wasCurrent ? weekStart(day) : view.start };
      });
    }, []),
  );
  const [gridAsked, setGridAsked] = useState(false);
  const [open, setOpen] = useState<{ date: string; meal: Meal } | null>(null);
  const read = useCallback(() => readWeek(start, current), [start, current]);
  const preview = useCallback(
    () =>
      start === current && useConversationStore.getState().connectivity === 'offline'
        ? weekFromCopy(current)
        : Promise.resolve(null),
    [start, current],
  );
  const { load, retry, reread } = useFocusLoad(read, preview);
  const offline = useOffline();
  useOwnOfflineBand();
  useRereadOnReconnect(reread);

  // The weeks the server lets change whole, no further back.
  const first = firstMealWeek(today);
  const last = addDays(current, 7);

  function goTo(next: string): void {
    setGridAsked(false);
    setView((view) => ({ ...view, start: next }));
  }

  const shown = load.stage === 'ready' && load.value.week.start === start ? load.value : null;
  const slots = shown?.week.slots ?? [];
  const empty = shown !== null && slots.length === 0 && !gridAsked;
  const slotOf = (date: string, meal: Meal): MealSlot | null =>
    slots.find((slot) => slot.date === date && slot.meal === meal) ?? null;

  return (
    <View testID="meals-week" style={styles.tab}>
      <ScrollView style={styles.body} contentContainerStyle={styles.content}>
        <View style={styles.weekBar}>
          <Arrow
            label="Semaine précédente"
            icon={ChevronLeft}
            disabled={start <= first}
            onPress={() => {
              goTo(addDays(start, -7));
            }}
          />
          <Text accessibilityRole="header" style={styles.weekLabel} numberOfLines={1}>
            {mealWeekLabel(start, current)}
          </Text>
          <Arrow
            label="Semaine suivante"
            icon={ChevronRight}
            disabled={start >= last}
            onPress={() => {
              goTo(addDays(start, 7));
            }}
          />
        </View>
        {offline && (
          <OfflineBand detail={shown?.keptAt == null ? null : keptWeekLabel(shown.keptAt)} />
        )}
        {load.stage === 'loading' && <Text style={styles.hint}>Chargement…</Text>}
        {load.stage === 'failed' && (
          <View style={styles.failed}>
            <Text accessibilityLiveRegion="polite" style={styles.errorText}>
              {load.message}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Réessayer"
              style={styles.retryButton}
              onPress={retry}
            >
              <Text style={styles.retryText}>Réessayer</Text>
            </Pressable>
          </View>
        )}
        {load.stage === 'ready' && load.refreshFailed === true && !offline && (
          <RefreshFailed onRetry={retry} />
        )}
        {/* The value shown is that of another week: this one is on its way, or could not be read. */}
        {load.stage === 'ready' && shown === null && load.refreshFailed !== true && (
          <Text style={styles.hint}>Chargement…</Text>
        )}
        {load.stage === 'ready' && shown === null && load.refreshFailed === true && offline && (
          <Text style={styles.hint}>Cette semaine s’affichera avec le réseau.</Text>
        )}
        {empty && (
          <View testID="meals-empty" style={styles.empty}>
            <Icon icon={CalendarDays} size={40} color={colors.accent} />
            <Text style={styles.emptyTitle}>Rien de prévu</Text>
            <Text style={styles.emptyText}>
              Touche une case pour y mettre une recette, ou laisse Murphy te proposer la semaine à
              partir de ton carnet.
            </Text>
            <WideButton
              label="Proposer la semaine"
              icon={Sparkle}
              primary
              onPress={() => {
                proposeWeek(start);
              }}
            />
            <WideButton
              label="Voir les cases"
              onPress={() => {
                setGridAsked(true);
              }}
            />
          </View>
        )}
        {shown !== null && !empty && (
          <View testID="meals-grid" style={styles.grid}>
            <View style={styles.row}>
              <View style={styles.day} />
              {MEALS.map((meal) => (
                <Text key={meal} style={styles.mealHead}>
                  {MEAL_LABELS[meal]}
                </Text>
              ))}
            </View>
            {weekDays(start).map((day) => (
              <View
                key={day}
                testID={`meal-row-${day}`}
                style={[styles.row, day < today && styles.past]}
              >
                <DayCell day={day} today={day === today} />
                {MEALS.map((meal) => (
                  <SlotCell
                    key={meal}
                    day={day}
                    meal={meal}
                    today={day === today}
                    slot={slotOf(day, meal)}
                    onPress={() => {
                      setOpen({ date: day, meal });
                    }}
                  />
                ))}
              </View>
            ))}
          </View>
        )}
      </ScrollView>
      {shown !== null && !empty && (
        <View style={styles.bottom}>
          <WideButton
            label="Faire les courses"
            icon={ShoppingCart}
            primary
            grow
            onPress={() => {
              router.push({ pathname: '/recipes/shopping', params: { start } });
            }}
          />
          <WideButton
            label="Proposer"
            icon={Sparkle}
            onPress={() => {
              proposeWeek(start);
            }}
          />
        </View>
      )}
      {open !== null && shown !== null && (
        <MealSlotSheet
          date={open.date}
          meal={open.meal}
          slot={slotOf(open.date, open.meal)}
          slots={slots}
          weekStart={start}
          onChanged={() => {
            // The grid stays once a slot was changed here, even when the week is left empty.
            setGridAsked(true);
            reread();
          }}
          onClose={() => {
            setOpen(null);
          }}
        />
      )}
    </View>
  );
}

/** An arrow of the week: dimmed and inert at the end of what can be shown. */
function Arrow({
  label,
  icon,
  disabled,
  onPress,
}: {
  label: string;
  icon: typeof ChevronLeft;
  disabled: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      style={[styles.arrow, disabled && styles.off]}
      onPress={onPress}
    >
      <Icon icon={icon} size={iconSize.medium} color={colors.text} />
    </Pressable>
  );
}

/** The day of a row: « Mar. » and « 29 », in violet today. */
function DayCell({ day, today }: { day: string; today: boolean }) {
  const { weekday, date } = mealDayLabel(day);
  return (
    <View testID={today ? 'meal-day-today' : undefined} style={styles.day}>
      <Text style={[styles.weekday, today && styles.todayText]}>{weekday}</Text>
      <Text style={[styles.date, today && styles.todayText]}>{date}</Text>
    </View>
  );
}

/**
 * The stroke of a recipe in its slot: a thin slice of its photo, so it takes its colours; violet
 * without a photo.
 */
function RecipeStroke({ id, hasPhoto }: { id: string; hasPhoto: boolean }) {
  const settings = useSettingsStore((state) => state.settings);
  const [failed, setFailed] = useState(false);
  const source = settings == null || !hasPhoto ? null : recipePhotoSource(settings, id);
  if (source === null || failed) return <View style={[styles.stroke, styles.strokeNone]} />;
  return (
    <Image
      accessible={false}
      source={source}
      resizeMode="cover"
      style={styles.stroke}
      onError={() => {
        setFailed(true);
      }}
    />
  );
}

/** A slot of the grid: a recipe and its servings, a text in italics, leftovers, or « + ». */
function SlotCell({
  day,
  meal,
  today,
  slot,
  onPress,
}: {
  day: string;
  meal: Meal;
  today: boolean;
  slot: MealSlot | null;
  onPress: () => void;
}) {
  const servings = slot === null ? null : slotServings(slot);
  return (
    <Pressable
      testID={today ? `meal-slot-today-${meal}` : `meal-slot-${day}-${meal}`}
      accessibilityRole="button"
      accessibilityLabel={mealSlotLabel(day, meal, slot)}
      style={[styles.cell, slot === null && styles.cellEmpty, today && styles.cellToday]}
      onPress={onPress}
    >
      {slot === null && <Icon icon={Plus} size={iconSize.small} color={colors.textSecondary} />}
      {slot?.recipe != null && <RecipeStroke id={slot.recipe.id} hasPhoto={slot.recipe.hasPhoto} />}
      {slot?.leftoversOf != null && (
        <View testID="meal-leftovers-icon">
          <Icon icon={Package} size={iconSize.small} color={colors.accent} />
        </View>
      )}
      {slot !== null && (
        <View style={styles.cellText}>
          <Text numberOfLines={2} style={[styles.cellTitle, slot.text !== null && styles.cellFree]}>
            {slot.leftoversOf === null ? slotTitle(slot) : slot.leftoversOf.title}
          </Text>
          {servings !== null && <Text style={styles.cellMeta}>{servingsLabel(servings)}</Text>}
        </View>
      )}
    </Pressable>
  );
}

/**
 * A button the width of the screen: white (`primary`) or bordered; in a row, `grow` takes the room
 * the other leaves.
 */
function WideButton({
  label,
  icon,
  primary = false,
  grow = false,
  onPress,
}: {
  label: string;
  icon?: typeof Sparkle;
  primary?: boolean;
  grow?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      style={[
        styles.wide,
        primary ? styles.widePrimary : styles.wideSecondary,
        grow && styles.wideGrow,
      ]}
      onPress={onPress}
    >
      {icon !== undefined && (
        <Icon
          icon={icon}
          size={iconSize.small}
          color={primary ? colors.onPrimaryButton : colors.accent}
        />
      )}
      <Text style={primary ? styles.widePrimaryText : styles.wideSecondaryText}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  tab: { flex: 1 },
  body: { flex: 1 },
  content: { paddingHorizontal: spacing[4], paddingBottom: spacing[4], gap: spacing[3] },
  weekBar: { flexDirection: 'row', alignItems: 'center', gap: spacing[1] },
  weekLabel: {
    flex: 1,
    textAlign: 'center',
    color: colors.textStrong,
    fontFamily: fontFamily.bold,
    fontSize: fontSize.body,
  },
  arrow: {
    width: MIN_TOUCH,
    height: MIN_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.control,
  },
  off: { opacity: 0.3 },
  hint: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
  failed: { gap: spacing[3] },
  errorText: { color: colors.danger, fontFamily: fontFamily.medium, fontSize: fontSize.body },
  retryButton: {
    minHeight: MIN_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.control,
    alignSelf: 'flex-start',
    paddingHorizontal: spacing[4],
  },
  retryText: { color: colors.accent, fontFamily: fontFamily.semiBold, fontSize: fontSize.body },
  empty: { alignItems: 'center', gap: spacing[2], paddingTop: spacing[10] },
  emptyTitle: { color: colors.textStrong, fontFamily: fontFamily.bold, fontSize: 17 },
  emptyText: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.body,
    textAlign: 'center',
    paddingBottom: spacing[2],
  },
  grid: { gap: spacing[1] },
  row: { flexDirection: 'row', alignItems: 'stretch', gap: spacing[1] },
  past: { opacity: 0.55 },
  day: { width: 44, justifyContent: 'center' },
  weekday: {
    color: colors.textSecondary,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.caption,
  },
  date: { color: colors.text, fontFamily: fontFamily.bold, fontSize: fontSize.body },
  todayText: { color: colors.accent },
  mealHead: {
    flex: 1,
    color: colors.textSecondary,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.caption,
    textAlign: 'center',
  },
  cell: {
    flex: 1,
    minHeight: 52,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[2],
    paddingHorizontal: spacing[2],
    paddingVertical: spacing[1],
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.control,
    backgroundColor: colors.surface,
  },
  cellEmpty: {
    justifyContent: 'center',
    borderStyle: 'dashed',
    backgroundColor: colors.background,
  },
  cellToday: { borderColor: colors.accentBorder },
  cellText: { flex: 1, minWidth: 0 },
  cellTitle: {
    color: colors.textStrong,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.caption,
  },
  cellFree: { fontFamily: fontFamily.regular, fontStyle: 'italic', color: colors.text },
  cellMeta: { color: colors.textSecondary, fontFamily: fontFamily.regular, fontSize: 11 },
  stroke: { width: 4, alignSelf: 'stretch', borderRadius: 2 },
  strokeNone: { backgroundColor: colors.accent },
  // « Faire les courses » prend la place, « Proposer » garde la sienne, comme dans la maquette.
  bottom: {
    flexDirection: 'row',
    gap: spacing[2],
    paddingHorizontal: spacing[4],
    paddingTop: spacing[2],
  },
  wide: {
    minHeight: 48,
    alignSelf: 'stretch',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing[2],
    paddingHorizontal: spacing[4],
    borderRadius: radii.card,
  },
  widePrimary: { backgroundColor: colors.primaryButton },
  wideGrow: { flexGrow: 1 },
  wideSecondary: { borderWidth: 1, borderColor: colors.borderStrong },
  widePrimaryText: {
    color: colors.onPrimaryButton,
    fontFamily: fontFamily.bold,
    fontSize: fontSize.body,
  },
  wideSecondaryText: {
    color: colors.text,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.body,
  },
});
