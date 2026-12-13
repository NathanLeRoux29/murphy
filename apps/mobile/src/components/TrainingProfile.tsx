import type { TrainingPain, TrainingProfile as Profile } from '@murphy/shared';
import { useState } from 'react';
import { AccessibilityInfo, Pressable, StyleSheet, Text, View } from 'react-native';

import { trainingApi } from '../api';
import { failureMessage, failureOf } from '../api/errors';
import {
  availabilityLabel,
  equipmentLabel,
  painLevelTone,
  painReadings,
  type PainReading,
} from '../format/training';
import { colors, fontFamily, fontSize, MIN_TOUCH, spacing } from '../theme';
import { LineChart } from './LineChart';
import { TrainingPainPanel, type NewPain } from './TrainingPainPanel';
import { SectionHeader, TabFailure, trainingStyles } from './TrainingParts';
import { useFocusLoad } from './useFocusLoad';
import type { SendOutcome } from './useSender';

/** A pain followed, with its readings of intensity, the oldest first. */
interface FollowedPain {
  pain: TrainingPain;
  readings: PainReading[];
}

/**
 * The pains followed (the active ones; a resolved one is no longer followed) and their readings.
 * A history that cannot be read leaves its pain without a curve, the pain kept.
 */
async function readPains(): Promise<FollowedPain[]> {
  const pains = (await trainingApi.getPains()).filter((pain) => pain.status === 'active');
  return Promise.all(
    pains.map(async (pain) => {
      const logs = await trainingApi
        .getPainHistory(pain.id)
        .then((history) => history.logs)
        .catch(() => []);
      return { pain, readings: painReadings(logs) };
    }),
  );
}

/**
 * The tab « Profil » (#328, mockup section 6): the pains followed, each with its level, what wakes
 * it, and the curve of its intensity; « Ajouter » follows a new one. Then the rest of the profile:
 * the equipment and the availability.
 */
export function TrainingProfile({ profile }: { profile: Profile | null }) {
  const { load, retry, reread } = useFocusLoad(readPains);
  const [adding, setAdding] = useState(false);

  async function save(pain: NewPain): Promise<SendOutcome> {
    try {
      await trainingApi.createPain(pain);
    } catch (error) {
      return { ok: false, message: failureMessage(failureOf(error)) };
    }
    setAdding(false);
    AccessibilityInfo.announceForAccessibility(`Douleur suivie : ${pain.zone}`);
    reread();
    return { ok: true };
  }

  if (load.stage === 'loading') return <Text style={trainingStyles.hint}>Chargement…</Text>;
  if (load.stage === 'failed') return <TabFailure message={load.message} onRetry={retry} />;
  return (
    <View testID="training-profile" style={trainingStyles.tab}>
      <SectionHeader title="Mes douleurs">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Ajouter une douleur"
          style={styles.add}
          onPress={() => {
            setAdding(true);
          }}
        >
          <Text style={styles.addText}>Ajouter</Text>
        </Pressable>
      </SectionHeader>
      {load.value.length === 0 ? (
        <Text style={trainingStyles.hint}>Aucune douleur suivie.</Text>
      ) : (
        <View style={trainingStyles.card}>
          {load.value.map((followed) => (
            <PainCard key={followed.pain.id} {...followed} />
          ))}
        </View>
      )}
      <SectionHeader title="Le reste du profil" />
      {profile === null ? (
        <Text style={trainingStyles.hint}>
          Pas encore de profil : Murphy le remplit avec toi en construisant ton programme.
        </Text>
      ) : (
        <View style={trainingStyles.card}>
          <ProfileRow name="Matériel" value={equipmentLabel(profile.equipment)} />
          <ProfileRow name="Disponibilités" value={availabilityLabel(profile.availability)} />
        </View>
      )}
      {adding && (
        <TrainingPainPanel
          save={save}
          onClose={() => {
            setAdding(false);
          }}
        />
      )}
    </View>
  );
}

/** One pain: its zone and level, since when and what wakes it, and its curve. */
function PainCard({ pain, readings }: FollowedPain) {
  const first = readings[0];
  const last = readings[readings.length - 1];
  const tone = last === undefined ? null : painLevelTone(last.value);
  const details = [pain.since, pain.trigger].filter((text) => text !== null).join(' · ');
  return (
    <View testID="training-pain" style={styles.pain}>
      <View style={styles.painHead}>
        <Text style={[trainingStyles.rowName, trainingStyles.rowTexts]}>{pain.zone}</Text>
        {last !== undefined && tone !== null && (
          <Text style={[styles.level, levelStyles[tone]]}>{`${String(last.value)}/10`}</Text>
        )}
      </View>
      {details !== '' && <Text style={trainingStyles.rowMeta}>{details}</Text>}
      {first === undefined && <Text style={trainingStyles.rowMeta}>Pas encore de relevé.</Text>}
      {first !== undefined && last !== undefined && tone !== null && readings.length > 1 && (
        <LineChart
          values={readings.map((reading) => reading.value)}
          min={0}
          max={10}
          color={levelStyles[tone].color}
          label={`De ${String(first.value)}/10 à ${String(last.value)}/10 en ${String(readings.length)} relevés`}
          startLabel={`${first.date} · ${String(first.value)}`}
          endLabel={`${last.date} · ${String(last.value)}`}
          height={46}
        />
      )}
    </View>
  );
}

/** A line of the rest of the profile: its name, and its value at right. */
function ProfileRow({ name, value }: { name: string; value: string }) {
  return (
    <View style={trainingStyles.row}>
      <Text style={trainingStyles.rowName}>{name}</Text>
      <Text style={[trainingStyles.rowMeta, styles.profileValue]}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  add: { minHeight: MIN_TOUCH, minWidth: MIN_TOUCH, justifyContent: 'center' },
  addText: { color: colors.accent, fontFamily: fontFamily.semiBold, fontSize: fontSize.body },
  pain: {
    gap: spacing[1],
    paddingHorizontal: spacing[3],
    paddingVertical: spacing[3],
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  painHead: { flexDirection: 'row', alignItems: 'center', gap: spacing[2] },
  level: {
    overflow: 'hidden',
    borderRadius: 999,
    paddingHorizontal: spacing[2],
    paddingVertical: 2,
    fontFamily: fontFamily.bold,
    fontSize: 12,
  },
  profileValue: { flex: 1, textAlign: 'right' },
});

const levelStyles = StyleSheet.create({
  good: { color: colors.success, backgroundColor: colors.successBackground },
  mid: { color: colors.warning, backgroundColor: colors.warningBackground },
  high: { color: colors.danger, backgroundColor: colors.dangerBackground },
});
