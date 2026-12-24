import { router } from 'expo-router';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { trainingApi } from '../api';
import { NO_PROGRESS, progressLines, type ProgressLine } from '../format/trainingProgress';
import { colors, fontFamily, fontSize, spacing } from '../theme';
import { BackButton } from './BackButton';
import { RefreshFailed } from './RefreshFailed';
import { RetryButton, trainingStyles } from './TrainingParts';
import { ProgressRow } from './TrainingProgressRows';
import { useFocusLoad } from './useFocusLoad';

/** The read failed with nothing shown yet (mockup, part 5). */
const PROGRESS_FAILED = 'Impossible de lire tes progrès pour l’instant.';

async function readLines(): Promise<ProgressLine[]> {
  return progressLines(await trainingApi.getProgress());
}

/**
 * The Progrès screen (mockup, part 2): every exercise done and the runs, the most recent first,
 * each with its mini-curve, its last value and its trend. Read again each time it comes on focus;
 * a failed read says so with « Réessayer », or keeps the lines shown with « Pas pu actualiser »
 * (#520).
 */
export function TrainingProgress() {
  const insets = useSafeAreaInsets();
  const { load, retry } = useFocusLoad(readLines);
  return (
    <View testID="progress-screen" style={styles.screen}>
      <View style={[styles.header, { paddingTop: insets.top + spacing[2] }]}>
        <BackButton
          label="Retour"
          onPress={() => {
            if (router.canGoBack()) router.back();
            else router.replace('/');
          }}
        />
        <Text accessibilityRole="header" style={styles.title}>
          Progrès
        </Text>
      </View>
      <ScrollView
        contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + spacing[4] }]}
      >
        {load.stage === 'loading' && <Text style={trainingStyles.hint}>Chargement…</Text>}
        {load.stage === 'failed' && (
          <View style={trainingStyles.card}>
            <Text accessibilityLiveRegion="polite" style={styles.empty}>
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
            <View style={trainingStyles.card}>
              {load.value.length === 0 ? (
                <Text style={styles.empty}>{NO_PROGRESS}</Text>
              ) : (
                load.value.map((line) => <ProgressRow key={line.key} line={line} withCount />)
              )}
            </View>
          </>
        )}
      </ScrollView>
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
  empty: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
    padding: spacing[4],
  },
  retry: { paddingHorizontal: spacing[4], paddingBottom: spacing[4] },
});
