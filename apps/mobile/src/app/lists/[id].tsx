import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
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

import {
  MAX_LIST_ITEM_LENGTH,
  type Aisle,
  type ListDetailResponse,
  type ListItem,
} from '@murphy/shared';

import { listsApi } from '../../api';
import { attemptListChange, createListsClient, type ListOutcome } from '../../api/lists';
import { uuidParam } from '../../navigation/params';
import { failureMessage, failureOf } from '../../api/errors';
import { AisleTitle } from '../../components/AisleTitle';
import { BackButton } from '../../components/BackButton';
import { Check, EllipsisVertical, Plus, X } from '../../components/icons';
import { Icon } from '../../components/Icon';
import { ListMenuPanel } from '../../components/ListMenuPanel';
import { ListItemPanel } from '../../components/ListItemPanel';
import {
  OfflineBand,
  useOffline,
  useOwnOfflineBand,
  useRereadOnReconnect,
} from '../../components/OfflineBand';
import { aisleGroups, isShoppingList, keptListLabel } from '../../format/shopping';
import { shoppingListCopy } from '../../lists/shoppingCopy';
import { onListsChanged } from '../../state/listsRefresh';
import { isOffline, readReported } from '../../training/offline';
import { colors, fontFamily, fontSize, iconSize, MIN_TOUCH, radii, spacing } from '../../theme';

/** How the screen's read stands: redone each time the screen comes on focus. */
type Load =
  | { stage: 'loading' }
  | { stage: 'failed'; message: string }
  | {
      stage: 'ready';
      list: ListDetailResponse['list'];
      items: ListItem[];
      /** When the copy shown was kept, without the network (#601); `null` for the server's. */
      keptAt: string | null;
    };

/** The item whose panel is open, on the step a screen reader asked for, if any. */
interface ItemRequest {
  item: ListItem;
  step: 'modify' | 'delete' | null;
}

/**
 * An item added from the field, shown at once at the end of the to-do items (#538): on its way to
 * the server, or refused by it — then a press sends it again, and « Retirer » drops it.
 */
interface PendingItem {
  key: string;
  text: string;
  failed: boolean;
}

/** What the screen says when no well-formed list id came with the address. */
const NO_LIST = 'Liste introuvable.';

