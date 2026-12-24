import { Pressable, StyleSheet, Text } from 'react-native';

import { colors, fontFamily, fontSize, MIN_TOUCH, radii, spacing } from '../theme';
import { answerUpdateExplanation, useAppUpdateStore } from '../updates/app';
import { BottomSheet } from './BottomSheet';

/**
 * The explanation before Android's setting « Installer des applis inconnues » (#509, mockup part
 * 2): over any screen, at the first « Installer » while the permission is missing. Closing it
 * answers « Pas maintenant ».
 */
export function AppUpdateSheet() {
  const explaining = useAppUpdateStore((state) => state.explaining);
  if (!explaining) return null;
  const notNow = () => {
    answerUpdateExplanation(false);
  };
  return (
    <BottomSheet testID="update-permission" title="Autoriser les mises à jour" onClose={notNow}>
      <Text style={styles.text}>
        Pour installer ses nouvelles versions, Murphy a besoin d’une autorisation d’Android, à
        donner une seule fois : « Autoriser depuis cette source ».
      </Text>
      <Text style={styles.note}>
        Les versions viennent uniquement de ton serveur, et Android vérifie qu’elles sont signées
        comme celle-ci.
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Ouvrir le réglage"
        style={[styles.button, styles.primaryButton]}
        onPress={() => {
          answerUpdateExplanation(true);
        }}
      >
        <Text style={styles.primaryButtonText}>Ouvrir le réglage</Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Pas maintenant"
        style={[styles.button, styles.secondaryButton]}
        onPress={notNow}
      >
        <Text style={styles.secondaryButtonText}>Pas maintenant</Text>
      </Pressable>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  text: { color: colors.text, fontFamily: fontFamily.regular, fontSize: fontSize.body },
  note: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.body,
    marginTop: spacing[2],
  },
  button: {
    minHeight: MIN_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing[4],
    borderRadius: radii.control,
    marginTop: spacing[3],
  },
  primaryButton: { backgroundColor: colors.primaryButton },
  primaryButtonText: {
    color: colors.onPrimaryButton,
    fontFamily: fontFamily.bold,
    fontSize: fontSize.body,
  },
  secondaryButton: { borderWidth: 1, borderColor: colors.borderStrong },
  secondaryButtonText: {
    color: colors.textStrong,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.body,
  },
});
