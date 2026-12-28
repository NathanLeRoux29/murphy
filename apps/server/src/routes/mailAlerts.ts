import {
  gmailSettingsSchema,
  mailAlertsClaimRequestSchema,
  type GmailSettings,
  type MailAlertsClaimResponse,
  type MailBatchConversationResponse,
} from '@murphy/shared';
import type { FastifyPluginCallback } from 'fastify';
import type { Db } from '../db/client.js';
import { GMAIL_KEY } from '../db/settings.js';
import { conflict, invalidRequest, notFound } from '../errors.js';
import { gmailConnected, readGmailSettings } from '../gmail/watch.js';
import { mailTurnPrompt } from '../llm/mailTurn.js';
import { parseId } from './params.js';
import { promptTurnState } from './promptTurns.js';

/** The most claims of the phone one minute takes: its task runs every 15 minutes or so. */
export const CLAIM_RATE_LIMIT_MAX = 30;

const INVALID_SETTINGS =
  'Les réglages de Gmail doivent indiquer si les notifications sont allumées.';
/** Gmail not connected: Google to connect again in Réglages › Google, else from the PC (#570). */
function notConnected(appConnect: boolean): string {
  return appConnect
    ? "Gmail n'est pas connecté : refais la connexion Google dans Réglages › Google avant d'allumer les notifications."
    : "Gmail n'est pas connecté : refais la connexion Google depuis le PC avant d'allumer les notifications.";
}
const INVALID_CLAIM = 'La demande doit porter un claimId (uuid).';
const INVALID_BATCH = 'Identifiant de mails importants invalide.';
const UNKNOWN_BATCH = 'Ces mails importants ne sont plus connus.';

interface MailAlertRoutesOptions {
  db: Db;
  /** `GOOGLE_CLIENT_ID` and its secret are set: without them, Gmail is never connected. */
  configured: boolean;
  /** Google can be connected again from the app (`appConnectReady`): the refusal says where. */
  appConnect: boolean;
  /** Called when the switch is turned on: the first reading starts at once. */
  onAlertsOn: () => void;
}

/**
 * The alerts of important mails (#440): the switch, the claims of the phone, and the conversation
 * a notification opens. The phone asks; the server never pushes anything.
 */
export const mailAlertRoutes: FastifyPluginCallback<MailAlertRoutesOptions> = (
  app,
  { db, configured, appConnect, onAlertsOn },
  done,
) => {
  app.get('/gmail/settings', (): GmailSettings => readGmailSettings(db));

  app.put('/gmail/settings', (request): GmailSettings => {
    const body = gmailSettingsSchema.safeParse(request.body);
    if (!body.success) throw invalidRequest(INVALID_SETTINGS);
    const { alerts } = body.data;
    if (alerts && !(configured && gmailConnected(db))) throw conflict(notConnected(appConnect));
    const before = readGmailSettings(db).alerts;
    db.transaction(() => {
      db.settings.put(GMAIL_KEY, JSON.stringify({ alerts }));
      // Off, nothing waits any more: turned on again, the reading starts from then.
      if (!alerts) db.mailAlerts.switchedOff();
    });
    if (alerts && !before) onAlertsOn();
    return readGmailSettings(db);
  });

  /**
   * The phone takes the alerts not delivered yet, in one batch of 5 at most (#519), the rest at
   * its next claim: the same `claimId` gives back the same batch, and never an alert twice. An
   * expired access is told once, while the switch is on.
   */
  app.post(
    '/mail/alerts/claim',
    { config: { rateLimit: { max: CLAIM_RATE_LIMIT_MAX, timeWindow: '1 minute' } } },
    (request): MailAlertsClaimResponse => {
      const body = mailAlertsClaimRequestSchema.safeParse(request.body);
      if (!body.success) throw invalidRequest(INVALID_CLAIM);
      const connection = configured ? db.googleConnection.get() : undefined;
      const expired = readGmailSettings(db).alerts && connection?.state === 'expired';
      const { batch, accessExpired } = db.mailAlerts.claim(body.data.claimId, expired);
      return {
        batch:
          batch === null
            ? null
            : {
                id: batch.id,
                alerts: batch.alerts.map(({ sender, subject, summary, receivedAt }) => ({
                  sender,
                  subject,
                  summary,
                  receivedAt: new Date(receivedAt).toISOString(),
                })),
              },
        accessExpired,
      };
    },
  );

  /**
   * The conversation of a batch the notification opens, created or found again, and whether its
   * turn is written: the app launches it (`POST /conversations/:id/mail-turn`) otherwise.
   */
  app.post('/mail/alerts/batches/:id/conversation', (request): MailBatchConversationResponse => {
    const batchId = parseId(request.params, INVALID_BATCH);
    const conversationId = db.mailAlerts.batchConversation(batchId);
    const alerts =
      conversationId === undefined ? undefined : db.mailAlerts.conversationBatch(conversationId);
    if (conversationId === undefined || alerts === undefined) throw notFound(UNKNOWN_BATCH);
    const state = promptTurnState(db, conversationId, mailTurnPrompt(alerts));
    return { conversationId, written: state.kind === 'answered' };
  });

  done();
};