/** What the screen says when the aimed item is gone (modified, checked or removed elsewhere). */
const GONE_ITEM = 'Élément introuvable.';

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
 *
 * The list « Courses » (#601, mockup section 3) shows its items to do by aisle, in the order of a
 * shop, those without one last, as soon as one has an aisle; « Modifier » offers the aisles. It is
 * kept on the phone as the screen shows it, and read from that copy without the network, under the
 * band « Hors connexion »: changing it asks for the network.
 */
export default function ListScreen() {
  const params = useLocalSearchParams<{ id: string }>();
  // Un identifiant qui n'en est pas un (lien tronqué…) : la liste ne peut pas exister.
  const id = uuidParam(params.id);
  const insets = useSafeAreaInsets();
  const [load, setLoad] = useState<Load>({ stage: 'loading' });
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState('');
  // Le texte du champ, tenu à jour aussitôt : un second appui dans la même image, avant que le
  // champ vidé ne soit rendu, n'envoie rien.
  const fieldText = useRef('');
  const [pending, setPending] = useState<PendingItem[]>([]);
  const pendingCount = useRef(0);
  /** The added items whose request is on its way, by their key. */
  const sendingKeys = useRef(new Set<string>());
  const [itemRequest, setItemRequest] = useState<ItemRequest | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  // Les éléments dont la requête est en cours : un nouvel appui sur l'un d'eux attend sa fin
  // (`wantedChecks`), et un échec ne remet en cause que lui, jamais les changements réussis
  // entre-temps.
  const busyItems = useRef(new Set<string>());
  /** The last state asked for by a press on an item whose change is on its way (#518). */
  const wantedChecks = useRef(new Map<string, boolean>());
  /** The checked items are being cleared: one press sends one request. */
  const clearing = useRef(false);
  // La relecture lancée hors du focus (élément disparu) : annulée à la fermeture de l'écran,
  // et recouverte par la suivante, pour ne rien écrire de périmé dans un écran démonté.
  const cancelPendingRead = useRef<(() => void) | null>(null);
  // Les changements faits sur cet écran : combien ont commencé, combien sont encore en route, et
  // la relecture de fond à refaire une fois qu'ils sont finis. Une relecture de fond (#277)
  // partie pendant l'un d'eux, avant, ou rendue pendant, est périmée (#342).
  const changes = useRef<{ started: number; pending: number; again: (() => void) | null }>({
    started: 0,
    pending: 0,
    again: null,
  });

  /** Reads the list. The returned `done` says whether the read answered with a list (the
      callers that must know — say, to announce a gone element — wait for it); `cancel` keeps a
      still-running read from writing anything. A `background` read (a reply of Murphy's ended,
      #277) changes nothing the owner did meanwhile: its answer is dropped if a change was on its
      way at its start, started since or is still on its way, and it is made again once none is
      (#342); its failure keeps the list shown. */
  const read = useCallback(
    (background = false): { cancel: () => void; done: Promise<boolean> } => {
      if (id === undefined) {
        setLoad({ stage: 'failed', message: NO_LIST });
        return { cancel: () => undefined, done: Promise.resolve(false) };
      }
      let current = true;
      const attempt = (): Promise<boolean> => {
        const startedBefore = changes.current.started;
        const busyAtStart = changes.current.pending > 0;
        return readReported(createListsClient, (api) => api.getList(id))
          .then((detail) => {
            if (!current) return true;
            const stale =
              background &&
              (busyAtStart ||
                changes.current.started !== startedBefore ||
                changes.current.pending > 0);
            if (!stale) {
              setLoad({ stage: 'ready', list: detail.list, items: detail.items, keptAt: null });
            } else if (changes.current.pending === 0) void attempt();
            else
              changes.current.again = () => {
                void attempt();
              };
            return true;
          })
          .catch((failure: unknown) =>
            // Sans réseau, la liste « Courses » se relit depuis sa copie (#601).
            (isOffline(failure) ? shoppingListCopy.read() : Promise.resolve(null)).then((copy) => {
              if (!current) return false;
              if (copy?.value.list.id === id) {
                const { list, items } = copy.value;
                setLoad((shown) =>
                  background && shown.stage === 'ready' && shown.keptAt === null
                    ? shown
                    : { stage: 'ready', list, items, keptAt: copy.savedAt },
                );
                return true;
              }
              const failed: Load = {
                stage: 'failed',
                message: failureMessage(failureOf(failure)),
              };
              // Nothing stale is kept from an earlier read: the failure is said instead — but
              // for a read in the background, which keeps the list shown.
              setLoad((shown) => (background && shown.stage === 'ready' ? shown : failed));
              return false;
            }),
          );
      };
      return {
        cancel: () => {
          current = false;
        },
        done: attempt(),
      };
    },
    [id],
  );

  /** A change of the list sent from this screen, counted so a background read cannot undo it;
      the background read dropped meanwhile is made again once none is on its way. */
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

  useFocusEffect(useCallback(() => read().cancel, [read]));

  // La liste « Courses » est gardée sur le téléphone telle que l'écran la montre, à chaque
  // lecture et à chaque changement (#601) ; pas sa copie relue sans réseau.
  useEffect(() => {
    if (load.stage !== 'ready' || load.keptAt !== null || !isShoppingList(load.list.name)) return;
    void shoppingListCopy.keep(shoppingListCopy.startRead(), {
      list: load.list,
      items: load.items,
    });
  }, [load]);

  useEffect(
    () => () => {
      cancelPendingRead.current?.();
    },
    [],
  );

  /** Reads the list again: a re-read still on its way is cancelled, and this one is registered
      to be cancelled at the screen's closing. The promise says whether the list was read. */
  const reread = useCallback(
    (background = false): Promise<boolean> => {
      cancelPendingRead.current?.();
      const attempt = read(background);
      cancelPendingRead.current = attempt.cancel;
      return attempt.done;
    },
    [read],
  );

  // Le bandeau « Hors connexion » de l'écran remplace celui du haut ; le réseau revenu, la liste
  // est relue (#601).
  const offline = useOffline();
  useOwnOfflineBand();
  useRereadOnReconnect(reread);

  // Une réponse de Murphy a touché les listes pendant que l'écran restait ouvert : il relit
  // celle-ci de lui-même, en fond, sans défaire ce que le propriétaire change entre-temps (#277).
  useEffect(
    () =>
      onListsChanged(() => {
        void reread(true);
      }),
    [reread],
  );

  /** « Réessayer » : the old message is cleared and the loading comes back. The button leaves
      the screen while it loads, so one more press sends nothing. */
  function retry(): void {
    setLoad({ stage: 'loading' });
    void reread();
  }

  /** Whether a failure says the element (or the list) is gone: the list is read again. */
  function isGone(outcome: ListOutcome): boolean {
    return !outcome.ok && outcome.failure.kind === 'server' && outcome.failure.code === 'not_found';
  }

  /** Changes the field's text, kept at once in `fieldText`. */
  function editField(value: string): void {
    fieldText.current = value;
    setText(value);
  }

  /**
   * Adds what the field holds, at the end of the to-do items: shown at once as on its way, the
   * field emptied for the next one (#538).
   */
  function add(): void {
    const value = fieldText.current.trim();
    if (id === undefined || value === '') return;
    editField('');
    pendingCount.current += 1;
    const entry: PendingItem = {
      key: `pending-${String(pendingCount.current)}`,
      text: value,
      failed: false,
    };
    setPending((current) => [...current, entry]);
    void send(id, entry);
  }

  /** Sends an added item; a refusal leaves it shown, marked so, with the message. */
  async function send(listId: string, entry: PendingItem): Promise<void> {
    // Deux appuis sur un élément refusé, dans la même image, ne le renvoient qu'une fois.
    if (sendingKeys.current.has(entry.key)) return;
    sendingKeys.current.add(entry.key);
    setError(null);
    const drop = () => {
      setPending((current) => current.filter((shown) => shown.key !== entry.key));
    };
    const outcome = await change(async () => {
      const added = await listsApi.addItems(listId, [entry.text]);
      drop();
      // Une relecture de premier plan (focus, élément disparu) a pu le ramener du serveur
      // pendant l'envoi : il n'est pas ajouté une seconde fois.
      setLoad((current) => {
        if (current.stage !== 'ready') return current;
        const fresh = added.filter((i) => !current.items.some((shown) => shown.id === i.id));
        return { ...current, items: [...current.items, ...fresh] };
      });
      AccessibilityInfo.announceForAccessibility(`Ajouté : ${added[0]?.text ?? entry.text}`);
    });
    sendingKeys.current.delete(entry.key);
    if (outcome.ok) return;
    if (isGone(outcome)) {
      // La liste a disparu : l'écran se met au jour du serveur plutôt que de raconter le passé.
      drop();
      setError(null);
      void reread();
      return;
    }
    setPending((current) =>
      current.map((shown) => (shown.key === entry.key ? { ...shown, failed: true } : shown)),
    );
    setError(outcome.message);
  }

  /** Sends a refused item again, shown on its way once more. */
  function resend(entry: PendingItem): void {
    if (id === undefined || !entry.failed) return;
    setPending((current) =>
      current.map((shown) => (shown.key === entry.key ? { ...shown, failed: false } : shown)),
    );
    void send(id, { ...entry, failed: false });
  }

  /** Drops a refused item from the screen: nothing is sent. */
  function dropRefused(entry: PendingItem): void {
    setPending((current) => current.filter((shown) => shown.key !== entry.key));
  }

  /** Shows `item` checked or unchecked at once, where the toggle puts it. */
  function showToggled(item: ListItem): void {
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
  }

  /** Checks or unchecks `item` at once; if the server refused, only `item` goes back. */
  async function toggle(item: ListItem): Promise<void> {
    if (id === undefined) return;
    if (busyItems.current.has(item.id)) {
      // Un appui pendant l'envoi n'est pas perdu (#518) : l'écran le suit, et le dernier état
      // demandé part à la fin de la requête en cours, s'il diffère de celui enregistré.
      wantedChecks.current.set(item.id, !item.checked);
      showToggled(item);
      return;
    }
    busyItems.current.add(item.id);
    setError(null);
    // Sa place d'avant le cochage, pour la reprendre telle quelle si le serveur refuse.
    const place = load.stage === 'ready' ? load.items.findIndex((i) => i.id === item.id) : -1;
    showToggled(item);
    const result: { saved?: ListItem } = {};
    const outcome = await change(async () => {
      const saved = await listsApi.setItemChecked(id, item.id, !item.checked);
      result.saved = saved;
      // Un appui arrivé entre-temps garde son état à l'écran, jusqu'à son propre envoi.
      const pressedAgain = wantedChecks.current.has(saved.id);
      setLoad((current) =>
        current.stage === 'ready'
          ? {
              ...current,
              items: current.items.map((i) =>
                i.id === saved.id ? (pressedAgain ? { ...saved, checked: i.checked } : saved) : i,
              ),
            }
          : current,
      );
      AccessibilityInfo.announceForAccessibility(
        saved.checked ? `${saved.text} coché` : `${saved.text} décoché`,
      );
    });
    busyItems.current.delete(item.id);
    const wanted = wantedChecks.current.get(item.id);
    wantedChecks.current.delete(item.id);
    const { saved } = result;
    if (outcome.ok && saved !== undefined && wanted !== undefined && wanted !== saved.checked) {
      void toggle(saved);
      return;
    }
    if (outcome.ok && saved !== undefined && wanted !== undefined) {
      // Revenu à l'état enregistré : l'écran le reprend, à sa place.
      setLoad((current) =>
        current.stage === 'ready'
          ? { ...current, items: current.items.map((i) => (i.id === saved.id ? saved : i)) }
          : current,
      );
    }
    if (isGone(outcome)) {
      // L'élément (ou la liste) a disparu : la lecture repart sans message d'échec. Si la
      // liste est encore là, la disparition de l'élément est dite au lecteur d'écran, qui le
      // verrait partir sans un mot ; si la liste a disparu, l'écran d'échec le dira lui-même,
      // dans sa zone live : une seule voix, pas deux.
      setError(null);
      void reread().then((readAgain) => {
        if (readAgain) AccessibilityInfo.announceForAccessibility(GONE_ITEM);
      });
      return;
    }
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
      // Un appui retenu pendant l'envoi refusé part une fois, s'il diffère de l'état remis.
      if (wanted !== undefined && wanted !== item.checked) void toggle(item);
    }
  }

  /**
   * Removes the checked items at once, without waiting for the server (#518); a failure brings
   * them back at the end of the « Cochés » section, with the message.
   */
  async function clearChecked(): Promise<void> {
    if (id === undefined || load.stage !== 'ready' || clearing.current) return;
    clearing.current = true;
    setError(null);
    const removed = load.items.filter((i) => i.checked);
    setLoad((current) =>
      current.stage === 'ready'
        ? { ...current, items: current.items.filter((i) => !i.checked) }
        : current,
    );
    const outcome = await change(async () => {
      await listsApi.clearChecked(id);
      AccessibilityInfo.announceForAccessibility('Cochés vidés');
    });
    clearing.current = false;
    if (outcome.ok) {
      // Vidés sur le serveur : une relecture faite pendant l'envoi a pu les remettre à l'écran.
      const cleared = new Set(removed.map((i) => i.id));
      setLoad((current) =>
        current.stage === 'ready'
          ? { ...current, items: current.items.filter((i) => !cleared.has(i.id)) }
          : current,
      );
    }
    if (!outcome.ok && !isGone(outcome)) {
      // Ils reviennent en fin de section « Cochés », sauf ceux revenus entre-temps.
      setLoad((current) => {
        if (current.stage !== 'ready') return current;
        const back = removed.filter((i) => !current.items.some((shown) => shown.id === i.id));
        return { ...current, items: [...current.items, ...back] };
      });
    }
    if (isGone(outcome)) {
      setError(null);
      void reread();
    } else if (!outcome.ok) setError(outcome.message);
  }

  /** Changes the text of `item`, and its aisle when it changed; the panel shows the failure, if any. */
  function saveItem(item: ListItem, text: string, aisle: Aisle | null): Promise<ListOutcome> {
    if (id === undefined)
      return Promise.resolve({ ok: false, message: NO_LIST, failure: { kind: 'not_found' } });
    return change(async () => {
      const saved = await listsApi.updateItem(id, item.id, {
        text,
        ...(aisle !== item.aisle && { aisle }),
      });
      setLoad((current) =>
        current.stage === 'ready'
          ? { ...current, items: current.items.map((i) => (i.id === saved.id ? saved : i)) }
          : current,
      );
      setItemRequest(null);
      AccessibilityInfo.announceForAccessibility(`Modifié : ${saved.text}`);
    }).then((outcome) => {
      if (isGone(outcome)) {
        // L'élément a disparu (modifié ou supprimé ailleurs) : le panneau se ferme, la liste
        // est relue, et le message est laissé à la zone live de l'écran, qui l'annonce déjà —
        // une seule voix, pas deux.
        setItemRequest(null);
        setError(GONE_ITEM);
        void reread();
      }
      return outcome;
    });
  }

  /** Removes `item`; the panel shows the failure, if any. */
  function deleteItem(item: ListItem): Promise<ListOutcome> {
    if (id === undefined)
      return Promise.resolve({ ok: false, message: NO_LIST, failure: { kind: 'not_found' } });
    return change(async () => {
      await listsApi.deleteItem(id, item.id);
      setLoad((current) =>
        current.stage === 'ready'
          ? { ...current, items: current.items.filter((i) => i.id !== item.id) }
          : current,
      );
      setItemRequest(null);
      AccessibilityInfo.announceForAccessibility(`Supprimé : ${item.text}`);
    }).then((outcome) => {
      if (isGone(outcome)) {
        // Déjà supprimé ailleurs : autant considérer la suppression faite, comme pour la
        // liste entière. Le panneau se ferme, la liste est relue, sans message d'échec, et
        // la suppression est dite comme une suppression normale.
        setItemRequest(null);
        setError(null);
        AccessibilityInfo.announceForAccessibility(`Supprimé : ${item.text}`);
        void reread();
      }
      return outcome;
    });
  }

  /** Renames the list; the menu shows the failure, if any. */
  function renameList(name: string): Promise<ListOutcome> {
    if (id === undefined)
      return Promise.resolve({ ok: false, message: NO_LIST, failure: { kind: 'not_found' } });
    return change(async () => {
      const renamed = await listsApi.renameList(id, name);
      setLoad((current) => (current.stage === 'ready' ? { ...current, list: renamed } : current));
      setMenuOpen(false);
      AccessibilityInfo.announceForAccessibility(`Renommée : ${renamed.name}`);
    });
  }

  /** Deletes the list, and goes back to the lists; the menu shows the failure, if any. */
  function deleteList(): Promise<ListOutcome> {
    if (id === undefined)
      return Promise.resolve({ ok: false, message: NO_LIST, failure: { kind: 'not_found' } });
    return change(async () => {
      try {
        await listsApi.deleteList(id);
      } catch (error) {
        const failure = failureOf(error);
        // Déjà supprimée ailleurs : autant la considérer partie, et revenir aux listes.
        if (!(failure.kind === 'server' && failure.code === 'not_found')) throw error;
      }
      setMenuOpen(false);
      router.back();
    });
  }

  const ready = load.stage === 'ready';
  const toDo = ready ? load.items.filter((item) => !item.checked) : [];
  const checked = ready ? load.items.filter((item) => item.checked) : [];
  const shopping = ready && isShoppingList(load.list.name);
  // Par rayon dès qu'un élément en a un : sinon, un seul groupe « Sans rayon » ne dirait rien.
  const groups = shopping && toDo.some((item) => item.aisle !== null) ? aisleGroups(toDo) : null;
  const band = offline && (
    <OfflineBand detail={ready && load.keptAt !== null ? keptListLabel(load.keptAt) : null} />
  );

  return (
    // L'en-tête est dessiné par l'écran : le titre est le nom de la liste, relu à chaque rendu,
    // et le bouton « Menu de la liste » l'accompagne, comme dans la maquette.
    <KeyboardAvoidingView testID="list-screen" behavior="padding" style={styles.screen}>
      <View testID="list-header" style={[styles.header, { paddingTop: insets.top + spacing[2] }]}>
        <BackButton
          label="Retour aux listes"
          onPress={() => {
            router.back();
          }}
        />
        <Text testID="list-title" accessibilityRole="header" numberOfLines={1} style={styles.title}>
          {load.stage === 'ready' ? load.list.name : 'Liste'}
        </Text>
        {/* « À faire » is fixed (#457): never renamed nor deleted, so it has no menu. */}
        {ready && !load.list.fixed && (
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
        )}
      </View>

      {!ready && band !== false && <View style={styles.bandPlace}>{band}</View>}
      {load.stage === 'loading' && <Text style={styles.hint}>Chargement…</Text>}
      {load.stage === 'failed' && (
        <>
          <Text testID="list-failed" accessibilityLiveRegion="polite" style={styles.errorText}>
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
      {ready && (
        <ScrollView
          testID="list-content"
          style={styles.body}
          contentContainerStyle={[styles.content, { paddingBottom: insets.bottom }]}
          keyboardShouldPersistTaps="handled"
        >
          {band}
          <View testID="list-add" style={styles.addField}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Ajouter"
              style={styles.addButton}
              onPress={add}
            >
              <Icon
                icon={Plus}
                size={iconSize.medium}
                color={colors.accent}
                testID="list-add-icon"
              />
            </Pressable>
            <TextInput
              testID="list-add-field"
              accessibilityLabel="Ajouter un élément"
              style={styles.addFieldInput}
              value={text}
              onChangeText={editField}
              onSubmitEditing={add}
              // Le clavier reste ouvert pour enchaîner « lait », « pain », « œufs » (#518).
              submitBehavior="submit"
              returnKeyType="done"
              maxLength={MAX_LIST_ITEM_LENGTH}
              placeholder="Ajouter un élément"
              placeholderTextColor={colors.textSecondary}
            />
          </View>
          {error !== null && (
            <Text testID="list-error" accessibilityLiveRegion="polite" style={styles.errorText}>
              {error}
            </Text>
          )}
          <View>
            {groups === null
              ? toDo.map((item) => (
                  <ItemRow
                    key={item.id}
                    item={item}
                    onToggle={(target) => {
                      void toggle(target);
                    }}
                    onOpen={setItemRequest}
                  />
                ))
              : groups.map((group) => (
                  <View key={group.aisle ?? 'none'} testID="list-aisle">
                    <AisleTitle label={group.label} />
                    {group.items.map((item) => (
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
                ))}
            {pending.map((entry) => (
              <PendingRow key={entry.key} entry={entry} onResend={resend} onDrop={dropRefused} />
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
          withAisles={shopping}
          save={(value, aisle) => saveItem(itemRequest.item, value, aisle)}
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
      <View testID={`list-box-${item.id}`} style={[styles.box, item.checked && styles.boxOn]}>
        {item.checked && (
          <Icon
            icon={Check}
            size={iconSize.small}
            color={colors.onPrimaryButton}
            testID={`list-box-check-${item.id}`}
          />
        )}
      </View>
      <Text numberOfLines={2} style={[styles.itemText, item.checked && styles.itemTextChecked]}>
        {item.text}
      </Text>
    </Pressable>
  );
}

/**
 * An added item not yet on the server (#538): its text dimmed, an empty box, and « Envoi… » under
 * it while on its way. Refused, it says so: a press sends it again, « Retirer » drops it.
 */
function PendingRow({
  entry,
  onResend,
  onDrop,
}: {
  entry: PendingItem;
  onResend: (entry: PendingItem) => void;
  onDrop: (entry: PendingItem) => void;
}) {
  const body = (
    <>
      <View style={[styles.box, styles.boxPending]} />
      <View style={styles.pendingBody}>
        <Text numberOfLines={2} style={[styles.itemText, styles.itemTextPending]}>
          {entry.text}
        </Text>
        <Text style={[styles.pendingNote, entry.failed && styles.pendingNoteFailed]}>
          {entry.failed ? 'Pas ajouté · toucher pour réessayer' : 'Envoi…'}
        </Text>
      </View>
    </>
  );
  if (!entry.failed) {
    return (
      <View
        testID={`list-${entry.key}`}
        accessible
        accessibilityLabel={`${entry.text}, en cours d’envoi`}
        style={styles.item}
      >
        {body}
      </View>
    );
  }
  return (
    <View testID={`list-${entry.key}`} style={styles.item}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${entry.text}, pas ajouté`}
        accessibilityHint="Touche pour réessayer"
        style={styles.pendingPress}
        onPress={() => {
          onResend(entry);
        }}
      >
        {body}
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Retirer ${entry.text}`}
        style={styles.pendingDrop}
        onPress={() => {
          onDrop(entry);
        }}
      >
        <Icon icon={X} size={iconSize.medium} color={colors.textSecondary} />
      </Pressable>
    </View>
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
    // La barre du haut des maquettes : 20 px, gras.
    fontFamily: fontFamily.bold,
    fontSize: fontSize.heading,
  },
  menuButton: {
    minWidth: MIN_TOUCH,
    minHeight: MIN_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
  },
  body: { flex: 1 },
  content: { padding: spacing[4], gap: spacing[3] },
  bandPlace: { paddingHorizontal: spacing[4], paddingTop: spacing[4] },
  hint: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
    padding: spacing[4],
  },
  errorText: { color: colors.danger, fontFamily: fontFamily.medium, fontSize: fontSize.caption },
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
  // Un seul cadre autour du « + » et du champ, comme dans la maquette.
  addField: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[2],
    paddingLeft: spacing[2],
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.control,
  },
  addFieldInput: {
    flex: 1,
    minHeight: MIN_TOUCH,
    paddingRight: spacing[3],
    color: colors.text,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.body,
  },
  addButton: {
    minWidth: MIN_TOUCH,
    minHeight: MIN_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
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
  // Case cochée de la maquette : fond accent, et la coche en foncé dessus.
  boxOn: { backgroundColor: colors.accent, borderColor: colors.accent },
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
  // Un élément pas encore enregistré : case et texte éteints, une ligne d'état dessous.
  boxPending: { borderColor: colors.borderStrong },
  pendingBody: { flexShrink: 1 },
  itemTextPending: { color: colors.textSecondary },
  pendingNote: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
  pendingNoteFailed: { color: colors.danger },
  pendingPress: {
    flex: 1,
    minHeight: MIN_TOUCH,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[3],
  },
  pendingDrop: {
    minWidth: MIN_TOUCH,
    minHeight: MIN_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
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
