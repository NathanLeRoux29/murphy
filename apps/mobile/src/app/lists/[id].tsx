import { router, Stack, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  KeyboardAvoidingView,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { ListDetailResponse, ListItem } from '@murphy/shared';

import { listsApi } from '../../api';
import { attemptListChange, type ListOutcome } from '../../api/lists';
import { failureMessage, failureOf } from '../../api/errors';
import { BackButton } from '../../components/BackButton';
import { Check, EllipsisVertical, Plus } from '../../components/icons';
import { Icon } from '../../components/Icon';
import { ListMenuPanel } from '../../components/ListMenuPanel';
import { ListItemPanel } from '../../components/ListItemPanel';
import { colors, fontFamily, fontSize, iconSize, MIN_TOUCH, radii, spacing } from '../../theme';

/** How the screen's read stands: redone each time the screen comes on focus. */
type Load =
  | { stage: 'loading' }
  | { stage: 'failed'; message: string }
  | { stage: 'ready'; list: ListDetailResponse['list']; items: ListItem[] };

/** The item whose panel is open, on the step a screen reader asked for, if any. */
interface ItemRequest {
  item: ListItem;
  step: 'modify' | 'delete' | null;
}

/** The actions screen readers offer on an item, besides its long press. */
const ITEM_ACTIONS = [
  { name: 'modify', label: 'Modifier' },
  { name: 'delete', label: 'Supprimer' },
] as const;

function isItemAction(name: string): 'modify' | 'delete' | undefined {
  return ITEM_ACTIONS.some((action) => action.name === name)
    ? (name as 'modify' | 'delete')
    : undefined;
}

/**
 * A list of the owner (issue #276, maquette de l'étape 6, section 2) : the add field on top, the
 * items to do, then the checked ones, struck through, under « Cochés (N) » with « Vider les
 * cochés ». A long press on an item opens « Modifier » and « Supprimer » ; the « Menu de la
 * liste » button renames or deletes the list, the deletion confirmed. The page is read again
 * each time it comes on focus, so that what Murphy changed in the meantime shows.
 */
export default function ListScreen() {
  const params = useLocalSearchParams<{ id: string }>();
  const id = params.id;
  const insets = useSafeAreaInsets();
  const [load, setLoad] = useState<Load>({ stage: 'loading' });
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [itemRequest, setItemRequest] = useState<ItemRequest | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  // Les éléments dont la requête est en cours : un nouvel appui sur l'un d'eux n'envoie rien,
  // et un échec ne remet en cause que lui, jamais les changements réussis entre-temps.
  const busyItems = useRef(new Set<string>());
  // Set at once: a second press in the same frame, before the field is emptied, does nothing.
  const adding = useRef(false);

  useFocusEffect(
    useCallback(() => {
      let current = true;
      listsApi
        .getList(id)
        .then((detail) => {
          if (current) setLoad({ stage: 'ready', list: detail.list, items: detail.items });
        })
        .catch((failure: unknown) => {
          // Nothing stale is kept from an earlier read: the failure is said instead.
          if (current) setLoad({ stage: 'failed', message: failureMessage(failureOf(failure)) });
        });
      return () => {
        current = false;
      };
    }, [id]),
  );

  /** Adds what the field holds, at the end of the to-do items; a failure keeps the text. */
  async function add(): Promise<void> {
    const value = text.trim();
    if (value === '' || adding.current) return;
    adding.current = true;
    setError(null);
    const outcome = await attemptListChange(async () => {
      const added = await listsApi.addItems(id, [value]);
      setLoad((current) =>
        current.stage === 'ready' ? { ...current, items: [...current.items, ...added] } : current,
      );
      AccessibilityInfo.announceForAccessibility(`Ajouté : ${added[0]?.text ?? value}`);
    });
    adding.current = false;
    // Ce qui a été tapé pendant la requête reste : seul le texte envoyé s'efface.
    if (outcome.ok) setText((current) => (current === value ? '' : current));
    else setError(outcome.message);
  }

  /** Checks or unchecks `item` at once; if the server refused, only `item` goes back. */
  async function toggle(item: ListItem): Promise<void> {
    if (busyItems.current.has(item.id)) return;
    busyItems.current.add(item.id);
    setError(null);
    // Sa place d'avant le cochage, pour la reprendre telle quelle si le serveur refuse.
    const place = load.stage === 'ready' ? load.items.findIndex((i) => i.id === item.id) : -1;
    setLoad((current) => {
      if (current.stage !== 'ready') return current;
      const items = current.items;
      const without = items.filter((i) => i.id !== item.id);
      const next: ListItem = { ...item, checked: !item.checked };
      // Checking makes the item the most recently checked: first among the checked ones, right
      // after the to-do ones. Unchecking puts it back at the end of the to-do ones. Both are the
      // same place: right where the to-do block ends.
      const at = without.filter((i) => !i.checked).length;
      return {
        ...current,
        items: [...without.slice(0, at), next, ...without.slice(at)],
      };
    });
    const outcome = await attemptListChange(async () => {
      const saved = await listsApi.setItemChecked(id, item.id, !item.checked);
      setLoad((current) =>
        current.stage === 'ready'
          ? { ...current, items: current.items.map((i) => (i.id === saved.id ? saved : i)) }
          : current,
      );
    });
    busyItems.current.delete(item.id);
    if (!outcome.ok) {
      // L'élément seul reprend exactement sa place d'avant le cochage : un changement réussi
      // entre-temps (un autre cochage, un ajout) reste, lui, en place.
      setLoad((current) => {
        if (current.stage !== 'ready' || place < 0) return current;
        const items = current.items.filter((i) => i.id !== item.id);
        const at = Math.min(place, items.length);
        return { ...current, items: [...items.slice(0, at), item, ...items.slice(at)] };
      });
      setError(outcome.message);
    }
  }

  /** Removes the checked items; a failure keeps them, with the message. */
  async function clearChecked(): Promise<void> {
    setError(null);
    const outcome = await attemptListChange(async () => {
      await listsApi.clearChecked(id);
      setLoad((current) =>
        current.stage === 'ready'
          ? { ...current, items: current.items.filter((i) => !i.checked) }
          : current,
      );
      AccessibilityInfo.announceForAccessibility('Cochés vidés');
    });
    if (!outcome.ok) setError(outcome.message);
  }

  /** Changes the text of `item`; the panel shows the failure, if any. */
  function saveItem(item: ListItem, text: string): Promise<ListOutcome> {
    return attemptListChange(async () => {
      const saved = await listsApi.setItemText(id, item.id, text);
      setLoad((current) =>
        current.stage === 'ready'
          ? { ...current, items: current.items.map((i) => (i.id === saved.id ? saved : i)) }
          : current,
      );
      setItemRequest(null);
      AccessibilityInfo.announceForAccessibility(`Modifié : ${saved.text}`);
    });
  }

  /** Removes `item`; the panel shows the failure, if any. */
  function deleteItem(item: ListItem): Promise<ListOutcome> {
    return attemptListChange(async () => {
      await listsApi.deleteItem(id, item.id);
      setLoad((current) =>
        current.stage === 'ready'
          ? { ...current, items: current.items.filter((i) => i.id !== item.id) }
          : current,
      );
      setItemRequest(null);
      AccessibilityInfo.announceForAccessibility(`Supprimé : ${item.text}`);
    });
  }

  /** Renames the list; the menu shows the failure, if any. */
  function renameList(name: string): Promise<ListOutcome> {
    return attemptListChange(async () => {
      const renamed = await listsApi.renameList(id, name);
      setLoad((current) => (current.stage === 'ready' ? { ...current, list: renamed } : current));
      setMenuOpen(false);
      AccessibilityInfo.announceForAccessibility(`Renommée : ${renamed.name}`);
    });
  }

  /** Deletes the list, and goes back to the lists; the menu shows the failure, if any. */
  function deleteList(): Promise<ListOutcome> {
    return attemptListChange(async () => {
      await listsApi.deleteList(id);
      setMenuOpen(false);
      router.back();
    });
  }

  const ready = load.stage === 'ready';
  const toDo = ready ? load.items.filter((item) => !item.checked) : [];
  const checked = ready ? load.items.filter((item) => item.checked) : [];

  return (
    // L'en-tête est dessiné par l'écran : le titre est le nom de la liste, relit à chaque rendu,
    // et le bouton « Menu de la liste » l'accompagne, comme dans la maquette.
    <>
      <Stack.Screen options={{ headerShown: false }} />
      <KeyboardAvoidingView testID="list-screen" behavior="padding" style={styles.screen}>
        <View testID="list-header" style={[styles.header, { paddingTop: insets.top + spacing[2] }]}>
          <BackButton
            label="Retour aux listes"
            onPress={() => {
              router.back();
            }}
          />
          <Text
            testID="list-title"
            accessibilityRole="header"
            numberOfLines={1}
            style={styles.title}
          >
            {load.stage === 'ready' ? load.list.name : 'Liste'}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Menu de la liste"
            style={styles.menuButton}
            onPress={() => {
              setMenuOpen(true);
            }}
          >
            <Icon icon={EllipsisVertical} size={iconSize.header} color={colors.textStrong} />
          </Pressable>
        </View>

        {load.stage === 'loading' && <Text style={styles.hint}>Chargement…</Text>}
        {load.stage === 'failed' && (
          <Text testID="list-failed" accessibilityLiveRegion="polite" style={styles.errorText}>
            {load.message}
          </Text>
        )}
        {ready && (
          <ScrollView
            testID="list-content"
            style={styles.body}
            contentContainerStyle={[styles.content, { paddingBottom: insets.bottom }]}
            keyboardShouldPersistTaps="handled"
          >
            <View style={styles.addField}>
              <TextInput
                testID="list-add-field"
                accessibilityLabel="Ajouter un élément"
                style={styles.addFieldInput}
                value={text}
                onChangeText={setText}
                onSubmitEditing={() => {
                  void add();
                }}
                returnKeyType="done"
                placeholder="Ajouter un élément"
                placeholderTextColor={colors.textSecondary}
              />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Ajouter"
                style={styles.addButton}
                onPress={() => {
                  void add();
                }}
              >
                <Icon icon={Plus} size={iconSize.medium} color={colors.textStrong} />
              </Pressable>
            </View>
            {error !== null && (
              <Text testID="list-error" accessibilityLiveRegion="polite" style={styles.errorText}>
                {error}
              </Text>
            )}
            <View>
              {toDo.map((item) => (
                <ItemRow
                  key={item.id}
                  item={item}
                  onToggle={(target) => {
                    void toggle(target);
                  }}
                  onOpen={setItemRequest}
                />
              ))}
            </View>
            {checked.length > 0 && (
              <>
                <View style={styles.checkedHead}>
                  <Text style={styles.checkedTitle}>{`Cochés (${String(checked.length)})`}</Text>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Vider les cochés"
                    style={styles.clearButton}
                    onPress={() => {
                      void clearChecked();
                    }}
                  >
                    <Text style={styles.clearText}>Vider les cochés</Text>
                  </Pressable>
                </View>
                <View>
                  {checked.map((item) => (
                    <ItemRow
                      key={item.id}
                      item={item}
                      onToggle={(target) => {
                        void toggle(target);
                      }}
                      onOpen={setItemRequest}
                    />
                  ))}
                </View>
              </>
            )}
          </ScrollView>
        )}
        {itemRequest !== null && load.stage === 'ready' && (
          <ListItemPanel
            item={itemRequest.item}
            initialStep={
              itemRequest.step === 'modify'
                ? 'rename'
                : itemRequest.step === 'delete'
                  ? 'actions'
                  : null
            }
            save={(value) => saveItem(itemRequest.item, value)}
            remove={() => deleteItem(itemRequest.item)}
            onClose={() => {
              setItemRequest(null);
            }}
          />
        )}
        {menuOpen && load.stage === 'ready' && (
          <ListMenuPanel
            list={load.list}
            itemCount={load.items.length}
            rename={renameList}
            remove={deleteList}
            onClose={() => {
              setMenuOpen(false);
            }}
          />
        )}
      </KeyboardAvoidingView>
    </>
  );
}

/**
 * One item: its checkbox, its text, struck through once checked. The press toggles; the long
 * press opens « Modifier » and « Supprimer », which screen readers may ask for directly.
 */
function ItemRow({
  item,
  onToggle,
  onOpen,
}: {
  item: ListItem;
  onToggle: (item: ListItem) => void;
  onOpen: (request: ItemRequest) => void;
}) {
  return (
    <Pressable
      // L'identifiant plutôt que le texte : deux éléments peuvent porter le même texte.
      testID={`list-item-${item.id}`}
      accessibilityRole="checkbox"
      accessibilityLabel={item.text}
      accessibilityState={{ checked: item.checked }}
      accessibilityHint="Appui long pour modifier ou supprimer"
      accessibilityActions={ITEM_ACTIONS}
      onAccessibilityAction={({ nativeEvent: { actionName } }) => {
        const action = isItemAction(actionName);
        if (action !== undefined) onOpen({ item, step: action });
      }}
      style={[styles.item, item.checked && styles.itemChecked]}
      onPress={() => {
        onToggle(item);
      }}
      onLongPress={() => {
        onOpen({ item, step: null });
      }}
    >
      <View style={[styles.box, item.checked && styles.boxOn]}>
        {item.checked && <Icon icon={Check} size={iconSize.small} color={colors.textStrong} />}
      </View>
      <Text numberOfLines={2} style={[styles.itemText, item.checked && styles.itemTextChecked]}>
        {item.text}
      </Text>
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
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.body,
  },
  menuButton: {
    minWidth: MIN_TOUCH,
    minHeight: MIN_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
  },
  body: { flex: 1 },
  content: { padding: spacing[4], gap: spacing[3] },
  hint: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
    padding: spacing[4],
  },
  errorText: { color: colors.danger, fontFamily: fontFamily.medium, fontSize: fontSize.caption },
  addField: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[2],
  },
  addFieldInput: {
    flex: 1,
    minHeight: MIN_TOUCH,
    paddingHorizontal: spacing[3],
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.control,
    color: colors.text,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.body,
  },
  addButton: {
    minWidth: MIN_TOUCH,
    minHeight: MIN_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.control,
  },
  item: {
    minHeight: MIN_TOUCH,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[3],
    paddingVertical: spacing[2],
  },
  itemChecked: { opacity: 0.9 },
  box: {
    width: 24,
    height: 24,
    borderRadius: radii.control,
    borderWidth: 2,
    borderColor: colors.textSecondary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  boxOn: { borderColor: colors.accent },
  itemText: {
    flexShrink: 1,
    color: colors.text,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.body,
  },
  itemTextChecked: {
    color: colors.textSecondary,
    textDecorationLine: 'line-through',
  },
  checkedHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: spacing[2],
  },
  checkedTitle: {
    color: colors.textSecondary,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.caption,
  },
  clearButton: {
    minHeight: MIN_TOUCH,
    justifyContent: 'center',
    paddingHorizontal: spacing[1],
  },
  clearText: { color: colors.accent, fontFamily: fontFamily.semiBold, fontSize: fontSize.caption },
});
