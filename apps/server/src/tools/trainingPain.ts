import {
  listNameKey,
  trainingPainCreateRequestSchema,
  trainingPainIntensitySchema,
  trainingPainStatusSchema,
  trainingPainUpdateRequestSchema,
  type TrainingPain,
} from '@murphy/shared';
import { z } from 'zod';

import type { Db } from '../db/client.js';
import { INVALID_PAIN } from '../db/trainingError.js';
import { absentIfBlank } from './blankArgument.js';
import { ProposalGone, ProposalRefusal } from './proposeAction.js';
import type { ToolDefinition, ToolResult } from './registry.js';
import {
  carryCardOut,
  changedSince,
  goneSince,
  guardedProposal,
  requireWritable,
  trainingProposalRefusal,
  trainingWrite,
} from './trainingCommon.js';

/** The tool's name, as the model calls it. */
export const TRAINING_PAIN_TOOL_NAME = 'training_pain_update';

/** The key the server arguments live under: the model never sends it. */
const TARGET_KEY = 'target';

// For the model, which tells the owner: fixed, without anything the owner wrote.
const PAIN_UNKNOWN =
  'Not proposed: no pain of that id. Read the pains with training_read (part overview), and use ' +
  'the id it gives.';
const PAIN_UNKNOWN_FOR_OWNER = 'Douleur introuvable.';
const PAIN_NEEDED = 'Cette opération vise une douleur suivie : donne son identifiant (painId).';
const CREATE_NEEDS_ZONE = 'Une nouvelle douleur a une zone (zone), et pas encore d’identifiant.';
const CHECK_NEEDS_VALUE = 'Un relevé donne la douleur du jour, de 0 à 10 (value).';
const RESOLVE_WITHOUT_VALUE = 'Une douleur close ne prend pas de relevé.';
const ALREADY_FOLLOWED = 'Cette douleur est déjà suivie : modifie-la plutôt.';
const ALREADY_RESOLVED = 'Cette douleur est déjà close.';
const NOTHING_CHANGES =
  'Cette modification ne change rien à la douleur ; pour noter la douleur du jour, fais un relevé ' +
  '(operation check).';

/** The fields of a pain the owner says, as a card shows them. */
type PainFields = Pick<TrainingPain, 'zone' | 'description' | 'since' | 'trigger'>;
type PainField = keyof PainFields;

const FIELDS: readonly PainField[] = ['zone', 'description', 'since', 'trigger'];

const FIELD_LABELS: Record<PainField, string> = {
  zone: 'Zone',
  description: 'Description',
  since: 'Depuis',
  trigger: 'Ce qui la réveille',
};

/** The pain as the card showed it, frozen at the proposal; `null` for a pain to create. */
const targetSchema = z.object({
  zone: z.string(),
  description: z.string().nullable(),
  since: z.string().nullable(),
  trigger: z.string().nullable(),
  status: trainingPainStatusSchema,
  /** How many readings it had: one more at confirmation, this card's own, fails as changed. */
  readings: z.number().int().nonnegative(),
});

/** A text of a pain: absent or `null` keeps it, an empty one clears it. */
const textArgument = z.string().max(1_000).nullish();

const painParameters = z.object({
  target: targetSchema.nullish(),
  operation: z
    .enum(['create', 'update', 'resolve', 'check'])
    .describe(
      'create: a new pain to follow; update: change its texts; resolve: close it, gone; ' +
        'check: note how much it hurts today, from 0 to 10.',
    ),
  painId: z
    .preprocess(absentIfBlank, z.uuid().nullish())
    .describe('update, resolve, check: the id of the pain, as training_read gave it.'),
  zone: z
    .preprocess(absentIfBlank, z.string().max(1_000).nullish())
    .describe('create, update: where it hurts, as the owner says it: « Genou droit ».'),
  description: textArgument.describe(
    'create, update: the pain in a sentence. Absent or null keeps it, an empty text clears it.',
  ),
  since: textArgument.describe('create, update: since when: « Depuis 6 mois ».'),
  trigger: textArgument.describe('create, update: what wakes it up: « Les escaliers ».'),
  value: trainingPainIntensitySchema
    .nullish()
    .describe('check, and optionally create or update: the pain today, from 0 to 10.'),
});

type PainArgs = z.output<typeof painParameters>;

/** The pain as it stands, as the target freezes it. */
function frozen(db: Db, pain: TrainingPain) {
  return {
    zone: pain.zone,
    description: pain.description,
    since: pain.since,
    trigger: pain.trigger,
    status: pain.status,
    readings: db.training.painHistory(pain.id)?.logs.length ?? 0,
  };
}

