import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { List, ListSummary } from '@murphy/shared';

import { listsApi } from '../../api';
import { attemptListChange, createListsClient, type ListOutcome } from '../../api/lists';
import { failureMessage, failureOf } from '../../api/errors';
import { ChevronRight, Plus } from '../../components/icons';
import { Icon } from '../../components/Icon';
import { ListNamePanel } from '../../components/ListNamePanel';
import { MenuButton } from '../../components/MenuButton';
import {
  OfflineBand,
  useOffline,
  useOwnOfflineBand,
  useRereadOnReconnect,
} from '../../components/OfflineBand';
import { listCountLabel } from '../../format/lists';
import { keptListLabel } from '../../format/shopping';
import { shoppingListCopy } from '../../lists/shoppingCopy';
import { onListsChanged } from '../../state/listsRefresh';
import { isOffline, readReported } from '../../training/offline';
import { colors, fontFamily, fontSize, iconSize, MIN_TOUCH, radii, spacing } from '../../theme';

/** How the page's read stands: redone each time the screen comes on focus. */
type Load =
  | { stage: 'loading' }
  | { stage: 'failed'; message: string }
  | {
      stage: 'ready';
      lists: ListSummary[];
      /** Without the network, when the copy of « Courses » shown alone was kept (#601). */
      keptAt: string | null;
    };

/** The list « Courses » kept on the phone (#601), as the only row of the page. */
async function keptShoppingList(): Promise<Load | null> {
  const copy = await shoppingListCopy.read();
  if (copy === null) return null;
  const { list, items } = copy.value;
  const todoCount = items.filter((item) => !item.checked).length;
  return {
    stage: 'ready',
    lists: [{ ...list, todoCount, itemCount: items.length }],
    keptAt: copy.savedAt,
  };
}

/**
 * The Lists screen (issue #276, maquette de l'étape 6, section 2) : the lists, with how many items
 * each still has to do, « Nouvelle liste », and the empty state of the mockup. The page is read
 * again each time it comes on focus (as Réglages re-read the agenda), so that what Murphy changed
 * in the meantime shows. The rows open the list's own screen. Without the network, the list
 * « Courses » kept on the phone (#601) is the only row, under the band « Hors connexion ».
 */
