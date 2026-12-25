import type { TrainingActiveProgramResponse, TrainingProfile as Profile } from '@murphy/shared';
import { useRef, useState } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type ScrollViewInstance,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { trainingApi } from '../../api';
import { keptWeekLabel } from '../../format/training';
import { MenuButton } from '../../components/MenuButton';
import {
  OfflineBand,
  useOffline,
  useOwnOfflineBand,
  useRereadOnReconnect,
} from '../../components/OfflineBand';
import { TrainingHistory } from '../../components/TrainingHistory';
import { StartDiscussionButton } from '../../components/StartDiscussionButton';
import { RetryButton, trainingStyles } from '../../components/TrainingParts';
import { TrainingProfile, type ProfileRead } from '../../components/TrainingProfile';
import { TrainingWeek } from '../../components/TrainingWeek';
import { useFocusLoad } from '../../components/useFocusLoad';
import { RefreshFailed } from '../../components/RefreshFailed';
import { useConversationStore } from '../../state/conversations';
import { isOffline, keptWeek, readTraining } from '../../training/offline';
import { exerciseCopy, exerciseIdsOf } from '../../training/exerciseCopy';
import { weekCopy } from '../../training/weekCopy';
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

/**
 * What the page reads as it comes on focus: the active program and its week, and the profile. A
 * profile that cannot be read is said in the tab « Profil » only: the week and the history do
 * without it.
 */
interface PageData {
  active: TrainingActiveProgramResponse;
  profile: ProfileRead;
  /** When the copy shown was kept (#463); `null` for what the server just gave. */
  keptAt: string | null;
}

/** The page as the copy of the week kept on the phone gives it (#463); `null` without one. */
async function pageFromCopy(): Promise<PageData | null> {
  const kept = await keptWeek();
  if (kept === null) return null;
  return {
    active: kept.active,
    profile: { ok: true, profile: kept.profile },
    keptAt: kept.savedAt,
  };
}

/**
 * Reads the page from the server, and keeps it on the phone with the pains followed (#463); out
 * of reach, the page is
 * read from that copy, and without one the failure stays.
 */
async function readPage(): Promise<PageData> {
  const started = weekCopy.startRead();
  try {
    const [active, profile, pains] = await Promise.all([
      readTraining((api) => api.getProgram()),
      trainingApi.getProfile().then(
        (value): ProfileRead => ({ ok: true, profile: value }),
        (): ProfileRead => ({ ok: false }),
      ),
      // Kept for the feeling and the tab Profil without the network (#463); not shown from here.
      trainingApi.getPains().catch(() => undefined),
    ]);
    void weekCopy.keepWeek(started, active, profile.ok ? profile.profile : undefined, pains);
    // The sheets and the drawings of its exercises too (#463 B).
    void exerciseCopy.keepWeek(exerciseIdsOf(active));
    return { active, profile, keptAt: null };
  } catch (error) {
    const kept = isOffline(error) ? await pageFromCopy() : null;
    if (kept === null) throw error;
    return kept;
  }
}

/**
 * Already out of reach as the page comes on focus: the copy is shown at once, while the server is
 * tried (a Wi-Fi without Internet may take its 15 s to fail).
 */
async function previewPage(): Promise<PageData | null> {
  return useConversationStore.getState().connectivity === 'offline' ? pageFromCopy() : null;
}

/** The profile, when it could be read and there is one. */
function profileOf(read: ProfileRead): Profile | null {
  return read.ok ? read.profile : null;
}

/**
 * The Entraînement screen (#328, mockup of the training, sections 1 and 6), opened from the tools
 * menu: three tabs, « Semaine », « Historique » and « Profil ». Without a program, it proposes
 * « Construire mon programme avec Murphy » instead. Read again each time it comes on focus, as
 * the Lists screen is, so that what Murphy changed in the meantime shows. Today is the server's.
 * Without the network (#463), the week is read from the copy kept on the phone, today being the
 * phone's, under the band « Hors connexion · semaine gardée… », and read again once the server
 * answers.
 */
export default function TrainingScreen() {
  const insets = useSafeAreaInsets();
  const { load, retry, reread } = useFocusLoad(readPage, previewPage);
  const [tab, setTab] = useState<Tab>('week');
  const offline = useOffline();
  useOwnOfflineBand();
  useRereadOnReconnect(reread);
  const contentShown =
    load.stage === 'ready' &&
    load.value.active.program !== null &&
    load.value.active.currentWeek !== null;
  // The week the history opens on, from the sheet of a week done (#472); the scroll brings it in
  // view once laid out, from where the content stands in the scroll.
  const [historyWeek, setHistoryWeek] = useState<number | null>(null);
  const scroll = useRef<ScrollViewInstance>(null);
  const contentY = useRef(0);

  function changeTab(next: Tab): void {
    setHistoryWeek(null);
    setTab(next);
  }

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
        ref={scroll}
        style={styles.body}
        contentContainerStyle={[
          styles.scrollContent,
          { paddingBottom: insets.bottom + spacing[4] },
        ]}
        keyboardShouldPersistTaps="handled"
      >
        {offline && !contentShown && <OfflineBand />}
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
        {/* Offline, the band says it already (#463). */}
        {load.stage === 'ready' && load.refreshFailed === true && !offline && (
          <RefreshFailed onRetry={retry} />
        )}
        {load.stage === 'ready' &&
          (load.value.active.program === null || load.value.active.currentWeek === null ? (
            <EmptyState />
          ) : (
            <View
              testID="training-content"
              style={styles.content}
              onLayout={(event) => {
                contentY.current = event.nativeEvent.layout.y;
              }}
            >
              <Tabs tab={tab} onChange={changeTab} />
              {offline && (
                <OfflineBand
                  detail={
                    tab === 'week' && load.value.keptAt !== null
                      ? keptWeekLabel(load.value.keptAt)
                      : null
                  }
                />
              )}
              {tab === 'week' && (
                <TrainingWeek
                  program={load.value.active.program}
                  weekNumber={load.value.active.currentWeek}
                  sessions={load.value.active.sessions}
                  profile={profileOf(load.value.profile)}
                  today={load.value.active.today}
                  time={load.value.active.time}
                  onShowHistory={(week) => {
                    setHistoryWeek(week);
                    setTab('history');
                  }}
                />
              )}
              {tab === 'history' && (
                <TrainingHistory
                  currentWeek={load.value.active.currentWeek}
                  shownWeek={historyWeek}
                  pageRefreshFailed={load.refreshFailed === true || offline}
                  onShowWeek={(y) => {
                    scroll.current?.scrollTo({ y: contentY.current + y, animated: true });
                  }}
                />
              )}
              {tab === 'profile' && (
                <TrainingProfile
                  profile={load.value.profile}
                  today={load.value.active.today}
                  onRetryProfile={reread}
                  pageRefreshFailed={load.refreshFailed === true || offline}
                />
              )}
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
 * The page without a program (mockup section 8): « Construire mon programme avec Murphy » opens a
 * discussion with a first message, ready made; Murphy asks its questions from there.
 */
function EmptyState() {
  return (
    <View testID="training-empty" style={styles.empty}>
      <Text style={styles.emptyTitle}>Pas encore de programme</Text>
      <Text style={styles.emptyText}>
        Murphy te pose ses questions une à une (objectif, niveau, matériel, disponibilités,
        douleurs), se renseigne et cite ses sources, puis te propose un programme.
      </Text>
      <StartDiscussionButton
        label="Construire mon programme avec Murphy"
        message={BUILD_PROGRAM_MESSAGE}
      />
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
});
