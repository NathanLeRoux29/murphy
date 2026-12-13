import type { TrainingActiveProgramResponse, TrainingProfile as Profile } from '@murphy/shared';
import { router } from 'expo-router';
import { useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { trainingApi } from '../../api';
import { MenuButton } from '../../components/MenuButton';
import { TrainingHistory } from '../../components/TrainingHistory';
import { RetryButton, trainingStyles } from '../../components/TrainingParts';
import { TrainingProfile } from '../../components/TrainingProfile';
import { TrainingWeek } from '../../components/TrainingWeek';
import { useFocusLoad } from '../../components/useFocusLoad';
import { localDateOf } from '../../format/greetings';
import { useConversationStore } from '../../state/conversations';
import { useMessageStore } from '../../state/messages';
import { colors, fontFamily, fontSize, MIN_TOUCH, radii, spacing } from '../../theme';

/** The first message of the discussion that builds the program (mockup section 8). */
const BUILD_PROGRAM_MESSAGE = 'Aide-moi à construire mon programme d’entraînement.';

/** The tabs of the page, in their order. */
const TABS = [
  { key: 'week', label: 'Semaine' },
  { key: 'history', label: 'Historique' },
  { key: 'profile', label: 'Profil' },
] as const;

type Tab = (typeof TABS)[number]['key'];

/** What the page reads as it comes on focus: the active program and its week, and the profile. */
interface PageData {
  active: TrainingActiveProgramResponse;
  profile: Profile | null;
}

async function readPage(): Promise<PageData> {
  const [active, profile] = await Promise.all([trainingApi.getProgram(), trainingApi.getProfile()]);
  return { active, profile };
}

/**
 * The Entraînement screen (#328, mockup of the training, sections 1 and 6), opened from the tools
 * menu: three tabs, « Semaine », « Historique » and « Profil ». Without a program, it proposes
 * « Construire mon programme avec Murphy » instead. Read again each time it comes on focus, as
 * the Lists screen is, so that what Murphy changed in the meantime shows.
 */
export default function TrainingScreen() {
  const insets = useSafeAreaInsets();
  const { load, retry } = useFocusLoad(readPage);
  const [tab, setTab] = useState<Tab>('week');

  return (
    <View testID="training-screen" style={styles.screen}>
      <View
        testID="training-header"
        style={[styles.header, { paddingTop: insets.top + spacing[2] }]}
      >
        <MenuButton />
        <Text
          testID="training-title"
          accessibilityRole="header"
          style={styles.title}
          numberOfLines={1}
        >
          Entraînement
        </Text>
      </View>
      <ScrollView
        style={styles.body}
        contentContainerStyle={[
          styles.scrollContent,
          { paddingBottom: insets.bottom + spacing[4] },
        ]}
        keyboardShouldPersistTaps="handled"
      >
        {load.stage === 'loading' && <Text style={trainingStyles.hint}>Chargement…</Text>}
        {load.stage === 'failed' && (
          <>
            <Text
              testID="training-failed"
              accessibilityLiveRegion="polite"
              style={styles.errorText}
            >
              {load.message}
            </Text>
            <RetryButton onPress={retry} />
          </>
        )}
        {load.stage === 'ready' &&
          (load.value.active.program === null || load.value.active.currentWeek === null ? (
            <EmptyState />
          ) : (
            <View testID="training-content" style={styles.content}>
              <Tabs tab={tab} onChange={setTab} />
              {tab === 'week' && (
                <TrainingWeek
                  program={load.value.active.program}
                  weekNumber={load.value.active.currentWeek}
                  sessions={load.value.active.sessions}
                  profile={load.value.profile}
                  today={localDateOf(new Date())}
                />
              )}
              {tab === 'history' && <TrainingHistory currentWeek={load.value.active.currentWeek} />}
              {tab === 'profile' && <TrainingProfile profile={load.value.profile} />}
            </View>
          ))}
      </ScrollView>
    </View>
  );
}

/** The three tabs, as one control: the one chosen is lit. */
function Tabs({ tab, onChange }: { tab: Tab; onChange: (tab: Tab) => void }) {
  return (
    <View testID="training-tabs" accessibilityRole="tablist" style={styles.tabs}>
      {TABS.map(({ key, label }) => (
        <Pressable
          key={key}
          accessibilityRole="tab"
          accessibilityLabel={label}
          accessibilityState={{ selected: tab === key }}
          style={[styles.tab, tab === key && styles.tabOn]}
          onPress={() => {
            onChange(key);
          }}
        >
          <Text style={[styles.tabText, tab === key && styles.tabTextOn]}>{label}</Text>
        </Pressable>
      ))}
    </View>
  );
}

/**
 * The page without a program (mockup section 8): « Construire mon programme avec Murphy » creates
 * a discussion and sends it a first message, ready made, then opens it; Murphy asks its questions
 * from there. A failed creation is said here, and the page stays.
 */
function EmptyState() {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Set at once: a second press in the same frame, before the button shows it is busy, does
  // nothing.
  const starting = useRef(false);

  async function start(): Promise<void> {
    if (starting.current) return;
    starting.current = true;
    setBusy(true);
    setError(null);
    const created = await useConversationStore.getState().create();
    starting.current = false;
    setBusy(false);
    if (!created.ok) {
      setError(created.message);
      return;
    }
    useMessageStore.getState().sendFirst(created.value.id, BUILD_PROGRAM_MESSAGE);
    router.navigate({ pathname: '/c/[id]', params: { id: created.value.id } });
  }

  return (
    <View testID="training-empty" style={styles.empty}>
      <Text style={styles.emptyTitle}>Pas encore de programme</Text>
      <Text style={styles.emptyText}>
        Murphy te pose ses questions une à une (objectif, niveau, matériel, disponibilités,
        douleurs), se renseigne et cite ses sources, puis te propose un programme.
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Construire mon programme avec Murphy"
        accessibilityState={{ busy }}
        disabled={busy}
        style={styles.startButton}
        onPress={() => {
          void start();
        }}
      >
        <Text style={styles.startText}>Construire mon programme avec Murphy</Text>
      </Pressable>
      {error !== null && (
        <Text
          testID="training-start-failed"
          accessibilityLiveRegion="polite"
          style={styles.errorText}
        >
          {error}
        </Text>
      )}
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
    fontFamily: fontFamily.bold,
    fontSize: fontSize.heading,
  },
  body: { flex: 1 },
  scrollContent: { padding: spacing[4], gap: spacing[3] },
  content: { gap: spacing[3] },
  errorText: { color: colors.danger, fontFamily: fontFamily.medium, fontSize: fontSize.body },
  tabs: {
    flexDirection: 'row',
    gap: spacing[1],
    padding: spacing[1],
    borderRadius: radii.card,
    backgroundColor: colors.surface,
  },
  tab: {
    flex: 1,
    minHeight: MIN_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 9,
  },
  tabOn: { backgroundColor: colors.userBubble },
  tabText: {
    color: colors.textSecondary,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.caption,
  },
  tabTextOn: { color: colors.textStrong },
  empty: { gap: spacing[3], paddingTop: spacing[8] },
  emptyTitle: {
    color: colors.textStrong,
    fontFamily: fontFamily.bold,
    fontSize: fontSize.heading,
    textAlign: 'center',
  },
  emptyText: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.body,
    textAlign: 'center',
  },
  startButton: {
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing[4],
    borderRadius: radii.card,
    backgroundColor: colors.accent,
  },
  startText: {
    color: colors.onPrimaryButton,
    fontFamily: fontFamily.bold,
    fontSize: fontSize.body,
    textAlign: 'center',
  },
});