/** Throws the refusal of arguments that do not fit their operation. */
function requireFitting(args: PainArgs): void {
  const refuse = (message: string) => {
    throw trainingProposalRefusal(message);
  };
  if (args.operation === 'create') {
    if (args.zone == null || args.painId != null) refuse(CREATE_NEEDS_ZONE);
    return;
  }
  if (args.painId == null) refuse(PAIN_NEEDED);
  if (args.operation === 'resolve' && args.value != null) refuse(RESOLVE_WITHOUT_VALUE);
}

/** The texts given, as the routes clean them: an empty one `null`; refused when invalid. */
function givenFields(args: PainArgs): Partial<PainFields> {
  const given = Object.fromEntries(
    FIELDS.flatMap((field) => (args[field] == null ? [] : [[field, args[field]]])),
  );
  if (Object.keys(given).length === 0) return {};
  const parsed = trainingPainUpdateRequestSchema.safeParse(given);
  if (!parsed.success) throw trainingProposalRefusal(INVALID_PAIN);
  const fields = parsed.data;
  return Object.fromEntries(
    FIELDS.flatMap((field) => (fields[field] === undefined ? [] : [[field, fields[field]]])),
  );
}

/** The pain the arguments name, or the proposal is gone. */
function painOf(db: Db, args: PainArgs): TrainingPain {
  const pain = args.painId == null ? undefined : db.training.getPain(args.painId);
  if (pain === undefined) throw new ProposalGone(PAIN_UNKNOWN, PAIN_UNKNOWN_FOR_OWNER);
  return pain;
}

/** Whether an active pain other than `exceptId` already follows the zone. */
function followed(db: Db, zone: string, exceptId?: string): boolean {
  const key = listNameKey(zone);
  return db.training
    .listPains()
    .some(
      (pain) => pain.status === 'active' && pain.id !== exceptId && listNameKey(pain.zone) === key,
    );
}

/** What changes of a pain: the fields that differ, after and before. */
function changesOf(pain: TrainingPain, args: PainArgs) {
  const given = givenFields(args);
  const after: PainFields = { ...pick(pain), ...given };
  const before = Object.fromEntries(
    FIELDS.filter((field) => after[field] !== pain[field]).map((field) => [field, pain[field]]),
  ) as Partial<PainFields>;
  const change = Object.fromEntries(
    Object.keys(before).map((field) => [field, after[field as PainField]]),
  ) as Partial<PainFields>;
  return { after, before, change };
}

const pick = (pain: TrainingPain): PainFields => ({
  zone: pain.zone,
  description: pain.description,
  since: pain.since,
  trigger: pain.trigger,
});

/** A text of a pain as the detail shows it: a dash for none. */
const shown = (text: string | null) => text ?? '—';

/** The reading of the day, when given. */
const checkOf = (args: PainArgs) => (args.value == null ? {} : { check: args.value });

/** The card, after its checks against the base. */
function painProposal(db: Db, args: PainArgs) {
  requireFitting(args);
  const title = 'Suivre une douleur';
  const reading = args.value == null ? [] : [`Relevé du jour : ${String(args.value)}/10`];
  if (args.operation === 'create') {
    const parsed = trainingPainCreateRequestSchema.safeParse({
      ...givenFields(args),
      zone: args.zone,
    });
    if (!parsed.success) throw trainingProposalRefusal(INVALID_PAIN);
    const fields = parsed.data;
    if (followed(db, fields.zone)) throw trainingProposalRefusal(ALREADY_FOLLOWED);
    requireWritable(db, () => {
      const pain = db.training.createPain(fields);
      if (args.value != null) db.training.checkPain(pain.id, { value: args.value });
    });
    return {
      title,
      detail: [
        `Nouvelle douleur suivie : ${fields.zone}`,
        ...FIELDS.filter((field) => field !== 'zone' && fields[field] !== null).map(
          (field) => `${FIELD_LABELS[field]} : ${shown(fields[field])}`,
        ),
        ...reading,
      ].join('\n'),
      training: {
        kind: 'pain' as const,
        operation: 'create' as const,
        pain: { id: null, ...fields },
        ...checkOf(args),
      },
    };
  }
  const pain = painOf(db, args);
  switch (args.operation) {
    case 'update': {
      const { after, before, change } = changesOf(pain, args);
      if (Object.keys(before).length === 0) throw trainingProposalRefusal(NOTHING_CHANGES);
      if (change.zone !== undefined && followed(db, change.zone, pain.id)) {
        throw trainingProposalRefusal(ALREADY_FOLLOWED);
      }
      requireWritable(db, () => {
        db.training.updatePain(pain.id, change);
        if (args.value != null) db.training.checkPain(pain.id, { value: args.value });
      });
      return {
        title,
        detail: [
          pain.zone,
          ...(Object.keys(before) as PainField[]).map(
            (field) => `${FIELD_LABELS[field]} : ${shown(pain[field])} → ${shown(after[field])}`,
          ),
          ...reading,
        ].join('\n'),
        training: {
          kind: 'pain' as const,
          operation: 'update' as const,
          pain: { id: pain.id, ...after },
          before,
          ...checkOf(args),
        },
      };
    }
    case 'resolve':
      if (pain.status !== 'active') throw trainingProposalRefusal(ALREADY_RESOLVED);
      return {
        title,
        detail: `${pain.zone} : douleur close. Elle ne sera plus demandée après les séances.`,
        training: {
          kind: 'pain' as const,
          operation: 'resolve' as const,
          pain: { id: pain.id, ...pick(pain) },
        },
      };
    case 'check': {
      const { value } = args;
      if (value == null) throw trainingProposalRefusal(CHECK_NEEDS_VALUE);
      requireWritable(db, () => db.training.checkPain(pain.id, { value }));
      return {
        title,
        detail: `${pain.zone} : ${String(value)}/10 aujourd’hui.`,
        training: {
          kind: 'pain' as const,
          operation: 'check' as const,
          pain: { id: pain.id, ...pick(pain) },
          check: value,
        },
      };
    }
  }
}

