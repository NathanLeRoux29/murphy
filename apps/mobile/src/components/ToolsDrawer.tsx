import type { ListSummary } from '@murphy/shared';
import { router } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Animated, Modal, PanResponder, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { listsApi, mealsApi, recipesApi, remindersApi, trainingApi } from '../api';
import { failureMessage, failureOf } from '../api/errors';
import { localDateOf } from '../format/greetings';
import { todoCountLabel } from '../format/lists';
import { remindersTodayLabel, todayReminderCount } from '../format/reminders';
import { trainingCountLabel } from '../format/training';
import { cuisineCount } from '../meals/tonight';
import { openBriefing } from '../state/briefing';
import { onListsChanged } from '../state/listsRefresh';
import { onRemindersChanged } from '../state/remindersRefresh';
import {
  colors,
  fontFamily,
  fontSize,
  iconSize,
  MENU_ICON_GAP,
  MIN_TOUCH,
  radii,
  spacing,
} from '../theme';
import { Icon } from './Icon';
import { Bell, ChefHat, Dumbbell, LayoutGrid, ListChecks, Sunrise, X } from './icons';

/** How wide the tools panel is, in px. */
export const TOOLS_DRAWER_WIDTH = 280;

/** The least a drag to the right must travel, in px, to close the panel. */
const CLOSE_MIN_PX = 64;

/**
 * Whether a drag on the tools panel closes it: a fair travel to the right, and clearly more
 * sideways than vertical, so that a tap that slipped a little stays a tap. The right edge of the
 * screen belongs to Android's back gesture: the panel never opens by a drag from it.
 */
export function dragCloses(dx: number, dy: number, width: number): boolean {
  return dx >= Math.min(CLOSE_MIN_PX, width / 2) && Math.abs(dx) > Math.abs(dy) * 2;
}

/** How far the panel follows a drag to the right: never to the left of where it sits. */
function dragOffset(dx: number): number {
  return Math.max(0, Math.min(dx, TOOLS_DRAWER_WIDTH));
}

/** How the panel follows the finger, in the tests as in the app: an animated slide in both. */
export interface DragMotion {
  /** Puts the panel right away at `x` px from where it sits. */
  setValue: (x: number) => void;
  /** Slides the panel to `x` px, and says so once it has arrived. */
  go: (x: number, done?: () => void) => void;
}

/**
 * The drag handlers of the panel, handed to `PanResponder` in the app and driven by hand in the
 * tests. When a drag closes, the panel itself animates its way out (`onDraggedClose`): the
 * handlers only decide, they do not slide anything.
 */
export function toolsDragHandlers(
  motion: DragMotion,
  onDraggedClose: () => void,
): {
  onMoveShouldSetPanResponder: (event: unknown, gesture: { dx: number; dy: number }) => boolean;
  onPanResponderMove: (event: unknown, gesture: { dx: number }) => void;
  onPanResponderRelease: (event: unknown, gesture: { dx: number; dy: number }) => void;
} {
  return {
    // A drag to the right becomes the panel's: a tap, or a scroll-like vertical slip, stays a press.
    onMoveShouldSetPanResponder: (_event, gesture) =>
      Math.abs(gesture.dx) > 8 && Math.abs(gesture.dx) > Math.abs(gesture.dy),
    onPanResponderMove: (_event, gesture) => {
      motion.setValue(dragOffset(gesture.dx));
    },
    onPanResponderRelease: (_event, gesture) => {
      if (dragCloses(gesture.dx, gesture.dy, TOOLS_DRAWER_WIDTH)) {
        onDraggedClose();
      } else {
        motion.go(0);
      }
    },
  };
}

/** The panel's motion in the app: an animated value, slid by the core Animated. */
function animatedMotion(): DragMotion & { value: Animated.Value } {
  // Le panneau commence hors écran, à droite : il glisse vers sa place à l'ouverture.
  const value = new Animated.Value(TOOLS_DRAWER_WIDTH);
  return {
    value,
    setValue: (x) => {
      value.setValue(x);
    },
    go: (x, done) => {
      Animated.timing(value, {
        toValue: x,
        duration: 120,
        useNativeDriver: false,
      }).start(() => {
        done?.();
      });
    },
  };
}

