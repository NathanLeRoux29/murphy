import type { BriefingSettings } from '@murphy/shared';
import DateTimePicker from '@react-native-community/datetimepicker';
import { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { briefingApi } from '../api';
import { failureMessage, failureOf } from '../api/errors';
import { Icon } from '../components/Icon';
import { ChevronRight } from '../components/icons';
import { formatClock } from '../format/training';
import { syncBriefing } from '../reminders/app';
import { colors, fontFamily, fontSize, iconSize, mascotColors, radii, spacing } from '../theme';

type Load =
  | { stage: 'loading' }
  | { stage: 'failed'; message: string }
  | { stage: 'ready'; settings: BriefingSettings };

/** The height of a line of the card, as in the maquette: above the app's minimal touch area. */
const ROW_HEIGHT = 56;

const pad = (value: number): string => String(value).padStart(2, '0');

/** An hour `HH:MM` as the phone's time picker holds it: today, at that hour. */
function pickerValue(time: string): Date {
  const [hour = 0, minute = 0] = time.split(':').map(Number);
  const date = new Date();
  date.setHours(hour, minute, 0, 0);
  return date;
}

/**
 * The screen « Briefing du matin » (#385, maquette du briefing, partie 1): the switch « Briefing
 * chaque matin » and the hour, which opens the phone's own time picker, greyed and inactive while
 * the briefing is off. Each change is stored at once on the server, then the notification follows
 * it; a change the server did not take goes back to what it was, and the screen says why.
 */
export default function BriefingSettingsScreen() {
  const insets = useSafeAreaInsets();
  const [load, setLoad] = useState<Load>({ stage: 'loading' });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);

  useEffect(() => {
    let current = true;
    briefingApi.getSettings().then(
      (settings) => {
        if (current) setLoad({ stage: 'ready', settings });
      },
      (failure: unknown) => {
        if (current) setLoad({ stage: 'failed', message: failureMessage(failureOf(failure)) });
      },
    );
    return () => {
      current = false;
    };
  }, []);

  if (load.stage === 'loading') {
    return (
      <View testID="briefing-settings-screen" style={styles.screen}>
        <Text style={[styles.explanation, styles.content]}>Chargement…</Text>
      </View>
    );
  }
  if (load.stage === 'failed') {
    return (
      <View testID="briefing-settings-screen" style={[styles.screen, styles.content]}>
        <Text accessibilityLiveRegion="polite" style={styles.errorText}>
          {load.message}
        </Text>
      </View>
    );
  }

  const { settings } = load;

  /** Shows the change at once, stores it, and goes back to `settings` if the server refused it. */
  async function save(next: BriefingSettings) {
    setError(null);
    setSaving(true);
    setLoad({ stage: 'ready', settings: next });
    try {
      const stored = await briefingApi.putSettings(next);
      setLoad({ stage: 'ready', settings: stored });
      void syncBriefing(stored);
    } catch (failure) {
      setLoad({ stage: 'ready', settings });
      setError(`Réglage non enregistré. ${failureMessage(failureOf(failure))}`);
    } finally {
      setSaving(false);
    }
  }

  const hourOff = !settings.enabled || saving;
  const clock = formatClock(settings.time);

  return (
    <ScrollView
      testID="briefing-settings-screen"
      style={styles.screen}
      contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + spacing[4] }]}
    >
      <View style={styles.card}>
        <Pressable
          testID="briefing-switch"
          accessibilityRole="switch"
          accessibilityLabel="Briefing chaque matin"
          accessibilityState={{ checked: settings.enabled, disabled: saving, busy: saving }}
          disabled={saving}
          style={[styles.row, styles.rowDivided]}
          onPress={() => void save({ ...settings, enabled: !settings.enabled })}
        >
          <Text style={styles.name}>Briefing chaque matin</Text>
          <View style={[styles.track, settings.enabled && styles.trackOn]}>
            <View style={[styles.thumb, settings.enabled && styles.thumbOn]} />
          </View>
        </Pressable>
        <Pressable
          testID="briefing-hour"
          accessibilityRole="button"
          accessibilityLabel={`Heure, ${clock}`}
          accessibilityState={{ disabled: hourOff }}
          disabled={hourOff}
          style={[styles.row, !settings.enabled && styles.rowOff]}
          onPress={() => {
            setPicking(true);
          }}
        >
          <Text style={styles.name}>Heure</Text>
          <Text style={styles.value}>{clock}</Text>
          <Icon icon={ChevronRight} size={iconSize.small} color={colors.textSecondary} />
        </Pressable>
      </View>
      <Text style={styles.explanation}>
        Chaque matin, Murphy te prépare ta journée : météo, agenda, séance, rappels et listes.
        Touche la notification pour l’ouvrir.
      </Text>
      {error !== null && (
        <Text testID="briefing-error" accessibilityLiveRegion="polite" style={styles.errorText}>
          {error}
        </Text>
      )}
      {picking && (
        <DateTimePicker
          testID="briefing-picker"
          value={pickerValue(settings.time)}
          mode="time"
          is24Hour
          onValueChange={(_event, date) => {
            setPicking(false);
            const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
            if (time !== settings.time) void save({ ...settings, time });
          }}
          onDismiss={() => {
            setPicking(false);
          }}
        />
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing[4], gap: spacing[3] },
  card: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.card,
  },
  row: {
    minHeight: ROW_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[3],
    paddingHorizontal: spacing[3],
  },
  rowDivided: { borderBottomWidth: 1, borderBottomColor: colors.border },
  /** The hour of a briefing switched off: still shown, greyed like the maquette. */
  rowOff: { opacity: 0.4 },
  name: {
    flexShrink: 1,
    color: colors.textStrong,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.body,
  },
  value: {
    marginLeft: 'auto',
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.body,
  },
  /** The switch drawn like the maquette's: a violet track with a dark thumb on the right when on. */
  track: {
    marginLeft: 'auto',
    width: 52,
    height: 32,
    borderRadius: 16,
    padding: 4,
    justifyContent: 'center',
    alignItems: 'flex-start',
    backgroundColor: colors.borderStrong,
  },
  trackOn: { alignItems: 'flex-end', backgroundColor: colors.accent },
  thumb: { width: 24, height: 24, borderRadius: 12, backgroundColor: colors.textSecondary },
  thumbOn: { backgroundColor: mascotColors.face },
  explanation: {
    marginHorizontal: spacing[1],
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.body,
  },
  errorText: { color: colors.danger, fontFamily: fontFamily.medium, fontSize: fontSize.body },
});
