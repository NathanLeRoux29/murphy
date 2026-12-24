import { router } from 'expo-router';
import type { ReactNode } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { trainingApi } from '../api';
import { NO_PROGRESS, progressLines, type ProgressLine } from '../format/trainingProgress';
import { colors, fontFamily, fontSize, spacing } from '../theme';
import { BackButton } from './BackButton';
import { RefreshFailed } from './RefreshFailed';
import { RetryButton, trainingStyles } from './TrainingParts';
import { openProgressLine, ProgressRow } from './TrainingProgressRows';
import { useFocusLoad, type FocusLoad } from './useFocusLoad';

/** The read failed with nothing shown yet (mockup, part 5). */
const PROGRESS_FAILED = 'Impossible de lire tes progrès pour l’instant.';

/**
 * A screen of the progress: its header (« Retour » and its title), then what was read — the
 * loading, the failure with « Réessayer », or `children` of the value, under « Pas pu actualiser »
 * when a new read failed (#520).
 */
export function ProgressFrame<T>({
  testID,
  title,
  load,
  retry,
  children,
}: {
  testID: string;
  title: string;
  load: FocusLoad<T>;
  retry: () => void;
  children: (value: T) => ReactNode;
}) {
  const insets = useSafeAreaInsets();
  return (
    <View testID={testID} style={styles.screen}>
      <View style={[styles.header, { paddingTop: insets.top + spacing[2] }]}>
        <BackButton
          label="Retour"
          onPress={() => {
            if (router.canGoBack()) router.back();
            else router.replace('/');
          }}
        />
        <Text accessibilityRole="header" numberOfLines={2} style={styles.title}>
          {title}
        </Text>
      </View>
      <ScrollView
        contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + spacing[4] }]}
      >
        {load.stage === 'loading' && <Text style={trainingStyles.hint}>Chargement…</Text>}
        {load.stage === 'failed' && (
          <View style={trainingStyles.card}>
            <Text accessibilityLiveRegion="polite" style={progressStyles.empty}>
              {PROGRESS_FAILED}
            </Text>
            <View style={styles.retry}>
              <RetryButton onPress={retry} />
            </View>
          </View>
        )}
        {load.stage === 'ready' && (
          <>
            {load.refreshFailed === true && <RefreshFailed onRetry={retry} />}
            {children(load.value)}
          </>
        )}
      </ScrollView>
    </View>
  );
}

async function readLines(): Promise<ProgressLine[]> {
  return progressLines(await trainingApi.getProgress());
}

/**
 * The Progrès screen (mockup, part 2): every exercise done and the runs, the most recent first,
 * each with its mini-curve, its last value and its trend; a touch opens its own screen. Read again
 * each time it comes on focus.
 */
export function TrainingProgress() {
  const { load, retry } = useFocusLoad(readLines);
  return (
    <ProgressFrame testID="progress-screen" title="Progrès" load={load} retry={retry}>
      {(lines) => (
        <View style={trainingStyles.card}>
          {lines.length === 0 ? (
            <Text style={progressStyles.empty}>{NO_PROGRESS}</Text>
          ) : (
            lines.map((line) => (
              <ProgressRow
                key={line.key}
                line={line}
                withCount
                onPress={() => {
                  openProgressLine(line);
                }}
              />
            ))
          )}
        </View>
      )}
    </ProgressFrame>
  );
}

/** The styles the screens of the progress share. */
export const progressStyles = StyleSheet.create({
  /** A sentence in a card: nothing yet, or a failure. */
  empty: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
    padding: spacing[4],
  },
});

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[1],
    paddingLeft: spacing[1],
    paddingRight: spacing[4],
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
  content: { padding: spacing[4], gap: spacing[2] },
  retry: { paddingHorizontal: spacing[4], paddingBottom: spacing[4] },
});