/** How long the drawer's comings and goings last, in ms. */
const DRAWER_DURATION = 150;

/** The lists, read from the server: the tools menu re-reads them each time it opens. */
function readListsFromServer(): Promise<ListSummary[]> {
  return listsApi.listLists();
}

/** The Lists screen, over the screen on show. */
function openListsScreen(): void {
  router.push('/lists');
}

/**
 * The count of the entry « Entraînement » (#328), read from the server each time the menu opens:
 * the active program and the profile (for the day of the review). A profile that cannot be read
 * only leaves the review out; without a program, there is no count.
 */
async function readTrainingCountFromServer(): Promise<string | null> {
  const [active, profile] = await Promise.all([
    trainingApi.getProgram(),
    trainingApi.getProfile().catch(() => null),
  ]);
  return trainingCountLabel(active, profile);
}

/** The Entraînement screen, over the screen on show. */
function openTrainingScreen(): void {
  router.push('/training');
}

/**
 * The count of the entry « Rappels » (#282): the active reminders whose hour falls today, read
 * from the server each time the menu opens; none for zero.
 */
async function readRemindersCountFromServer(): Promise<string | null> {
  const reminders = await remindersApi.listReminders();
  return remindersTodayLabel(todayReminderCount(reminders, Date.now()));
}

/** The Rappels screen, over the screen on show. */
function openRemindersScreen(): void {
  router.push('/reminders');
}

/**
 * The count of the entry « Cuisine » (#586), read from the server each time the menu opens: the
 * dinner planned tonight (« ce soir : curry », #600), else how many recipes the notebook holds.
 */
function readRecipesCountFromServer(): Promise<string | null> {
  return cuisineCount(
    () => recipesApi.countRecipes(),
    (day) => mealsApi.getWeek(day),
    localDateOf(new Date()),
  );
}

/** The Cuisine page, over the screen on show. */
function openRecipesScreen(): void {
  router.push('/recipes');
}

/** The briefing of the day (#386): opened, or written first; a failure is told by an alert. */
function openBriefingOfDay(): void {
  void openBriefing();
}

export interface ToolsMenuProps {
  /** The lists, with their counts; injected by the tests. */
  readLists?: () => Promise<ListSummary[]>;
  /** Opens the Lists screen; injected by the tests. */
  onOpenLists?: () => void;
  /** The count of the entry « Entraînement », `null` for none; injected by the tests. */
  readTraining?: () => Promise<string | null>;
  /** Opens the Entraînement screen; injected by the tests. */
  onOpenTraining?: () => void;
  /** The count of the entry « Rappels », `null` for none; injected by the tests. */
  readReminders?: () => Promise<string | null>;
  /** Opens the Rappels screen; injected by the tests. */
  onOpenReminders?: () => void;
  /** The count of the entry « Cuisine », `null` for none; injected by the tests. */
  readRecipes?: () => Promise<string | null>;
  /** Opens the Cuisine page; injected by the tests. */
  onOpenRecipes?: () => void;
  /** Opens the briefing of the day, written first if need be; injected by the tests. */
  onOpenBriefing?: () => void;
}

/**
 * The tools button of a discussion screen's header (the grid icon, at the right), and the drawer
 * it opens: a panel on the right, over a dimmed screen, with the tools and their count. It opens
 * only by its button — the screen's right edge serves Android's back gesture — and closes by the
 * cross, a drag to the right, a touch beside it, or Android's back button.
 */
