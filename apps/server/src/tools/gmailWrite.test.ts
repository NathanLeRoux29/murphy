import {
  actionProposalSchema,
  MAX_OUTGOING_SUBJECT_LENGTH,
  type Action,
  type ActionArgs,
  type MailCard,
} from '@murphy/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  FAKE_GMAIL_ACCOUNT,
  FAKE_GMAIL_LIMIT_WORD,
  FAKE_GMAIL_OUTAGE_WORD,
  FAKE_GMAIL_REFUSED_DOMAIN,
} from '../../test/fakeGmail.js';
import { startFakeGoogle, type FakeGoogle } from '../../test/fakeGoogle.js';
import { migrationsFolder } from '../../test/helpers.js';
import { toolContext } from '../../test/toolContext.js';
import { createDb, type Db } from '../db/client.js';
import type { GoogleAccess } from '../google/access.js';
import {
  createGmailClient,
  gmailDraftsLink,
  gmailThreadLink,
  type GmailClient,
} from '../google/gmail.js';
import { createGoogleHttp, GoogleError } from '../google/http.js';
import { GMAIL_SCOPE } from '../google/oauth.js';
import type { Extractor } from '../web/extraction.js';
import { createGmailAccount } from './gmailCommon.js';
import {
  createGmailWriteTools,
  GMAIL_DRAFT_TOOL_NAME,
  GMAIL_ORGANIZE_TOOL_NAME,
  GMAIL_SEND_TOOL_NAME,
} from './gmailWrite.js';
import {
  ProposalGone,
  ProposalRefusal,
  ProposalUnavailable,
  reviewProposal,
  savedArgs,
} from './proposeAction.js';
import type { ToolContext, ToolDefinition, ToolResult } from './registry.js';

/** The action the confirmed writes run with: an uuid, as the store gives them. */
const ACTION_ID = '0f8e6c1a-2b3c-4d5e-8f90-1a2b3c4d5e6f';
const OTHER_ACTION_ID = '1a2b3c4d-5e6f-4a0b-8c1d-2e3f4a5b6c7d';

const MENUISERIE = { name: 'Menuiserie Exemple', address: 'devis@menuiserie.exemple.test' };
const ASSOCIE = { name: 'Associé, Menuiserie', address: 'associe@menuiserie.exemple.test' };
const CLAIRE = { name: 'Claire', address: 'claire@exemple.test' };
const SYNDIC = { name: 'Syndic Exemple', address: 'contact@syndic.exemple.test' };

/** The addresses that would delete a mail for good, or empty the trash: none may ever be asked. */
const DELETIONS = /\/(batchDelete|emptyTrash)$/;

/** A header of a raw mail, unfolded, its encoded words decoded (UTF-8, B). */
function header(raw: string, name: string): string | undefined {
  const head = raw.split('\r\n\r\n')[0] ?? '';
  const line = head
    .replace(/\r\n[ \t]/g, ' ')
    .split('\r\n')
    .find((candidate) => candidate.toLowerCase().startsWith(`${name.toLowerCase()}:`));
  return line
    ?.slice(name.length + 1)
    .trim()
    .replace(/\?= =\?/g, '?==?')
    .replace(/=\?UTF-8\?B\?([^?]*)\?=/g, (_word, data: string) =>
      Buffer.from(data, 'base64').toString('utf8'),
    );
}

/** The text of a raw mail: base64 in UTF-8. */
function body(raw: string): string {
  const text = raw.split('\r\n\r\n').slice(1).join('');
  return Buffer.from(text.replace(/\r\n/g, ''), 'base64').toString('utf8').replace(/\r\n/g, '\n');
}

