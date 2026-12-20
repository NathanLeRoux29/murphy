import { actionSchema, apiErrorSchema } from '@murphy/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { FAKE_GMAIL_LIMIT_WORD, FAKE_GMAIL_OUTAGE_WORD } from '../../test/fakeGmail.js';
import { startFakeGoogle, type FakeGoogle } from '../../test/fakeGoogle.js';
import { buildTestApp } from '../../test/helpers.js';
import { toolContext } from '../../test/toolContext.js';
import { shownAction } from '../db/actions.js';
import { createGmailClient } from '../google/gmail.js';
import { createGoogleHttp } from '../google/http.js';
import { GMAIL_SCOPE } from '../google/oauth.js';
import { createGmailAccount } from '../tools/gmailCommon.js';
import { createGmailWriteTools, GMAIL_SEND_TOOL_NAME } from '../tools/gmailWrite.js';
import { reviewProposal, savedArgs } from '../tools/proposeAction.js';

const CLAIRE = { name: 'Claire', address: 'claire@exemple.test' };

describe('the cards of Gmail, decided by the owner', () => {
  let fake: FakeGoogle;

  beforeEach(async () => {
    fake = await startFakeGoogle();
  });
  afterEach(() => fake.close());

  /** The app with the writes of Gmail on the fake, and a card of `gmail_send` waiting. */
  async function setup(subject: string) {
    const gmail = createGmailClient({
      access: {
        accessToken: () => Promise.resolve(fake.issueAccessToken()),
        forget: () => undefined,
      },
      http: createGoogleHttp(),
      extractor: { extractArticle: () => Promise.resolve(null) },
      apiUrl: fake.gmailApiUrl,
    });
    const tools = createGmailWriteTools({
      gmail,
      account: createGmailAccount(gmail),
      recheckDelayMs: 1,
    });
    const send = tools.find(({ name }) => name === GMAIL_SEND_TOOL_NAME);
    if (send === undefined) throw new Error('No gmail_send.');
    const test = await buildTestApp({ extraTools: tools });
    const { db } = test;
    db.googleConnection.save({ refreshToken: 'jeton', scope: GMAIL_SCOPE });
    const { id: conversationId } = db.conversations.create();
    db.messages.append({
      conversationId,
      role: 'user',
      content: 'Écris à Claire.',
      status: 'complete',
    });
    const reply = db.messages.append({
      conversationId,
      role: 'assistant',
      content: 'Voici le mail.',
      status: 'complete',
    });
    const { args, proposal } = await reviewProposal(
      send,
      { to: [CLAIRE], subject, body: 'Coucou.' },
      toolContext({ db }),
    );
    const action = shownAction(
      db.actions.propose({
        messageId: reply.id,
        tool: GMAIL_SEND_TOOL_NAME,
        args: savedArgs(send, args),
        proposal,
      }),
    );
    const confirm = () =>
      test.app.inject({
        method: 'POST',
        url: `/actions/${action.id}/decision`,
        headers: test.authHeaders,
        payload: { decision: 'confirm' },
      });
    const sent = () =>
      fake.gmail.mails.filter(
        (mail) => mail.murphyAction === action.id && mail.labelIds.includes('SENT'),
      );
    return { action, confirm, sent };
  }

  it('sends once, its answer lost: done, and confirming again sends nothing', async () => {
    const { confirm, sent } = await setup(`Une ${FAKE_GMAIL_OUTAGE_WORD} de réseau`);
    const done = actionSchema.parse((await confirm()).json());
    expect(done).toMatchObject({ state: 'done', result: { label: 'Envoyé' } });
    // The app never reads the server's arguments: the account stays on the server.
    expect(done.args).not.toHaveProperty('gmail');
    expect(sent()).toHaveLength(1);
    expect((await confirm()).statusCode).toBe(409);
    expect(sent()).toHaveLength(1);
  });

  it('keeps a refusal of Gmail, never tried again: 409 at « Réessayer », nothing sent', async () => {
    const { confirm, sent } = await setup(`Relance ${FAKE_GMAIL_LIMIT_WORD}`);
    expect(actionSchema.parse((await confirm()).json())).toMatchObject({
      state: 'failed',
      failure: 'refused',
      refusal: 'sending_limit',
    });
    const written = fake.gmail.written.length;
    const again = await confirm();
    expect(again.statusCode).toBe(409);
    expect(apiErrorSchema.parse(again.json()).error.message).toBe(
      'Gmail a refusé cet envoi : il ne peut pas être réessayé.',
    );
    expect(fake.gmail.written).toHaveLength(written);
    expect(sent()).toHaveLength(0);
  });
});
