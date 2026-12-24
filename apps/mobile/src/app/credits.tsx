import { Linking, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { colors, fontFamily, fontSize, MIN_TOUCH, spacing } from '../theme';

/** The links of the credits: fixed addresses, written here, never read from elsewhere. */
const EVERKINETIC_URL = 'https://github.com/everkinetic/data';
const CC_BY_SA_URL = 'https://creativecommons.org/licenses/by-sa/4.0/deed.fr';
const FREE_EXERCISE_DB_URL = 'https://github.com/yuhonas/free-exercise-db';

function open(url: string): void {
  // Nothing to report if no app opens it: the link simply does nothing.
  Linking.openURL(url).catch(() => undefined);
}

function Link({ label, url }: { label: string; url: string }) {
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={label}
      style={styles.link}
      onPress={() => {
        open(url);
      }}
    >
      <Text style={styles.linkText}>{label}</Text>
    </Pressable>
  );
}

/**
 * The Crédits screen of Réglages (issue #329): what the app shows that others made, with its
 * license — the exercises of Everkinetic (CC BY-SA 4.0, with the changes made to them), the
 * stretches of free-exercise-db (public domain, #395), the font and the icons.
 */
export default function CreditsScreen() {
  const insets = useSafeAreaInsets();
  return (
    <ScrollView
      testID="credits-screen"
      style={styles.screen}
      contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + spacing[4] }]}
    >
      <View style={styles.section}>
        <Text accessibilityRole="header" style={styles.title}>
          Exercices
        </Text>
        <Text style={styles.text}>
          Les dessins des exercices, leurs étapes et leurs muscles viennent d’Everkinetic, une base
          libre publiée sous licence Creative Commons Attribution – Partage dans les mêmes
          conditions 4.0 International (CC BY-SA 4.0).
        </Text>
        <Text style={styles.text}>
          Modifications : les noms, les étapes et les erreurs à éviter sont traduits et adaptés en
          français pour Murphy, et cette adaptation est publiée sous la même licence. Les dessins
          sont repeints en clair pour le thème sombre et recadrés sur le personnage.
        </Text>
        <Link label="Everkinetic sur GitHub" url={EVERKINETIC_URL} />
        <Link label="La licence CC BY-SA 4.0" url={CC_BY_SA_URL} />
        <Text style={styles.text}>
          Les photos des étirements et leurs étapes viennent de free-exercise-db, une base placée
          dans le domaine public (licence Unlicense). Leurs noms et leurs étapes sont traduits et
          adaptés en français pour Murphy.
        </Text>
        <Link label="free-exercise-db sur GitHub" url={FREE_EXERCISE_DB_URL} />
      </View>
      <View style={styles.section}>
        <Text accessibilityRole="header" style={styles.title}>
          Police
        </Text>
        <Text style={styles.text}>Plus Jakarta Sans, sous licence SIL Open Font License 1.1.</Text>
      </View>
      <View style={styles.section}>
        <Text accessibilityRole="header" style={styles.title}>
          Icônes
        </Text>
        <Text style={styles.text}>Lucide, sous licence ISC.</Text>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing[4], gap: spacing[6] },
  section: { gap: spacing[2] },
  title: {
    color: colors.textStrong,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.body,
  },
  text: { color: colors.text, fontFamily: fontFamily.regular, fontSize: fontSize.body },
  link: { minHeight: MIN_TOUCH, justifyContent: 'center', alignSelf: 'flex-start' },
  linkText: { color: colors.accent, fontFamily: fontFamily.semiBold, fontSize: fontSize.body },
});