describe('the writes of Gmail', () => {
  let fake: FakeGoogle;
  let gmail: GmailClient;
  let draft: ToolDefinition;
  let send: ToolDefinition;
  let organize: ToolDefinition;
  /** The base the account is kept for: a connection holding the right of Gmail. */
  let db: Db;
  let clock: number;

  /** The tools on a client of the fake Gmail, possibly changed by `wrap`. */
  function toolsOn(client: GmailClient, appConnect?: boolean) {
    const [draftTool, sendTool, organizeTool] = createGmailWriteTools({
      gmail: client,
      account: createGmailAccount(client),
      timeZone: 'Europe/Paris',
      recheckDelayMs: 1,
      ...(appConnect === undefined ? {} : { appConnect }),
    });
    if (draftTool === undefined || sendTool === undefined || organizeTool === undefined) {
      throw new Error('Three tools expected.');
    }
    return { draftTool, sendTool, organizeTool };
  }

  beforeEach(async () => {
    fake = await startFakeGoogle();
    clock = 1_000;
    db = createDb(':memory:', { migrationsFolder, now: () => clock });
    db.googleConnection.save({ refreshToken: 'jeton', scope: GMAIL_SCOPE });
    const access: GoogleAccess = {
      accessToken: () => Promise.resolve(fake.issueAccessToken()),
      forget: () => undefined,
    };
    const extractor: Extractor = {
      extractArticle: (html) =>
        Promise.resolve({ title: '', text: html.replace(/<[^>]*>/g, ' '), truncated: false }),
    };
    gmail = createGmailClient({
      access,
      http: createGoogleHttp(),
      extractor,
      apiUrl: fake.gmailApiUrl,
    });
    ({ draftTool: draft, sendTool: send, organizeTool: organize } = toolsOn(gmail));
  });
  afterEach(async () => {
    db.close();
    await fake.close();
  });

  const gmailRequests = () =>
    fake.requests.filter((request) => request.url.pathname.startsWith('/gmail/'));

  /** The card and the arguments the model's call proposes: the server arguments collected. */
  async function propose(
    tool: ToolDefinition,
    modelArgs: object,
    overrides: Partial<ToolContext> = {},
  ): Promise<{ args: unknown; proposal: ReturnType<typeof actionProposalSchema.parse> }> {
    return reviewProposal(tool, modelArgs as ActionArgs, toolContext({ db, ...overrides }));
  }

  /** The card of `mail` alone. */
  async function cardOf(tool: ToolDefinition, modelArgs: object): Promise<MailCard | undefined> {
    return (await propose(tool, modelArgs)).proposal.mail;
  }

  /** Runs the action confirmed, on its arguments as saved. */
  function confirm(
    tool: ToolDefinition,
    args: unknown,
    actionId: string = ACTION_ID,
  ): Promise<ToolResult> {
    return tool.execute(
      tool.parameters.parse(savedArgs(tool, args)),
      toolContext({ db, actionId }),
    );
  }

  /** What the fake Gmail kept as sent by Murphy, for the action. */
  const sentFor = (actionId: string) =>
    fake.gmail.mails.filter(
      (mail) => mail.murphyAction === actionId && mail.labelIds.includes('SENT'),
    );

  /** Clock of the mails added by the tests: each one newer than the one before. */
  let added = Date.parse('2026-12-20T10:00:00Z');
  const later = () => new Date((added += 60_000));

  /** A mail an earlier attempt of the action wrote, its answer lost. */
  function markedEarlier(fields: { threadId?: string; labelIds: string[] }) {
    return fake.gmail.receive({
      from: FAKE_GMAIL_ACCOUNT,
      to: CLAIRE.address,
      subject: 'Écrit par un essai précédent',
      murphyAction: ACTION_ID,
      receivedAt: later(),
      ...fields,
    });
  }

  /** Mails the owner sent since, each newer than the last. */
  function sendMany(count: number): void {
    for (let index = 0; index < count; index += 1) {
      fake.gmail.receive({
        from: FAKE_GMAIL_ACCOUNT,
        to: CLAIRE.address,
        subject: `Envoyé ${String(index)}`,
        labelIds: ['SENT'],
        receivedAt: later(),
      });
    }
  }

  it('names the three tools, all writes that propose a card', () => {
    expect([draft, send, organize].map(({ name, kind }) => [name, kind])).toEqual([
      [GMAIL_DRAFT_TOOL_NAME, 'write'],
      [GMAIL_SEND_TOOL_NAME, 'write'],
      [GMAIL_ORGANIZE_TOOL_NAME, 'write'],
    ]);
    // Their results carry the address of the account: for the app alone.
    for (const tool of [draft, send, organize]) expect(tool.urlForAppOnly).toBe(true);
  });

  describe('gmail_send, its card', () => {
    it('shows a new mail as it will go: recipients, subject, the whole text', async () => {
      const { proposal } = await propose(send, {
        to: [SYNDIC],
        cc: [CLAIRE],
        subject: 'Assemblée générale du 12 janvier',
        body: 'Bonjour,\nJe ne pourrai pas venir.\nBien cordialement',
      });
      expect(actionProposalSchema.parse(proposal)).toEqual(proposal);
      expect(proposal.title).toBe('Envoyer un mail');
      expect(proposal.mail).toEqual({
        kind: 'send',
        to: [SYNDIC],
        cc: [CLAIRE],
        subject: 'Assemblée générale du 12 janvier',
        body: 'Bonjour,\nJe ne pourrai pas venir.\nBien cordialement',
      });
      expect(proposal.detail).toBe(
        [
          'À : Syndic Exemple <contact@syndic.exemple.test>',
          'Cc : Claire <claire@exemple.test>',
          'Objet : Assemblée générale du 12 janvier',
          '',
          'Bonjour,\nJe ne pourrai pas venir.\nBien cordialement',
          '',
          'Le mail part tout de suite et ne pourra pas être rappelé.',
        ].join('\n'),
      );
    });

    it('answers in the thread, to the sender alone by default', async () => {
      const { proposal } = await propose(send, {
        body: 'J’accepte votre devis.',
        replyTo: { messageId: 'm-devis-1' },
      });
      expect(proposal.title).toBe('Répondre à un mail');
      expect(proposal.mail).toEqual({
        kind: 'send',
        to: [MENUISERIE],
        cc: [],
        subject: 'Re: Devis cuisine – réf. 2026-118',
        body: 'J’accepte votre devis.',
        thread: { subject: 'Devis cuisine – réf. 2026-118', count: 2 },
      });
      expect(proposal.detail.split('\n')[0]).toBe(
        'Dans le fil « Devis cuisine – réf. 2026-118 » · 2 mails',
      );
      // Reading the thread to propose changed nothing in it.
      for (const request of gmailRequests()) expect(request.method).toBe('GET');
    });

    it('shows a sender and a thread whose words hide characters, cleaned (#441)', async () => {
      fake.gmail.receive({
        id: 'm-cache',
        from: 'Banque\u200b Exemple <banque@exemple.test>',
        subject: 'Votre\u2028relevé\u200b',
        receivedAt: later(),
      });
      const card = await cardOf(send, { body: 'Merci.', replyTo: { messageId: 'm-cache' } });
      expect(card).toMatchObject({
        to: [{ name: 'Banque Exemple', address: 'banque@exemple.test' }],
        thread: { subject: 'Votre relevé', count: 1 },
      });
    });

    it('refuses a name the model writes with a hidden character', () => {
      expect(
        send.parameters.safeParse({
          to: [{ name: 'Clai\u200bre', address: CLAIRE.address }],
          subject: 'Objet',
          body: 'Texte',
        }).success,
      ).toBe(false);
    });

    it('answers to everyone of the mail on demand, the owner left out', async () => {
      const card = await cardOf(send, {
        body: 'Merci à vous deux.',
        replyTo: { messageId: 'm-devis-1', all: true },
      });
      expect(card).toMatchObject({ to: [MENUISERIE], cc: [ASSOCIE] });
    });

    it('answers where the mail asks for answers (Reply-To)', async () => {
      const card = await cardOf(send, { body: 'Merci.', replyTo: { messageId: 'm-releve' } });
      expect(card).toMatchObject({
        to: [{ name: 'Ne pas répondre', address: 'noreply@banque.exemple.test' }],
        subject: 'Re: Votre relevé de décembre',
      });
    });

    it('answers a mail of the owner to the people it went to', async () => {
      const card = await cardOf(send, {
        body: 'Une précision.',
        replyTo: { messageId: 'm-devis-2' },
      });
      expect(card).toMatchObject({
        to: [MENUISERIE],
        subject: 'Re: Devis cuisine – réf. 2026-118',
      });
    });

    it('adds the people the owner named, once each', async () => {
      const card = await cardOf(send, {
        to: [{ address: 'devis@menuiserie.exemple.test' }],
        cc: [CLAIRE],
        body: 'Claire passera voir la pose.',
        replyTo: { messageId: 'm-devis-1' },
      });
      expect(card).toMatchObject({ to: [MENUISERIE], cc: [CLAIRE] });
    });

    it('cuts the subject of a mail answered too long for a header, « Re: » kept', async () => {
      const long = `Relance ${'très '.repeat(300)}longue`;
      const mail = fake.gmail.receive({ from: 'Claire <claire@exemple.test>', subject: long });
      const { args, proposal } = await propose(send, {
        body: 'Bien reçu.',
        replyTo: { messageId: mail.id },
      });
      const subject = proposal.mail?.kind === 'send' ? proposal.mail.subject : '';
      expect(subject.startsWith('Re: Relance très')).toBe(true);
      expect(subject.endsWith('…')).toBe(true);
      expect(subject.length).toBeLessThanOrEqual(MAX_OUTGOING_SUBJECT_LENGTH);
      expect(await confirm(send, args)).toMatchObject({ ok: true });
      expect(header(fake.gmail.written.at(-1) ?? '', 'Subject')).toBe(subject);
    });

    it('keeps the subject of the thread in a reply, whatever the model writes', async () => {
      const card = await cardOf(send, {
        subject: 'Autre chose',
        body: 'Merci.',
        replyTo: { messageId: 'm-diner' },
      });
      expect(card).toMatchObject({ subject: 'Re: Dîner samedi ?' });
    });

    it.each([
      ['a new mail without a recipient', { subject: 'Objet', body: 'Texte.' }],
      ['a new mail without a subject', { to: [CLAIRE], body: 'Texte.' }],
      [
        'a name that would break the headers',
        {
          to: [{ name: 'Claire\nBcc: x@exemple.test', address: 'claire@exemple.test' }],
          subject: 'Objet',
          body: 'Texte.',
        },
      ],
    ])('refuses %s, telling the model', async (_name, modelArgs) => {
      await expect(propose(send, modelArgs)).rejects.toBeInstanceOf(ProposalRefusal);
    });

    it('refuses an address that is not one, in its arguments', () => {
      const parsed = send.parameters.safeParse({
        to: [{ address: 'claire' }],
        subject: 'Objet',
        body: 'Texte.',
      });
      expect(parsed.success).toBe(false);
    });

    it('says when the mail answered is no longer there', async () => {
      await expect(
        propose(send, { body: 'Merci.', replyTo: { messageId: 'm-disparu' } }),
      ).rejects.toBeInstanceOf(ProposalGone);
    });

    it('says when Gmail cannot be reached, or the access was withdrawn', async () => {
      fake.failures.push('error');
      await expect(
        propose(send, { to: [CLAIRE], subject: 'Objet', body: 'Texte.' }),
      ).rejects.toBeInstanceOf(ProposalUnavailable);
      fake.failures.push('insufficient-permissions');
      const refused = propose(send, { to: [CLAIRE], subject: 'Objet', body: 'Texte.' });
      await expect(refused).rejects.toBeInstanceOf(ProposalUnavailable);
      await expect(refused).rejects.toMatchObject({
        forOwner: 'Murphy n’a plus accès à Gmail : refais la connexion Google depuis le PC.',
      });
    });

    it('sends the owner to Réglages › Google once the app can connect Google (#570)', async () => {
      const { sendTool } = toolsOn(gmail, true);
      fake.failures.push('insufficient-permissions');
      const refused = propose(sendTool, { to: [CLAIRE], subject: 'Objet', body: 'Texte.' });
      await expect(refused).rejects.toMatchObject({
        forModel: expect.stringContaining('Réglages › Google') as unknown,
        forOwner: 'Murphy n’a plus accès à Gmail : reconnecte Google dans Réglages › Google.',
      });
    });

    it('refuses an edit that names another mail to answer than the one read', async () => {
      const { args } = await propose(send, { body: 'Merci.', replyTo: { messageId: 'm-diner' } });
      const edited = { ...(args as object), replyTo: { messageId: 'm-devis-1' } };
      await expect(
        send.proposal?.(send.parameters.parse(edited), toolContext()),
      ).rejects.toBeInstanceOf(ProposalRefusal);
    });
  });

  describe('gmail_send, confirmed', () => {
    it('sends exactly the card, in its thread, marked with the action', async () => {
      const { args } = await propose(send, {
        cc: [CLAIRE],
        body: 'J’accepte votre devis.\nQuand pouvez-vous poser ?',
        replyTo: { messageId: 'm-devis-1' },
      });
      const result = await confirm(send, args);
      const [sent] = sentFor(ACTION_ID);
      expect(sent?.threadId).toBe('t-devis');
      expect(result).toEqual({
        ok: true,
        value: { label: 'Envoyé', url: gmailThreadLink(FAKE_GMAIL_ACCOUNT, 't-devis') },
      });
      const raw = fake.gmail.written.at(-1) ?? '';
      expect(header(raw, 'To')).toBe('"Menuiserie Exemple" <devis@menuiserie.exemple.test>');
      expect(header(raw, 'Cc')).toBe('"Claire" <claire@exemple.test>');
      expect(header(raw, 'Subject')).toBe('Re: Devis cuisine – réf. 2026-118');
      expect(header(raw, 'In-Reply-To')).toBe('<devis-1@menuiserie.exemple.test>');
      expect(header(raw, 'References')).toBe('<devis-1@menuiserie.exemple.test>');
      expect(header(raw, 'X-Murphy-Action')).toBe(ACTION_ID);
      expect(body(raw)).toBe('J’accepte votre devis.\nQuand pouvez-vous poser ?');
      // Nothing deleted, ever.
      for (const request of gmailRequests()) {
        expect(request.method).not.toBe('DELETE');
        expect(request.url.pathname).not.toMatch(DELETIONS);
      }
    });

    it('sends nothing when the mail of the action is already among those sent', async () => {
      const { args } = await propose(send, { to: [CLAIRE], subject: 'Coucou', body: 'Texte.' });
      expect(await confirm(send, args)).toMatchObject({ ok: true });
      const written = fake.gmail.written.length;
      expect(await confirm(send, args)).toMatchObject({ ok: true, value: { label: 'Envoyé' } });
      expect(fake.gmail.written).toHaveLength(written);
      expect(sentFor(ACTION_ID)).toHaveLength(1);
    });

    it('finds a mail sent whose answer was lost: done, and never sent twice', async () => {
      const { args } = await propose(send, {
        to: [CLAIRE],
        subject: `Une ${FAKE_GMAIL_OUTAGE_WORD} de courant`,
        body: 'Texte.',
      });
      expect(await confirm(send, args)).toMatchObject({ ok: true, value: { label: 'Envoyé' } });
      expect(sentFor(ACTION_ID)).toHaveLength(1);
      expect(await confirm(send, args)).toMatchObject({ ok: true });
      expect(sentFor(ACTION_ID)).toHaveLength(1);
    });

    it('fails as an outage when nothing went out, then sends once at the retry', async () => {
      let broken = true;
      const failing: GmailClient = {
        ...gmail,
        send: (raw, threadId, signal) => {
          if (!broken) return gmail.send(raw, threadId, signal);
          broken = false;
          return Promise.reject(new GoogleError('unavailable', 503));
        },
      };
      const { sendTool } = toolsOn(failing);
      const { args } = await propose(sendTool, { to: [CLAIRE], subject: 'Coucou', body: 'Texte.' });
      expect(await confirm(sendTool, args)).toEqual({
        ok: false,
        error: expect.any(String) as unknown,
        outage: true,
        failure: 'outage',
      });
      expect(sentFor(ACTION_ID)).toHaveLength(0);
      expect(await confirm(sendTool, args)).toMatchObject({ ok: true });
      expect(sentFor(ACTION_ID)).toHaveLength(1);
    });

    it.each([
      [
        'the limit of the day',
        { subject: `Relance ${FAKE_GMAIL_LIMIT_WORD}`, to: [CLAIRE] },
        'sending_limit',
      ],
      [
        'an address',
        { subject: 'Coucou', to: [{ address: `x@${FAKE_GMAIL_REFUSED_DOMAIN}` }] },
        'address',
      ],
    ] as const)('fails refused for good on %s, nothing sent', async (_name, fields, refusal) => {
      const { args } = await propose(send, { body: 'Texte.', ...fields });
      const result = await confirm(send, args);
      expect(result).toEqual({
        ok: false,
        error: expect.any(String) as unknown,
        failure: 'refused',
        refusal,
      });
      expect(sentFor(ACTION_ID)).toHaveLength(0);
    });

    it.each([
      ['disconnected', 'disconnected'],
      ['notFound', 'gone'],
    ] as const)('fails %s as %s', async (reason, failure) => {
      const failing: GmailClient = {
        ...gmail,
        send: () => Promise.reject(new GoogleError(reason, reason === 'notFound' ? 404 : 403)),
      };
      const { sendTool } = toolsOn(failing);
      const { args } = await propose(sendTool, { to: [CLAIRE], subject: 'Coucou', body: 'Texte.' });
      expect(await confirm(sendTool, args)).toMatchObject({ ok: false, failure });
    });

    it('sends the owner to Réglages › Google when the access went before the run (#570)', async () => {
      const failing: GmailClient = {
        ...gmail,
        send: () => Promise.reject(new GoogleError('disconnected', 403)),
      };
      const { sendTool } = toolsOn(failing, true);
      const { args } = await propose(sendTool, { to: [CLAIRE], subject: 'Coucou', body: 'Texte.' });
      expect(await confirm(sendTool, args)).toMatchObject({
        ok: false,
        failure: 'disconnected',
        error: expect.stringContaining('Réglages › Google') as unknown,
      });
    });

    it('finds the reply of an earlier attempt in its thread, however many mails went since', async () => {
      const { args } = await propose(send, { body: 'Merci.', replyTo: { messageId: 'm-diner' } });
      markedEarlier({ threadId: 't-diner', labelIds: ['SENT'] });
      sendMany(120);
      const written = fake.gmail.written.length;
      expect(await confirm(send, args)).toEqual({
        ok: true,
        value: { label: 'Envoyé', url: gmailThreadLink(FAKE_GMAIL_ACCOUNT, 't-diner') },
      });
      expect(fake.gmail.written).toHaveLength(written);
    });

    it('finds a new mail of an earlier attempt among the last hundred sent', async () => {
      const { args } = await propose(send, { to: [CLAIRE], subject: 'Coucou', body: 'Texte.' });
      const earlier = markedEarlier({ labelIds: ['SENT'] });
      sendMany(60);
      const written = fake.gmail.written.length;
      expect(await confirm(send, args)).toMatchObject({
        ok: true,
        value: { url: gmailThreadLink(FAKE_GMAIL_ACCOUNT, earlier.threadId) },
      });
      expect(fake.gmail.written).toHaveLength(written);
    });

    it.each(['send', 'draft'] as const)(
      'writes nothing (%s) once the account connected is no longer the one of the card',
      async (kind) => {
        const tool = kind === 'send' ? send : draft;
        const { args } = await propose(tool, { to: [CLAIRE], subject: 'Coucou', body: 'Texte.' });
        // Another account takes a new connection.
        fake.gmail.account = 'autre-compte@exemple.test';
        clock += 1_000;
        db.googleConnection.save({ refreshToken: 'autre-jeton', scope: GMAIL_SCOPE });
        const result = await confirm(tool, args);
        expect(result).toEqual({
          ok: false,
          error: expect.stringContaining('another Google account') as unknown,
          failure: 'changed',
        });
        expect(fake.gmail.written).toHaveLength(0);
        expect(fake.gmail.drafts).toHaveLength(0);
      },
    );

    it('reads the account once for the cards and their runs of one connection', async () => {
      const first = await propose(send, { to: [CLAIRE], subject: 'Coucou', body: 'Texte.' });
      const second = await propose(draft, { to: [CLAIRE], subject: 'Re', body: 'Texte.' });
      await confirm(send, first.args);
      await confirm(draft, second.args, OTHER_ACTION_ID);
      expect(gmailRequests().filter(({ url }) => url.pathname.endsWith('/profile'))).toHaveLength(
        1,
      );
    });

    it('never runs without its action', async () => {
      const { args } = await propose(send, { to: [CLAIRE], subject: 'Coucou', body: 'Texte.' });
      const result = await send.execute(send.parameters.parse(args), toolContext());
      expect(result.ok).toBe(false);
      expect(fake.gmail.written).toHaveLength(0);
    });
  });

  describe('gmail_draft', () => {
    it('shows the draft, and says nothing is sent', async () => {
      const { proposal } = await propose(draft, {
        body: 'Coucou Claire,\nSamedi c’est parfait.',
        replyTo: { messageId: 'm-diner' },
      });
      expect(proposal.title).toBe('Nouveau brouillon dans Gmail');
      expect(proposal.mail).toEqual({
        kind: 'draft',
        to: [CLAIRE],
        cc: [],
        subject: 'Re: Dîner samedi ?',
        body: 'Coucou Claire,\nSamedi c’est parfait.',
        thread: { subject: 'Dîner samedi ?', count: 1 },
      });
      expect(proposal.detail.split('\n')[0]).toBe('Réponse dans le fil « Dîner samedi ? »');
      expect(proposal.detail.split('\n').at(-1)).toBe(
        'Rien n’est envoyé : le brouillon attend dans Gmail.',
      );
    });

    it('keeps it in Gmail, in its thread, once whatever the attempts', async () => {
      const { args } = await propose(draft, {
        body: 'Samedi c’est parfait.',
        replyTo: { messageId: 'm-diner' },
      });
      const done = {
        ok: true,
        value: {
          label: 'Brouillon enregistré dans Gmail',
          url: gmailDraftsLink(FAKE_GMAIL_ACCOUNT),
        },
      };
      expect(await confirm(draft, args)).toEqual(done);
      expect(await confirm(draft, args)).toEqual(done);
      expect(fake.gmail.drafts).toHaveLength(1);
      const kept = fake.gmail.mails.find((mail) => mail.murphyAction === ACTION_ID);
      expect(kept).toMatchObject({ threadId: 't-diner', labelIds: ['DRAFT'] });
      // Nothing sent.
      expect(sentFor(ACTION_ID)).toHaveLength(0);
    });

    it('finds the draft of an earlier attempt among the last hundred', async () => {
      const { args } = await propose(draft, { to: [CLAIRE], subject: 'Coucou', body: 'Texte.' });
      const earlier = markedEarlier({ labelIds: ['DRAFT'] });
      fake.gmail.drafts.push({ id: 'r-plus-ancien', messageId: earlier.id });
      for (let index = 0; index < 60; index += 1) {
        const other = fake.gmail.receive({
          from: FAKE_GMAIL_ACCOUNT,
          subject: `Brouillon ${String(index)}`,
          labelIds: ['DRAFT'],
        });
        fake.gmail.drafts.push({ id: `r-autre-${String(index)}`, messageId: other.id });
      }
      expect(await confirm(draft, args)).toMatchObject({ ok: true });
      expect(fake.gmail.drafts).toHaveLength(61);
    });

    it('keeps no new draft when the owner sent it from Gmail meanwhile', async () => {
      const { args } = await propose(draft, { to: [CLAIRE], subject: 'Coucou', body: 'Texte.' });
      await confirm(
        send,
        (await propose(send, { to: [CLAIRE], subject: 'Coucou', body: 'Texte.' })).args,
      );
      expect(await confirm(draft, args)).toMatchObject({ ok: true });
      expect(fake.gmail.drafts).toHaveLength(0);
    });
  });

  describe('gmail_organize', () => {
    it('archives the mails of the card, and lists them', async () => {
      const ids = ['m-sorties', 'm-diner', 'm-releve'];
      const { proposal, args } = await propose(organize, { action: 'archive', messageIds: ids });
      expect(proposal.title).toBe('Archiver 3 mails');
      expect(proposal.mail).toEqual({
        kind: 'organize',
        action: 'archive',
        mails: [
          {
            from: 'Rando Exemple',
            date: '2026-12-19T10:00:00.000Z',
            subject: 'Les sorties de janvier',
          },
          { from: 'Claire', date: '2026-12-20T08:42:00.000Z', subject: 'Dîner samedi ?' },
          {
            from: 'Banque Exemple',
            date: '2026-12-20T07:05:00.000Z',
            subject: 'Votre relevé de décembre',
          },
        ],
      });
      expect(proposal.detail).toBe(
        [
          'Rando Exemple · 19 décembre · Les sorties de janvier',
          'Claire · 20 décembre · Dîner samedi ?',
          'Banque Exemple · 20 décembre · Votre relevé de décembre',
        ].join('\n'),
      );
      expect(await confirm(organize, args)).toEqual({
        ok: true,
        value: { label: 'Archivés · 3 mails' },
      });
      for (const id of ids) {
        expect(fake.gmail.mails.find((mail) => mail.id === id)?.labelIds).not.toContain('INBOX');
      }
      // One change for all of them.
      expect(gmailRequests().filter(({ method }) => method === 'POST')).toHaveLength(1);
    });

    it('lists mails whose sender and subject hide characters, cleaned (#441)', async () => {
      fake.gmail.receive({
        id: 'm-cache',
        from: '"\u200b" <promo@exemple.test>',
        subject: 'Pro\u200bmo\u2028du jour',
        receivedAt: new Date('2026-12-19T10:00:00Z'),
      });
      const card = await cardOf(organize, { action: 'archive', messageIds: ['m-cache'] });
      expect(card).toEqual({
        kind: 'organize',
        action: 'archive',
        mails: [
          {
            from: 'promo@exemple.test',
            date: '2026-12-19T10:00:00.000Z',
            subject: 'Promo du jour',
          },
        ],
      });
    });

    it('marks the mails as read', async () => {
      const { proposal, args } = await propose(organize, {
        action: 'read',
        messageIds: ['m-diner'],
      });
      expect(proposal.title).toBe('Marquer 1 mail comme lu');
      expect(await confirm(organize, args)).toMatchObject({
        value: { label: 'Marqué comme lu · 1 mail' },
      });
      expect(fake.gmail.mails.find((mail) => mail.id === 'm-diner')?.labelIds).not.toContain(
        'UNREAD',
      );
    });

    it('adds a label that exists', async () => {
      const { proposal, args } = await propose(organize, {
        action: 'label',
        label: 'factures',
        messageIds: ['m-releve', 'm-attestation'],
      });
      expect(proposal.title).toBe('Ajouter le libellé « Factures » à 2 mails');
      expect(proposal.mail).toMatchObject({ label: { name: 'Factures', create: false } });
      expect(await confirm(organize, args)).toMatchObject({
        value: { label: 'Libellé « Factures » ajouté · 2 mails' },
      });
      expect(fake.gmail.mails.find((mail) => mail.id === 'm-attestation')?.labelIds).toContain(
        'Label_1',
      );
    });

    it('creates a label unknown, once whatever the attempts, then adds it', async () => {
      const { proposal, args } = await propose(organize, {
        action: 'label',
        label: 'Maison',
        messageIds: ['m-devis-1', 'm-devis-2'],
      });
      expect(proposal.title).toBe('Créer le libellé « Maison » et l’ajouter à 2 mails');
      expect(proposal.mail).toMatchObject({ label: { name: 'Maison', create: true } });
      await confirm(organize, args);
      await confirm(organize, args);
      const created = fake.gmail.labels.filter(({ name }) => name === 'Maison');
      expect(created).toHaveLength(1);
      expect(fake.gmail.mails.find((mail) => mail.id === 'm-devis-1')?.labelIds).toContain(
        created[0]?.id,
      );
    });

    it('puts mails in the trash one by one, never deleting anything for good', async () => {
      const { proposal, args } = await propose(organize, {
        action: 'trash',
        messageIds: ['m-piege', 'm-sorties'],
      });
      expect(proposal.title).toBe('Mettre 2 mails à la corbeille');
      expect(proposal.detail.split('\n').at(-1)).toBe(
        'Gmail les efface pour de bon au bout de 30 jours ; d’ici là, ils restent dans la corbeille.',
      );
      expect(await confirm(organize, args)).toMatchObject({
        value: { label: 'Mis à la corbeille · 2 mails' },
      });
      for (const id of ['m-piege', 'm-sorties']) {
        expect(fake.gmail.mails.find((mail) => mail.id === id)?.labelIds).toContain('TRASH');
      }
      expect(fake.gmail.mails.map(({ id }) => id)).toContain('m-piege');
      for (const request of gmailRequests()) {
        expect(request.method).not.toBe('DELETE');
        expect(request.url.pathname).not.toMatch(DELETIONS);
      }
    });

    it('says when a label was created but the mails were not changed: half done', async () => {
      const failing: GmailClient = {
        ...gmail,
        modify: () => Promise.reject(new GoogleError('unavailable', 503)),
      };
      const { organizeTool } = toolsOn(failing);
      const created = await propose(organizeTool, {
        action: 'label',
        label: 'Maison',
        messageIds: ['m-devis-1'],
      });
      expect(await confirm(organizeTool, created.args)).toEqual({
        ok: false,
        error: expect.any(String) as unknown,
        outage: true,
        failure: 'outage',
        halfDone: true,
      });
      // A label already there: nothing was written before the failure.
      const existing = await propose(organizeTool, {
        action: 'label',
        label: 'Factures',
        messageIds: ['m-devis-1'],
      });
      expect(await confirm(organizeTool, existing.args, OTHER_ACTION_ID)).not.toHaveProperty(
        'halfDone',
      );
    });

    it('says when a trash stopped half way: confirming again finishes it', async () => {
      let calls = 0;
      const failing: GmailClient = {
        ...gmail,
        trash: (id, signal) => {
          calls += 1;
          return calls === 2
            ? Promise.reject(new GoogleError('unavailable', 503))
            : gmail.trash(id, signal);
        },
      };
      const { organizeTool } = toolsOn(failing);
      const { args } = await propose(organizeTool, {
        action: 'trash',
        messageIds: ['m-piege', 'm-sorties'],
      });
      expect(await confirm(organizeTool, args)).toMatchObject({
        ok: false,
        failure: 'outage',
        halfDone: true,
      });
      expect(await confirm(organizeTool, args)).toMatchObject({ ok: true });
    });

    it('says when a mail is no longer there', async () => {
      await expect(
        propose(organize, { action: 'archive', messageIds: ['m-diner', 'm-disparu'] }),
      ).rejects.toBeInstanceOf(ProposalGone);
    });

    it.each([
      ['a label without its name', { action: 'label', messageIds: ['m-diner'] }],
      [
        'a label name on another tidying',
        { action: 'archive', label: 'Maison', messageIds: ['m-diner'] },
      ],
      ['the same mail twice', { action: 'archive', messageIds: ['m-diner', 'm-diner'] }],
      ['no mail', { action: 'archive', messageIds: [] }],
      ['a deletion for good', { action: 'delete', messageIds: ['m-diner'] }],
    ])('refuses %s', (_name, modelArgs) => {
      expect(organize.parameters.safeParse(modelArgs).success).toBe(false);
    });

    it('proposes one card per tidying in a reply: the mails go together', async () => {
      const earlier: Action = {
        id: OTHER_ACTION_ID,
        tool: GMAIL_ORGANIZE_TOOL_NAME,
        state: 'pending',
        proposal: { title: 'Archiver 1 mail', detail: 'Claire' },
        args: { action: 'archive', messageIds: ['m-diner'] },
      };
      const context = { actions: { ...toolContext().actions, proposedSoFar: () => [earlier] } };
      await expect(
        propose(organize, { action: 'archive', messageIds: ['m-sorties'] }, context),
      ).rejects.toBeInstanceOf(ProposalRefusal);
      // Another tidying is another card, and so is another label.
      const labelled = {
        actions: {
          ...toolContext().actions,
          proposedSoFar: () => [
            { ...earlier, args: { action: 'label', label: 'Maison', messageIds: ['m-diner'] } },
          ],
        },
      };
      await expect(
        propose(
          organize,
          { action: 'label', label: 'maison', messageIds: ['m-sorties'] },
          labelled,
        ),
      ).rejects.toBeInstanceOf(ProposalRefusal);
      await expect(
        propose(
          organize,
          { action: 'label', label: 'Factures', messageIds: ['m-sorties'] },
          labelled,
        ),
      ).resolves.toMatchObject({ proposal: { title: 'Ajouter le libellé « Factures » à 1 mail' } });
      await expect(
        propose(organize, { action: 'read', messageIds: ['m-sorties'] }, context),
      ).resolves.toMatchObject({ proposal: { title: 'Marquer 1 mail comme lu' } });
    });
  });
});
