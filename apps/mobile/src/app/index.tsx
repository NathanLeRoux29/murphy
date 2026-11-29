import { StyleSheet, Text, View } from 'react-native';

import { colors, fontFamily, fontSize } from '../theme';

export default function HomeScreen() {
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
