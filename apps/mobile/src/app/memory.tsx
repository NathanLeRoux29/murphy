import { MAX_MEMORY_FACTS, type MemoryFact } from '@murphy/shared';
import { router } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { memoryApi } from '../api';
import { failureMessage, failureOf } from '../api/errors';
import { attemptMemoryChange, type MemoryOutcome } from '../api/memory';
import { ChevronRight, Plus, Sparkle } from '../components/icons';
import { MemoryPanel, type FactStep, type MemoryPanelRequest } from '../components/MemoryPanel';
import { Icon } from '../components/Icon';
import { Murphy } from '../components/Murphy';
import {
  factAccessibilityLabel,
  factDate,
  factsOutOf,
  fillRatio,
  memoryFill,
  NEVER_NOTED,
  originLabel,
  type MemoryFill,
} from '../format/memory';
import { colors, fontFamily, fontSize, iconSize, MIN_TOUCH, radii, spacing } from '../theme';

type Load =
  | { stage: 'loading' }
  | { stage: 'failed'; message: string }
  | { stage: 'ready'; facts: MemoryFact[] };

const FULL_HINT = "Pour ajouter un fait à la main, supprime d'abord un fait.";

/** The color of the gauge: purple, then yellow from 90 facts on, red at 100. */
const GAUGE_COLORS: Readonly<Record<MemoryFill, string>> = Object.freeze({
  normal: colors.accent,
  almostFull: colors.warning,
  full: colors.danger,
});

/** The actions screen readers offer on a fact, besides opening its panel. */
const FACT_ACTIONS: { name: Exclude<FactStep, 'actions'>; label: string }[] = [
  { name: 'correct', label: 'Corriger' },
  { name: 'delete', label: 'Supprimer' },
];

function isFactAction(name: string): name is Exclude<FactStep, 'actions'> {
  return FACT_ACTIONS.some((action) => action.name === name);
}

/**
 * A change sent to the server: its failure becomes the panel's message. A 404 (« Fait
 * introuvable. ») means the fact is gone from the card: `onNotFound` is called too.
 */
function attempt(change: () => Promise<void>, onNotFound?: () => void): Promise<MemoryOutcome> {
  return attemptMemoryChange(change, onNotFound === undefined ? {} : { onNotFound });
}

/**
 * The memory card, opened from Réglages (« Mémoire  N / 100 »), and from the panel of the line
 * « Murphy a retenu » under a reply (through `openMemory`): how full it is, the facts from the most recently learned on, and what
 * the owner can do with them (correct, delete, add by hand, erase everything). Read once when the
 * screen opens, and again with « Réessayer » after a failure; each change waits for the server.
 */