export function ToolsMenu({
  readLists = readListsFromServer,
  onOpenLists = openListsScreen,
  readTraining = readTrainingCountFromServer,
  onOpenTraining = openTrainingScreen,
  readReminders = readRemindersCountFromServer,
  onOpenReminders = openRemindersScreen,
  readRecipes = readRecipesCountFromServer,
  onOpenRecipes = openRecipesScreen,
  onOpenBriefing = openBriefingOfDay,
}: ToolsMenuProps) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Ouvrir les outils"
        style={styles.button}
        onPress={() => {
          setOpen(true);
        }}
      >
        <Icon
          icon={LayoutGrid}
          size={iconSize.header}
          color={colors.textStrong}
          testID="tools-icon"
        />
      </Pressable>
      {open && (
        <ToolsDrawer
          readLists={readLists}
          onOpenLists={() => {
            setOpen(false);
            onOpenLists();
          }}
          readTraining={readTraining}
          onOpenTraining={() => {
            setOpen(false);
            onOpenTraining();
          }}
          readReminders={readReminders}
          onOpenReminders={() => {
            setOpen(false);
            onOpenReminders();
          }}
          readRecipes={readRecipes}
          onOpenRecipes={() => {
            setOpen(false);
            onOpenRecipes();
          }}
          onOpenBriefing={() => {
            setOpen(false);
            onOpenBriefing();
          }}
          onClose={() => {
            setOpen(false);
          }}
        />
      )}
    </>
  );
}

/** How the count of the « Listes » entry stands: read each time the drawer opens. */
type Count =
  { stage: 'loading' } | { stage: 'ready'; total: number } | { stage: 'failed'; message: string };

interface ToolsDrawerProps {
  readLists: () => Promise<ListSummary[]>;
  onOpenLists: () => void;
  readTraining: () => Promise<string | null>;
  onOpenTraining: () => void;
  readReminders: () => Promise<string | null>;
  onOpenReminders: () => void;
  readRecipes: () => Promise<string | null>;
  onOpenRecipes: () => void;
  onOpenBriefing: () => void;
  onClose: () => void;
}

/**
 * The count of an entry that says nothing when it fails (« Entraînement », « Rappels »,
 * « Cuisine »): their
 * page says the failure itself, the drawer says it once, under « Listes ». A new read cancels the
 * one still on its way, and the drawer's closing cancels the last.
 */
function useEntryCount(read: () => Promise<string | null>): [string | null, () => void] {
  const [label, setLabel] = useState<string | null>(null);
  const cancelRead = useRef<(() => void) | null>(null);
  const reread = useCallback(() => {
    cancelRead.current?.();
    let current = true;
    read().then(
      (value) => {
        if (current) setLabel(value);
      },
      () => {
        // Left without a count: see above.
      },
    );
    cancelRead.current = () => {
      current = false;
    };
  }, [read]);
  useEffect(() => {
    reread();
  }, [reread]);
  useEffect(
    () => () => {
      cancelRead.current?.();
    },
    [],
  );
  return [label, reread];
}

