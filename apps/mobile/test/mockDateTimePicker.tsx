import { Pressable, View } from 'react-native';

/**
 * A stand-in for the phone's date and time pickers (`@react-native-community/datetimepicker`, a
 * native module): it answers what the phone would give — the day `mockGivenDate` holds for a
 * date, the hour `mockGivenTime` holds for a time — through the two buttons a test presses. The
 * names begin with « mock » : babel-jest only lets such variables through a `jest.mock` factory.
 */
export const mockGivenTime = { current: new Date(2026, 11, 8, 16, 30, 0, 0) };
export const mockGivenDate = { current: new Date(2026, 11, 9, 12, 0, 0, 0) };

export function MockDateTimePicker({
  testID,
  mode,
  onValueChange,
  onDismiss,
}: {
  testID: string;
  mode: 'date' | 'time';
  onValueChange: (event: unknown, date: Date) => void;
  onDismiss: () => void;
}) {
  const given = mode === 'date' ? mockGivenDate.current : mockGivenTime.current;
  return (
    <View testID={testID} accessibilityLabel={`picker ${mode}`}>
      <Pressable
        testID={`${testID}-set`}
        onPress={() => {
          onValueChange({ nativeEvent: { timestamp: 0, utcOffset: 0 } }, given);
        }}
      />
      <Pressable
        testID={`${testID}-dismiss`}
        onPress={() => {
          onDismiss();
        }}
      />
    </View>
  );
}
