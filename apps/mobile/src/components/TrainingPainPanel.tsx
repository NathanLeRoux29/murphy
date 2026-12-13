import {
  MAX_TRAINING_NOTE_LENGTH,
  MAX_TRAINING_PAIN_ZONE_LENGTH,
  trainingPainCreateRequestSchema,
} from '@murphy/shared';
import { useRef, useState, type ComponentRef } from 'react';
import { Text, type TextInput, View } from 'react-native';

import { BottomSheet, SheetAction, SheetError, sheetStyles } from './BottomSheet';
import { CountedField } from './CountedField';
import { useSender, type SendOutcome } from './useSender';

/** A pain as the panel sends it: its zone, and since when and what wakes it, when said. */
export interface NewPain {
  zone: string;
  since: string | null;
  trigger: string | null;
}

export interface TrainingPainPanelProps {
  /** Sends the pain the panel cleaned; the panel stays open while the server answers. */
  save: (pain: NewPain) => Promise<SendOutcome>;
  onClose: () => void;
}

/**
 * The panel « Nouvelle douleur » of the Profile tab (#328, mockup section 6): where it hurts,
 * since when, and what wakes it up. The zone is required; the two others may stay empty. It waits
 * for the server and shows its refusal (30 pains followed at most) until the next try.
 */
export function TrainingPainPanel({ save, onClose }: TrainingPainPanelProps) {
  const [zone, setZone] = useState('');
  const [since, setSince] = useState('');
  const [trigger, setTrigger] = useState('');
  const sinceField = useRef<ComponentRef<typeof TextInput>>(null);
  const triggerField = useRef<ComponentRef<typeof TextInput>>(null);
  const { busy, error, setError, send, close } = useSender<SendOutcome>(onClose);
  // Cleaned like the server does, and refused without a zone or with a text too long.
  const parsed = trainingPainCreateRequestSchema.safeParse({ zone, since, trigger });

  function submit() {
    if (!parsed.success) return;
    const pain: NewPain = {
      zone: parsed.data.zone,
      since: parsed.data.since,
      trigger: parsed.data.trigger,
    };
    void send(() => save(pain));
  }

  /** A field changed: the failure shown was about the last try. */
  function edit(set: (value: string) => void) {
    return (value: string) => {
      set(value);
      setError(null);
    };
  }

  return (
    <BottomSheet testID="training-pain-panel" title="Nouvelle douleur" atTop onClose={close}>
      <CountedField
        testID="training-pain-zone"
        label="Où as-tu mal ?"
        placeholder="Ex. : Genou droit, sous la rotule"
        value={zone}
        max={MAX_TRAINING_PAIN_ZONE_LENGTH}
        editable={!busy}
        returnKeyType="next"
        onChange={edit(setZone)}
        onSubmit={() => sinceField.current?.focus()}
      />
      <CountedField
        ref={sinceField}
        testID="training-pain-since"
        label="Depuis quand ? (facultatif)"
        placeholder="Ex. : Depuis 6 mois"
        value={since}
        max={MAX_TRAINING_NOTE_LENGTH}
        editable={!busy}
        autoFocus={false}
        returnKeyType="next"
        onChange={edit(setSince)}
        onSubmit={() => triggerField.current?.focus()}
      />
      <CountedField
        ref={triggerField}
        testID="training-pain-trigger"
        label="Qu’est-ce qui la réveille ? (facultatif)"
        placeholder="Ex. : Les escaliers et la descente"
        value={trigger}
        max={MAX_TRAINING_NOTE_LENGTH}
        editable={!busy}
        autoFocus={false}
        returnKeyType="done"
        onChange={edit(setTrigger)}
        onSubmit={submit}
      />
      <Text style={sheetStyles.body}>
        Murphy suit son intensité au fil des séances, et adapte le renfo.
      </Text>
      <SheetError message={error} />
      <View style={sheetStyles.choices}>
        <SheetAction label="Annuler" disabled={busy} onPress={close} />
        <SheetAction label="Suivre" busy={busy} disabled={!parsed.success} onPress={submit} />
      </View>
    </BottomSheet>
  );
}