export default function ListsScreen() {
  const insets = useSafeAreaInsets();
  const [load, setLoad] = useState<Load>({ stage: 'loading' });
  const [creating, setCreating] = useState(false);
  // La relecture lancée par « Réessayer » : annulée à la fermeture de l'écran, et recouverte
  // par la suivante, pour ne rien écrire de périmé dans un écran démonté.
  const cancelPendingRead = useRef<(() => void) | null>(null);
  // Les créations faites sur cet écran : combien ont commencé, combien sont encore en route, et
  // la relecture de fond à refaire une fois qu'elles sont finies (#342).
  const changes = useRef<{ started: number; pending: number; again: (() => void) | null }>({
    started: 0,
    pending: 0,
    again: null,
  });

  /** Reads the lists; also what « Réessayer » does after a failed read. A `background` read (a
      reply of Murphy's ended, #277) keeps the lists shown when it fails, and changes nothing the
      owner did meanwhile: its answer is dropped if a creation was on its way at its start,
      started since or is still on its way, and it is made again once none is (#342). */
  const read = useCallback((background = false) => {
    let current = true;
    const attempt = (): void => {
      const startedBefore = changes.current.started;
      const busyAtStart = changes.current.pending > 0;
      readReported(createListsClient, (api) => api.listLists())
        .then((lists) => {
          if (!current) return;
          const stale =
            background &&
            (busyAtStart ||
              changes.current.started !== startedBefore ||
              changes.current.pending > 0);
          if (!stale) setLoad({ stage: 'ready', lists, keptAt: null });
          else if (changes.current.pending === 0) attempt();
          else changes.current.again = attempt;
        })
        .catch((error: unknown) =>
          // Sans réseau, la liste « Courses » gardée sur le téléphone reste ouvrable (#601).
          (isOffline(error) ? keptShoppingList() : Promise.resolve(null)).then((kept) => {
            if (!current) return;
            const failed: Load = kept ?? {
              stage: 'failed',
              message: failureMessage(failureOf(error)),
            };
            // Nothing stale is kept from an earlier read: the failure is said instead — but for a
            // read in the background, which keeps the lists shown.
            setLoad((shown) => (background && shown.stage === 'ready' ? shown : failed));
          }),
        );
    };
    attempt();
    return () => {
      current = false;
    };
  }, []);

  /** A creation sent from this screen, counted so a background read cannot undo it; the
      background read dropped meanwhile is made again once none is on its way. */
  async function change<T>(run: () => Promise<T>): Promise<ListOutcome<T>> {
    changes.current.started += 1;
    changes.current.pending += 1;
    try {
      return await attemptListChange(run);
    } finally {
      changes.current.pending -= 1;
      const again = changes.current.again;
      if (changes.current.pending === 0 && again !== null) {
        changes.current.again = null;
        again();
      }
    }
  }

  useFocusEffect(useCallback(() => read(), [read]));

  useEffect(
    () => () => {
      cancelPendingRead.current?.();
    },
    [],
  );

  /** Reads the lists again: a re-read still on its way is cancelled, and this one is registered
      to be cancelled at the screen's closing. */
  const reread = useCallback(
    (background = false): void => {
      cancelPendingRead.current?.();
      cancelPendingRead.current = read(background);
    },
    [read],
  );

  // Le bandeau « Hors connexion » de la page remplace celui du haut ; le réseau revenu, les listes
  // sont relues (#601).
  const offline = useOffline();
  useOwnOfflineBand();
  useRereadOnReconnect(reread);

  // Une réponse de Murphy a touché les listes pendant que l'écran restait ouvert : il les relit
  // de lui-même, en fond, comme au focus (#277).
  useEffect(
    () =>
      onListsChanged(() => {
        reread(true);
      }),
    [reread],
  );

  /** « Réessayer » : the old message is cleared and the loading comes back. The button leaves
      the screen while it loads, so one more press sends nothing. */
  function retry(): void {
    setLoad({ stage: 'loading' });
    reread();
  }

  /**
   * A list was created: its row goes in at once (the creation's answer says so), with nothing to
   * do yet, then the page is read again to take the server's order and counts. A failed re-read
   * keeps the row: the list exists. The row goes first after the fixed « À faire », like the
   * server's own order (the fixed list, then the most recently touched first): the creation must
   * not jump from the bottom to the top at the re-read.
   */
  function created(list: List): void {
    setCreating(false);
    AccessibilityInfo.announceForAccessibility(`Liste créée : ${list.name}`);
    setLoad((current) =>
      current.stage === 'ready'
        ? {
            ...current,
            lists: [
              ...current.lists.filter((shown) => shown.fixed),
              { ...list, todoCount: 0, itemCount: 0 },
              ...current.lists.filter((shown) => !shown.fixed),
            ],
          }
        : current,
    );
    void listsApi
      .listLists()
      .then((lists) => {
        setLoad({ stage: 'ready', lists, keptAt: null });
      })
      .catch(() => {
        // The row was added from the creation's answer; a failed read keeps it there.
      });
  }

  return (
    <View testID="lists-screen" style={styles.screen}>
      <View testID="lists-header" style={[styles.header, { paddingTop: insets.top + spacing[2] }]}>
        <MenuButton />
        <Text
          testID="lists-title"
          accessibilityRole="header"
          style={styles.title}
          numberOfLines={1}
        >
          Listes
        </Text>
      </View>
      <ScrollView
        style={styles.body}
        contentContainerStyle={[styles.content, { paddingBottom: insets.bottom }]}
        keyboardShouldPersistTaps="handled"
      >
        {offline && (
          <OfflineBand
            detail={
              load.stage === 'ready' && load.keptAt !== null ? keptListLabel(load.keptAt) : null
            }
          />
        )}
        {load.stage === 'loading' && <Text style={styles.hint}>Chargement…</Text>}
        {load.stage === 'failed' && (
          <>
            <Text testID="lists-failed" accessibilityLiveRegion="polite" style={styles.errorText}>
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
          </>
        )}
        {load.stage === 'ready' && (
          <View testID="lists-content" style={styles.list}>
            {load.lists.length === 0 ? (
              <View style={styles.empty}>
                <Text style={styles.emptyText}>
                  Pas encore de liste. Crée-en une ici, ou demande à Murphy : “Fais-moi une liste de
                  courses”.
                </Text>
              </View>
            ) : (
              <View style={styles.card}>
                {load.lists.map((summary) => (
                  <ListRow key={summary.id} summary={summary} />
                ))}
              </View>
            )}
            {load.keptAt !== null && (
              <Text style={styles.hint}>Les autres listes s’afficheront avec le réseau.</Text>
            )}
          </View>
        )}
        {load.stage !== 'loading' && (
          <Pressable
            testID="lists-new"
            accessibilityRole="button"
            accessibilityLabel="Nouvelle liste"
            style={styles.addButton}
            onPress={() => {
              setCreating(true);
            }}
          >
            <View style={styles.buttonContent}>
              <Icon
                icon={Plus}
                size={iconSize.medium}
                color={colors.accent}
                testID="lists-new-icon"
              />
              <Text style={styles.addButtonText}>Nouvelle liste</Text>
            </View>
          </Pressable>
        )}
      </ScrollView>
      {creating && (
        <ListNamePanel
          testID="lists-new"
          title="Nouvelle liste"
          hint="Une liste de choses à cocher : « Courses », « Films »…"
          save={async (name) => {
            const outcome = await change(() => listsApi.createList(name));
            if (outcome.ok) created(outcome.value);
            return outcome;
          }}
          onClose={() => {
            setCreating(false);
          }}
        />
      )}
    </View>
  );
}

