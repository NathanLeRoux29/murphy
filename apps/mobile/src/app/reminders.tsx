import { askRemindersPermission } from '../reminders/app';
import { useRemindersPermission } from '../reminders/state';
import { exactAlarmAskButton, exactAlarmAskNote, exactAlarmRefusedNote } from '../reminders/texts';
import { colors, fontFamily, fontSize, MIN_TOUCH, radii, spacing } from '../theme';
import { Linking, Pressable, StyleSheet, Text, View } from 'react-native';

/**
 * The Rappels screen, minimal until #282 fills it: it shows when the notifications are blocked —
 * the state the synchronisation reads — and leads to the settings, as the mock-up asks. When the
 * system can still be asked, the button asks again; the refused exact alarms are said too.
 */
export default function RemindersScreen() {
  const permission = useRemindersPermission((store) => store.state);
  const canAskAgain = useRemindersPermission((store) => store.canAskAgain);
  const exactAlarm = useRemindersPermission((store) => store.exactAlarm);
  return (
    <View style={styles.container}>
      {permission === 'denied' ? (
        <View style={styles.blocked}>
          <Text style={styles.blockedTitle}>Les notifications sont bloquées</Text>
          <Text style={styles.blockedText}>
            Tes rappels sont enregistrés, mais le téléphone ne pourra pas sonner.
          </Text>
          {canAskAgain ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                void askRemindersPermission();
              }}
              style={styles.settingsButton}
            >
              <Text style={styles.settingsButtonText}>Redemander</Text>
            </Pressable>
          ) : (
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                void Linking.openSettings();
              }}
              style={styles.settingsButton}
            >
              <Text style={styles.settingsButtonText}>Ouvrir les paramètres</Text>
            </Pressable>
          )}
        </View>
      ) : (
        <Text style={styles.hint}>Les rappels s’afficheront ici.</Text>
      )}
      {permission === 'granted' && exactAlarm === 'askable' ? (
        <View>
          <Text style={styles.exactAlarmNote}>{exactAlarmAskNote}</Text>
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              void askRemindersPermission();
            }}
            style={styles.settingsButton}
          >
            <Text style={styles.settingsButtonText}>{exactAlarmAskButton}</Text>
          </Pressable>
        </View>
      ) : null}
      {exactAlarm === 'refused' ? (
        <Text style={styles.exactAlarmNote}>{exactAlarmRefusedNote}</Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  blocked: {
    borderColor: colors.dangerBorder,
    borderRadius: radii.card,
    borderWidth: 1,
    padding: spacing[4],
  },
  blockedText: {
    color: colors.text,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.body,
    marginTop: spacing[1],
  },
  blockedTitle: {
    color: colors.danger,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.body,
  },
  container: {
    flex: 1,
    padding: spacing[4],
  },
  exactAlarmNote: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.body,
    marginTop: spacing[3],
  },
  hint: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.body,
  },
  settingsButton: {
    alignSelf: 'flex-start',
    borderColor: colors.borderStrong,
    borderRadius: radii.control,
    borderWidth: 1,
    justifyContent: 'center',
    marginTop: spacing[3],
    minHeight: MIN_TOUCH,
    paddingHorizontal: spacing[4],
  },
  settingsButtonText: {
    color: colors.text,
    fontFamily: fontFamily.medium,
    fontSize: fontSize.body,
  },
});
