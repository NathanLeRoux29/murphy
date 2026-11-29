import { Redirect } from 'expo-router';
import { StyleSheet, Text, View } from 'react-native';

import { useSettingsStore } from '../settings/store';
import { colors, fontFamily, fontSize } from '../theme';

export default function HomeScreen() {
  const hasSettings = useSettingsStore((state) => state.settings != null);
  // Premier lancement, ou réglages incomplets : l'appli ouvre les Réglages.
  if (!hasSettings) return <Redirect href="/settings" />;

  return (
    <View testID="home-screen" style={styles.screen}>
      <Text style={styles.title}>Murphy</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.background,
  },
  title: {
    color: colors.textStrong,
    fontFamily: fontFamily.extraBold,
    fontSize: fontSize.title,
  },
});