/**
 * One list of the page: its name, how many items it still has to do, and its chevron. The name
 * and the count are said together to screen readers.
 */
function ListRow({ summary }: { summary: ListSummary }) {
  const count = listCountLabel(summary.todoCount, summary.itemCount);
  return (
    <Pressable
      testID="lists-row"
      accessibilityRole="button"
      accessibilityLabel={`${summary.name}, ${count}`}
      style={styles.row}
      onPress={() => {
        router.push(`/lists/${summary.id}`);
      }}
    >
      <Text numberOfLines={1} style={styles.rowName}>
        {summary.name}
      </Text>
      <Text style={styles.rowCount}>{count}</Text>
      <Icon icon={ChevronRight} size={iconSize.small} color={colors.textSecondary} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[1],
    paddingLeft: spacing[1],
    paddingRight: spacing[2],
    paddingBottom: spacing[2],
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  title: {
    flex: 1,
    color: colors.textStrong,
    fontFamily: fontFamily.bold,
    fontSize: fontSize.heading,
  },
  body: { flex: 1 },
  content: { padding: spacing[4], gap: spacing[3] },
  list: { gap: spacing[3] },
  hint: { color: colors.textSecondary, fontFamily: fontFamily.regular, fontSize: fontSize.caption },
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
  retryText: {
    color: colors.accent,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.body,
  },
  card: {
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.card,
    overflow: 'hidden',
  },
  row: {
    minHeight: MIN_TOUCH,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[3],
    paddingHorizontal: spacing[3],
    paddingVertical: spacing[2],
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  rowName: {
    // Le nom occupe la place : le compte et le chevron vont à droite, comme dans la maquette.
    flex: 1,
    color: colors.text,
    fontFamily: fontFamily.medium,
    fontSize: fontSize.body,
  },
  rowCount: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
  empty: {
    alignItems: 'center',
    gap: spacing[3],
    paddingTop: spacing[10],
    paddingBottom: spacing[4],
  },
  emptyText: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
    textAlign: 'center',
  },
  addButton: {
    minHeight: MIN_TOUCH,
    justifyContent: 'center',
    paddingHorizontal: spacing[3],
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.control,
  },
  addButtonText: {
    flexShrink: 1,
    color: colors.textStrong,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.body,
  },
  /** The icon and the label of the add button, on one line. */
  buttonContent: { flexDirection: 'row', alignItems: 'center', gap: spacing[3] },
});