const LABELS = {
  create: 'Douleur suivie',
  update: 'Douleur modifiée',
  resolve: 'Douleur close',
  check: 'Relevé noté',
} as const;

/** Carries a confirmed card out, the pain checked against what the card showed. */
function carryOut(db: Db, args: PainArgs): ToolResult {
  if (args.operation === 'create') {
    const parsed = trainingPainCreateRequestSchema.safeParse({
      ...safeFields(args),
      zone: args.zone,
    });
    if (!parsed.success) {
      return { ok: false, error: `Not done: ${INVALID_PAIN}`, failure: 'changed' };
    }
    if (followed(db, parsed.data.zone)) return changedSince();
    return trainingWrite(LABELS.create, () => {
      db.transaction(() => {
        const pain = db.training.createPain(parsed.data);
        if (args.value != null) db.training.checkPain(pain.id, { value: args.value });
      });
    });
  }
  const pain = args.painId == null ? undefined : db.training.getPain(args.painId);
  if (pain === undefined) return goneSince();
  if (args.target == null || JSON.stringify(frozen(db, pain)) !== JSON.stringify(args.target)) {
    return changedSince();
  }
  const { operation, value } = args;
  if (operation === 'check') {
    if (value == null) {
      return { ok: false, error: `Not done: ${CHECK_NEEDS_VALUE}`, failure: 'changed' };
    }
    return trainingWrite(LABELS.check, () => db.training.checkPain(pain.id, { value }));
  }
  return trainingWrite(LABELS[operation], () => {
    db.transaction(() => {
      switch (operation) {
        case 'update':
          db.training.updatePain(pain.id, changesOf(pain, args).change);
          if (value != null) db.training.checkPain(pain.id, { value });
          return;
        case 'resolve':
          db.training.updatePain(pain.id, { status: 'resolved' });
      }
    });
  });
}

/** The texts given, or none when they no longer hold: the creation then refuses them. */
function safeFields(args: PainArgs): Partial<PainFields> {
  try {
    return givenFields(args);
  } catch (error) {
    if (error instanceof ProposalRefusal) return {};
    throw error;
  }
}

/**
 * The tool that proposes to follow a pain: add one, change its texts, close it, or note how much
 * it hurts today (`check`). A `write` tool: the card « Suivre une douleur » shows it; confirmed,
 * it is written — on the very pain the card showed, frozen at the proposal.
 */
export function createTrainingPainTool(): ToolDefinition<typeof painParameters> {
  return {
    name: TRAINING_PAIN_TOOL_NAME,
    description:
      'Propose to follow a pain of the owner: add one (create), change what is known of it ' +
      '(update), close it once gone (resolve), or note how much it hurts today from 0 to 10 ' +
      '(check; a reading may come with create or update too). Name an existing pain by the id ' +
      'training_read gave. Nothing is written: the owner reads it on a card and confirms. Never ' +
      'say it is done. Never a diagnosis: write what the owner says.',
    parameters: painParameters,
    kind: 'write',
    labels: [],
    serverArgs: {
      key: TARGET_KEY,
      collect: ({ db }, modelArgs) =>
        guardedProposal(() => {
          const args = modelArgs as PainArgs;
          if (args.operation === 'create') return null;
          if (args.painId == null) throw trainingProposalRefusal(PAIN_NEEDED);
          return frozen(db, painOf(db, args));
        }),
    },
    proposal: (rawArgs, { db }) => guardedProposal(() => painProposal(db, rawArgs as PainArgs)),
    execute: (args, { db, actionId }) =>
      carryCardOut(db, actionId, LABELS[args.operation], () => carryOut(db, args)),
  };
}
