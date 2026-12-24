import { Pressable, StyleSheet, Text } from 'react-native';

import { colors, fontFamily, fontSize, MIN_TOUCH, radii, spacing } from '../theme';

/**
 * The band of a page whose new read failed while it shows the previous one (#520): what is
 * shown stays, the band says it is not up to date, and a touch reads again.
 */
export function RefreshFailed({ onRetry }: { onRetry: () => void }) {
  return (
    <Pressable
      testID="refresh-failed"
      accessibilityRole="button"
      accessibilityLabel="Pas pu actualiser. Réessayer"
      accessibilityLiveRegion="polite"
      style={styles.band}
      onPress={onRetry}
    >
      <Text style={styles.text}>Pas pu actualiser · Réessayer</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  band: {
    minHeight: MIN_TOUCH,
    justifyContent: 'center',
    paddingHorizontal: spacing[3],
    borderRadius: radii.control,
    backgroundColor: colors.warningBackground,
  },
  text: { color: colors.warning, fontFamily: fontFamily.medium, fontSize: fontSize.body },
});
