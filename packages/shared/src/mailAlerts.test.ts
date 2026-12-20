import { describe, expect, it } from 'vitest';
import {
  DEFAULT_GMAIL_SETTINGS,
  gmailSettingsSchema,
  MAX_ALERT_SENDER_LENGTH,
  MAX_ALERT_SUBJECT_LENGTH,
  mailAlertsClaimRequestSchema,
  mailAlertsClaimResponseSchema,
  mailBatchConversationResponseSchema,
} from './mailAlerts';

const CLAIM_ID = '7b0c5d3e-2f1a-4c8b-9d6e-1a2b3c4d5e6f';
const BATCH_ID = '0f1e2d3c-4b5a-4968-8776-655443322110';

const alert = {
  sender: 'Banque Exemple',
  subject: 'Votre relevé de décembre',
  summary: 'Un prélèvement inhabituel de 480 € à vérifier.',
  receivedAt: '2026-12-20T07:05:00.000Z',
};

describe('gmailSettingsSchema', () => {
  it('holds the switch of the alerts alone, off by default', () => {
    expect(gmailSettingsSchema.parse({ alerts: true, other: 1 })).toEqual({ alerts: true });
    expect(DEFAULT_GMAIL_SETTINGS).toEqual({ alerts: false });
  });

  it('refuses a switch that is not a boolean', () => {
    expect(gmailSettingsSchema.safeParse({ alerts: 'oui' }).success).toBe(false);
    expect(gmailSettingsSchema.safeParse({}).success).toBe(false);
  });
});

describe('mailAlertsClaimRequestSchema', () => {
  it('takes the uuid the phone drew, and nothing else', () => {
    expect(mailAlertsClaimRequestSchema.parse({ claimId: CLAIM_ID })).toEqual({
      claimId: CLAIM_ID,
    });
    expect(mailAlertsClaimRequestSchema.safeParse({ claimId: 'abc' }).success).toBe(false);
    expect(mailAlertsClaimRequestSchema.safeParse({ claimId: CLAIM_ID, batch: 'x' }).success).toBe(
      false,
    );
  });
});

describe('mailAlertsClaimResponseSchema', () => {
  it('accepts a batch of alerts, or none, with the notice of an expired access', () => {
    const batch = { batch: { id: BATCH_ID, alerts: [alert] }, accessExpired: false };
    expect(mailAlertsClaimResponseSchema.parse(batch)).toEqual(batch);
    const none = { batch: null, accessExpired: true };
    expect(mailAlertsClaimResponseSchema.parse(none)).toEqual(none);
  });

  it.each([
    ['an empty batch', { batch: { id: BATCH_ID, alerts: [] }, accessExpired: false }],
    [
      'a sender too long',
      {
        batch: {
          id: BATCH_ID,
          alerts: [{ ...alert, sender: 'a'.repeat(MAX_ALERT_SENDER_LENGTH + 1) }],
        },
        accessExpired: false,
      },
    ],
    [
      'a subject too long',
      {
        batch: {
          id: BATCH_ID,
          alerts: [{ ...alert, subject: 'a'.repeat(MAX_ALERT_SUBJECT_LENGTH + 1) }],
        },
        accessExpired: false,
      },
    ],
    [
      'a summary on two lines',
      {
        batch: { id: BATCH_ID, alerts: [{ ...alert, summary: 'Un\nrelevé' }] },
        accessExpired: false,
      },
    ],
    ['no notice of the access', { batch: null }],
  ])('refuses %s', (_name, body) => {
    expect(mailAlertsClaimResponseSchema.safeParse(body).success).toBe(false);
  });
});

describe('mailBatchConversationResponseSchema', () => {
  it('gives the conversation of the batch and whether its turn is written', () => {
    const body = { conversationId: BATCH_ID, written: false };
    expect(mailBatchConversationResponseSchema.parse(body)).toEqual(body);
  });
});