function ToolsDrawer({
  readLists,
  onOpenLists,
  readTraining,
  onOpenTraining,
  readReminders,
  onOpenReminders,
  readRecipes,
  onOpenRecipes,
  onOpenBriefing,
  onClose,
}: ToolsDrawerProps) {
  const insets = useSafeAreaInsets();
  const [count, setCount] = useState<Count>({ stage: 'loading' });
  // The counts of « Entraînement » and « Rappels »: none until read, and none when the read fails.
  const [trainingCount, readTrainingCount] = useEntryCount(readTraining);
  const [remindersCount, readRemindersCount] = useEntryCount(readReminders);
  const [recipesCount, readRecipesCount] = useEntryCount(readRecipes);
  const [motion] = useState(animatedMotion);
  const [veil] = useState(() => new Animated.Value(0));
  const [responder] = useState(() => PanResponder.create(toolsDragHandlers(motion, closeAnimated)));
  const closing = useRef(false);

  // À l'ouverture : le voile fond, et le panneau glisse depuis la droite jusqu'à sa place.
  useEffect(() => {
    Animated.parallel([
      // Le driver JS : l'animation est la même dans les tests, où elle doit être visible.
      Animated.timing(veil, { toValue: 1, duration: DRAWER_DURATION, useNativeDriver: false }),
      Animated.timing(motion.value, {
        toValue: 0,
        duration: 200,
        useNativeDriver: false,
      }),
    ]).start();
  }, [motion, veil]);

  /** Slides the drawer out to the right, fades the veil, then really closes. */
  function closeAnimated(): void {
    if (closing.current) return;
    closing.current = true;
    Animated.parallel([
      Animated.timing(veil, { toValue: 0, duration: DRAWER_DURATION, useNativeDriver: false }),
      Animated.timing(motion.value, {
        toValue: TOOLS_DRAWER_WIDTH,
        duration: 200,
        useNativeDriver: false,
      }),
    ]).start(() => {
      onClose();
    });
  }

  // The read of the count, redone at the opening and each time the lists changed while the
  // drawer stays open (a reply of Murphy's that touched them just ended, #277). A new read
  // cancels the one still on its way: an older answer coming last cannot show an old total.
  const cancelCountRead = useRef<(() => void) | null>(null);
  const readCount = useCallback(() => {
    cancelCountRead.current?.();
    let current = true;
    readLists().then(
      (lists) => {
        if (current) {
          setCount({
            stage: 'ready',
            total: lists.reduce((total, list) => total + list.todoCount, 0),
          });
        }
      },
      (error: unknown) => {
        // The entry stays, without its count: the Lists screen says the failure itself.
        if (current) setCount({ stage: 'failed', message: failureMessage(failureOf(error)) });
      },
    );
    const cancel = () => {
      current = false;
    };
    cancelCountRead.current = cancel;
    return cancel;
  }, [readLists]);

  useEffect(() => readCount(), [readCount]);
  // A reply of Murphy's may have noted a session done, moved one, set a reminder or kept a
  // recipe: the other counts are read again with the lists'.
  useEffect(
    () =>
      onListsChanged(() => {
        readCount();
        readTrainingCount();
        readRemindersCount();
        readRecipesCount();
      }),
    [readCount, readTrainingCount, readRemindersCount, readRecipesCount],
  );
  // A reply of Murphy's that created, cancelled or stopped a reminder or a timer (#283).
  useEffect(() => onRemindersChanged(readRemindersCount), [readRemindersCount]);
  useEffect(
    () => () => {
      cancelCountRead.current?.();
    },
    [],
  );

  return (
    <Modal
      testID="tools-drawer"
      visible
      transparent
      animationType="none"
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={closeAnimated}
    >
      {/* Le panneau d'abord, pour les lecteurs d'écran ; la zone « Fermer » le suit. */}
      <Animated.View testID="tools-drawer-veil" style={[styles.veil, { opacity: veil }]}>
        <Animated.View
          testID="tools-drawer-panel"
          accessibilityViewIsModal
          onAccessibilityEscape={onClose}
          style={[
            styles.panel,
            {
              paddingTop: insets.top + spacing[4],
              paddingBottom: insets.bottom,
              // Une valeur interpolée plutôt que brute : la valeur brute plante dans les tests.
              transform: [
                {
                  translateX: motion.value.interpolate({
                    inputRange: [0, TOOLS_DRAWER_WIDTH],
                    outputRange: [0, TOOLS_DRAWER_WIDTH],
                  }),
                },
              ],
            },
          ]}
          {...responder.panHandlers}
        >
          <View style={styles.header}>
            <Text accessibilityRole="header" style={styles.title}>
              Outils
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Fermer les outils"
              style={styles.close}
              onPress={closeAnimated}
            >
              <Icon icon={X} size={iconSize.small} color={colors.textSecondary} />
            </Pressable>
          </View>
          <View style={styles.entries}>
            {/* En tête, sans compteur : le briefing du jour s'ouvre, ou se rédige (#386). */}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Briefing du jour"
              style={styles.entry}
              onPress={onOpenBriefing}
            >
              <Icon
                icon={Sunrise}
                size={iconSize.menu}
                color={colors.accent}
                testID="tools-briefing-icon"
              />
              <Text style={styles.entryText}>Briefing du jour</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={
                count.stage === 'ready' ? `Listes, ${todoCountLabel(count.total)}` : 'Listes'
              }
              style={styles.entry}
              onPress={onOpenLists}
            >
              <Icon icon={ListChecks} size={iconSize.menu} color={colors.accent} />
              <Text style={styles.entryText}>Listes</Text>
              {count.stage === 'ready' && (
                <Text numberOfLines={1} style={styles.entryCount}>
                  {todoCountLabel(count.total)}
                </Text>
              )}
            </Pressable>
            {count.stage === 'failed' && (
              <Text accessibilityLiveRegion="polite" style={styles.failure}>
                {count.message}
              </Text>
            )}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={
                remindersCount === null ? 'Rappels' : `Rappels, ${remindersCount}`
              }
              style={styles.entry}
              onPress={onOpenReminders}
            >
              <Icon
                icon={Bell}
                size={iconSize.menu}
                color={colors.accent}
                testID="tools-reminders-icon"
              />
              <Text style={styles.entryText}>Rappels</Text>
              {remindersCount !== null && (
                <Text numberOfLines={1} style={styles.entryCount}>
                  {remindersCount}
                </Text>
              )}
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={
                trainingCount === null ? 'Entraînement' : `Entraînement, ${trainingCount}`
              }
              style={styles.entry}
              onPress={onOpenTraining}
            >
              <Icon
                icon={Dumbbell}
                size={iconSize.menu}
                color={colors.accent}
                testID="tools-training-icon"
              />
              <Text style={styles.entryText}>Entraînement</Text>
              {trainingCount !== null && (
                <Text numberOfLines={1} style={styles.entryCount}>
                  {trainingCount}
                </Text>
              )}
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={recipesCount === null ? 'Cuisine' : `Cuisine, ${recipesCount}`}
              style={styles.entry}
              onPress={onOpenRecipes}
            >
              <Icon
                icon={ChefHat}
                size={iconSize.menu}
                color={colors.accent}
                testID="tools-recipes-icon"
              />
              <Text style={styles.entryText}>Cuisine</Text>
              {recipesCount !== null && (
                <Text numberOfLines={1} style={styles.entryCount}>
                  {recipesCount}
                </Text>
              )}
            </Pressable>
          </View>
        </Animated.View>
        <Pressable
          testID="tools-drawer-backdrop"
          accessibilityRole="button"
          accessibilityLabel="Fermer le menu des outils"
          style={styles.backdrop}
          onPress={closeAnimated}
        />
      </Animated.View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  button: {
    minWidth: MIN_TOUCH,
    minHeight: MIN_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
  },
  // Le panneau d'abord dans l'ordre de lecture, mais posé à droite : `row-reverse`, comme
  // `column-reverse` pose le panneau du bas (`BottomSheet`).
  veil: { flex: 1, flexDirection: 'row-reverse', backgroundColor: colors.backdrop },
  backdrop: { flex: 1 },
  panel: {
    width: TOOLS_DRAWER_WIDTH,
    backgroundColor: colors.surface,
    borderTopLeftRadius: radii.drawer,
    borderBottomLeftRadius: radii.drawer,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: spacing[4],
    paddingRight: spacing[2],
  },
  title: {
    flex: 1,
    color: colors.textStrong,
    fontFamily: fontFamily.bold,
    fontSize: fontSize.body,
  },
  close: {
    minWidth: MIN_TOUCH,
    minHeight: MIN_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
  },
  entries: { marginTop: spacing[2] },
  entry: {
    minHeight: MIN_TOUCH,
    flexDirection: 'row',
    alignItems: 'center',
    gap: MENU_ICON_GAP,
    paddingHorizontal: spacing[4],
  },
  entryText: {
    // Le nom occupe la place : le compteur va à droite, comme dans la maquette. Il ne rétrécit
    // jamais : un compteur long (« ce soir : … », #600) se coupe à sa place.
    flexGrow: 1,
    flexShrink: 0,
    color: colors.text,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.body,
  },
  entryCount: {
    flexShrink: 1,
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
  failure: {
    color: colors.danger,
    fontFamily: fontFamily.medium,
    fontSize: fontSize.caption,
    paddingHorizontal: spacing[4],
    marginTop: spacing[1],
  },
});