export default function MemoryScreen() {
  const insets = useSafeAreaInsets();
  const [load, setLoad] = useState<Load>({ stage: 'loading' });
  const [request, setRequest] = useState<MemoryPanelRequest | null>(null);
  // Counted once per render: the dates of the facts are read against it.
  const now = new Date();

  const cancelRead = useRef<(() => void) | null>(null);

  /** Reads the card; a new read, or the screen closing, drops the one still on its way. */
  const read = useCallback(() => {
    cancelRead.current?.();
    let current = true;
    memoryApi.listFacts().then(
      (facts) => {
        if (current) setLoad({ stage: 'ready', facts });
      },
      (error: unknown) => {
        if (current) setLoad({ stage: 'failed', message: failureMessage(failureOf(error)) });
      },
    );
    const cancel = () => {
      current = false;
    };
    cancelRead.current = cancel;
    return cancel;
  }, []);

  useEffect(() => read(), [read]);

  const facts = load.stage === 'ready' ? load.facts : [];

  /** Takes a fact the server no longer knows off the list; its panel stays, with the message. */
  function forget(id: string) {
    setLoad({ stage: 'ready', facts: facts.filter((f) => f.id !== id) });
  }

  /** Shows the card changed by the server, closes the panel, and says what changed. */
  function changed(next: MemoryFact[], announcement: string) {
    setLoad({ stage: 'ready', facts: next });
    setRequest(null);
    AccessibilityInfo.announceForAccessibility(announcement);
  }

  const panel = (
    <MemoryPanel
      request={request}
      now={now}
      correct={(id, text) =>
        attempt(
          async () => {
            const fact = await memoryApi.correctFact(id, text);
            changed(
              facts.map((f) => (f.id === id ? fact : f)),
              `Corrigé : ${fact.text}`,
            );
          },
          () => {
            forget(id);
          },
        )
      }
      remove={(id) =>
        attempt(
          async () => {
            await memoryApi.deleteFact(id);
            const gone = facts.find((f) => f.id === id);
            changed(
              facts.filter((f) => f.id !== id),
              `Supprimé : ${gone?.text ?? ''}`,
            );
          },
          () => {
            forget(id);
          },
        )
      }
      add={(text) =>
        attempt(async () => {
          const fact = await memoryApi.addFact(text);
          changed([fact, ...facts], `Ajouté : ${fact.text}`);
        })
      }
      clear={() =>
        attempt(async () => {
          await memoryApi.clearMemory();
          changed([], 'Mémoire effacée');
        })
      }
      onOpenConversation={(id) => {
        router.navigate({ pathname: '/c/[id]', params: { id } });
      }}
      onClose={() => {
        setRequest(null);
      }}
    />
  );

  return (
    // The panels are rendered inside the list: with the keyboard open, a touch on their buttons
    // must reach them, not only close the keyboard.
    <ScrollView
      testID="memory-screen"
      style={styles.screen}
      contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + spacing[4] }]}
      keyboardShouldPersistTaps="handled"
    >
      {load.stage === 'loading' && <Text style={styles.hint}>Chargement…</Text>}
      {load.stage === 'failed' && (
        <View style={styles.failed}>
          <Text accessibilityLiveRegion="polite" style={styles.errorText}>
            {load.message}
          </Text>
          {/* Lue une fois à l'ouverture : après une coupure, sans « Réessayer », il fallait
              quitter l'écran et y revenir (#520). */}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Réessayer"
            style={styles.retry}
            onPress={() => {
              setLoad({ stage: 'loading' });
              read();
            }}
          >
            <Text style={styles.retryText}>Réessayer</Text>
          </Pressable>
        </View>
      )}
      {load.stage === 'ready' && (
        <View testID="memory-content" style={styles.body}>
          {facts.length === 0 ? (
            <>
              <EmptyCard />
              <AddButton
                full={false}
                onPress={() => {
                  setRequest({ kind: 'add' });
                }}
              />
            </>
          ) : (
            <>
              <Gauge count={facts.length} />
              <Callout count={facts.length} />
              <Text style={styles.hint}>
                {`Murphy lit toute cette fiche à chaque message. Il n'y note jamais ${NEVER_NOTED}.`}
              </Text>
              <AddButton
                full={facts.length >= MAX_MEMORY_FACTS}
                onPress={() => {
                  setRequest({ kind: 'add' });
                }}
              />
              <View>
                {facts.map((fact) => (
                  <FactRow
                    key={fact.id}
                    fact={fact}
                    now={now}
                    onOpen={(step) => {
                      setRequest({ kind: 'fact', fact, step });
                    }}
                  />
                ))}
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Tout effacer"
                style={styles.wipe}
                onPress={() => {
                  setRequest({ kind: 'clear', count: facts.length });
                }}
              >
                <Text style={styles.wipeText}>Tout effacer</Text>
              </Pressable>
            </>
          )}
        </View>
      )}
      {panel}
    </ScrollView>
  );
}

/** How full the card is: « 23 / 100 » and a bar, read as a progress bar. */
function Gauge({ count }: { count: number }) {
  return (
    <View style={styles.gauge}>
      <View style={styles.gaugeLabels}>
        <Text style={styles.gaugeLabel}>Remplissage</Text>
        <Text style={styles.gaugeValue}>{fillRatio(count)}</Text>
      </View>
      <View
        accessible
        accessibilityRole="progressbar"
        accessibilityLabel="Remplissage de la mémoire"
        accessibilityValue={{ min: 0, max: MAX_MEMORY_FACTS, now: count, text: factsOutOf(count) }}
        style={styles.gaugeTrack}
      >
        <View
          testID="memory-gauge-fill"
          style={[
            styles.gaugeFill,
            {
              width: `${String(Math.min(100, (count / MAX_MEMORY_FACTS) * 100))}%`,
              backgroundColor: GAUGE_COLORS[memoryFill(count)],
            },
          ]}
        />
      </View>
    </View>
  );
}

/** From 90 facts on, how many places are left, in yellow; at 100, that the card is full, in red. */
function Callout({ count }: { count: number }) {
  const fill = memoryFill(count);
  if (fill === 'normal') return null;
  const left = MAX_MEMORY_FACTS - count;
  const text =
    fill === 'full'
      ? 'Ta fiche est pleine. Pour retenir quelque chose de nouveau, Murphy oubliera le fait le moins utile et te le signalera. Tu pourras toujours annuler.'
      : `Plus que ${String(left)} ${left === 1 ? 'place' : 'places'}. Ensuite, Murphy fera lui-même de la place en oubliant le fait le moins utile. Tu peux aussi faire le tri dès maintenant.`;
  return (
    <View
      testID="memory-callout"
      style={[styles.callout, fill === 'full' ? styles.calloutFull : styles.calloutWarning]}
    >
      <Text style={[styles.calloutText, fill === 'full' ? styles.danger : styles.warning]}>
        {text}
      </Text>
    </View>
  );
}

/** « Ajouter un fait », neutral; disabled when the card is full, with the reason under it. */
function AddButton({ full, onPress }: { full: boolean; onPress: () => void }) {
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Ajouter un fait"
        accessibilityHint={full ? FULL_HINT : undefined}
        accessibilityState={{ disabled: full }}
        disabled={full}
        style={[styles.addButton, full && styles.off]}
        onPress={onPress}
      >
        <View style={styles.buttonContent}>
          <Icon icon={Plus} size={iconSize.medium} color={colors.textStrong} />
          <Text style={styles.addButtonText}>Ajouter un fait</Text>
        </View>
      </Pressable>
      {full && <Text style={styles.hint}>{FULL_HINT}</Text>}
    </>
  );
}

