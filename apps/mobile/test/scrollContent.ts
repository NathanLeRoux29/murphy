import { screen } from 'expo-router/testing-library';
import { StyleSheet, type StyleProp, type ViewStyle } from 'react-native';

/**
 * The bottom padding of the content of the ScrollView with this testID: with Android's navigation
 * buttons drawn edge to edge, it must make room for the bottom inset (#500).
 */
export function scrollBottomPadding(testID: string): ViewStyle['paddingBottom'] {
  const style = StyleSheet.flatten(
    screen.getByTestId(testID).props['contentContainerStyle'] as StyleProp<ViewStyle>,
  );
  return style?.paddingBottom;
}