interface FactRowProps {
  fact: MemoryFact;
  now: Date;
  /** Opens the fact's panel, on the step a screen reader asked for, if any. */
  onOpen: (step: FactStep) => void;
}

function FactRow({ fact, now, onOpen }: FactRowProps) {
  const inferred = fact.origin === 'inferred';
  return (
    <Pressable
      testID="memory-fact"
      accessibilityRole="button"
      accessibilityLabel={factAccessibilityLabel(fact, now)}
      accessibilityHint="Ouvre le panneau pour corriger ou supprimer"
      accessibilityActions={FACT_ACTIONS}
      onAccessibilityAction={({ nativeEvent: { actionName } }) => {
        if (isFactAction(actionName)) onOpen(actionName);
      }}
      style={styles.fact}
      onPress={() => {
        onOpen('actions');
      }}
    >
      <View style={styles.factTexts}>
        <Text style={styles.factText}>{fact.text}</Text>
        <View style={styles.factMetaRow}>
          {inferred && <Icon icon={Sparkle} size={iconSize.row} color={colors.accent} />}
          <Text style={[styles.factMeta, inferred && styles.accent]}>
            {`${originLabel(fact.origin)} · ${factDate(fact.updatedAt, 'short', now)}`}
          </Text>
        </View>
      </View>
      <Icon icon={ChevronRight} size={iconSize.small} color={colors.textSecondary} />
    </Pressable>
  );
}

/** Nothing on the card yet: what Murphy writes there, and what never. */
function EmptyCard() {
  return (
    <View style={styles.empty}>
      <Murphy mood="content" size={72} accessible={false} />
      <Text accessibilityRole="header" style={styles.emptyTitle}>
        Murphy ne sait encore rien de toi
      </Text>
      <Text style={styles.emptyText}>
        Quand tu lui dis quelque chose d&apos;utile à retenir, comme ta ville ou ton goût pour les
        réponses courtes, il le note ici et te le signale sous sa réponse.
      </Text>
      <Text style={styles.emptyText}>{`Il ne note jamais ${NEVER_NOTED}.`}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing[4], gap: spacing[3] },
  body: { gap: spacing[3] },
  hint: { color: colors.textSecondary, fontFamily: fontFamily.regular, fontSize: fontSize.caption },
  errorText: { color: colors.danger, fontFamily: fontFamily.medium, fontSize: fontSize.body },
  failed: { gap: spacing[2] },
  retry: {
    minHeight: MIN_TOUCH,
    alignSelf: 'flex-start',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.control,
    paddingHorizontal: spacing[4],
  },
  retryText: { color: colors.accent, fontFamily: fontFamily.semiBold, fontSize: fontSize.body },
  gauge: { gap: spacing[2] },
  gaugeLabels: { flexDirection: 'row', justifyContent: 'space-between' },
  gaugeLabel: {
    color: colors.textSecondary,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.caption,
  },
  gaugeValue: { color: colors.textStrong, fontFamily: fontFamily.bold, fontSize: fontSize.caption },
  gaugeTrack: {
    height: 6,
    borderRadius: 3,
    backgroundColor: colors.gaugeTrack,
    overflow: 'hidden',
  },
  gaugeFill: { height: '100%', borderRadius: 3 },
  callout: { padding: spacing[3], borderRadius: radii.control },
  calloutWarning: { backgroundColor: colors.warningBackground },
  calloutFull: { backgroundColor: colors.dangerBackground },
  calloutText: { fontFamily: fontFamily.medium, fontSize: fontSize.caption },
  warning: { color: colors.warning },
  danger: { color: colors.danger },
  accent: { color: colors.accent },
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
  off: { opacity: 0.4 },
  fact: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[3],
    paddingVertical: spacing[2],
    paddingHorizontal: spacing[1],
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  factTexts: { flex: 1, gap: 2 },
  factText: {
    flexShrink: 1,
    color: colors.text,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.body,
  },
  factMeta: {
    flexShrink: 1,
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
  /** The sparkle of an inferred fact, set before its meta line. */
  factMetaRow: { flexDirection: 'row', alignItems: 'center', gap: spacing[1] },
  wipe: {
    minHeight: MIN_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: spacing[2],
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.control,
  },
  wipeText: { color: colors.danger, fontFamily: fontFamily.semiBold, fontSize: fontSize.body },
  empty: {
    alignItems: 'center',
    gap: spacing[3],
    paddingTop: spacing[10],
    paddingBottom: spacing[4],
  },
  emptyTitle: {
    color: colors.textStrong,
    fontFamily: fontFamily.bold,
    fontSize: fontSize.body,
    textAlign: 'center',
  },
  emptyText: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
    textAlign: 'center',
  },
});
