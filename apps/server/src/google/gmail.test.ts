import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  FAKE_GMAIL_ACCOUNT,
  FAKE_GMAIL_LIMIT_WORD,
  FAKE_GMAIL_OUTAGE_WORD,
  FAKE_GMAIL_REFUSED_DOMAIN,
} from '../../test/fakeGmail.js';
import { startFakeGoogle, type FakeGoogle } from '../../test/fakeGoogle.js';
import { startLocalHttpServer, type LocalHttpServer } from '../../test/httpServer.js';
import { manualTimers } from '../../test/timers.js';
import type { Extractor } from '../web/extraction.js';
import type { GoogleAccess } from './access.js';
import {
  createGmailClient,
  gmailDraftsLink,
  gmailThreadLink,
  MAX_ATTACHMENT_RESPONSE_BYTES,
  MAX_MAIL_TEXT,
  MAX_THREAD_TEXT,
  type GmailClient,
} from './gmail.js';
import { createGoogleHttp, GOOGLE_TIMEOUT_MS, GoogleError } from './http.js';
import { mailRaw } from './mailMessage.js';

const ACTION = '0f8e6c1a-2b3c-4d5e-8f90-1a2b3c4d5e6f';

/** The addresses of the requests that would change a mail: none may come from a read. */
const WRITES = /\/(batchModify|modify|trash|untrash|send|batchDelete)$|\/labels$|\/drafts$/;

/** The text of an error, every own property included: what could ever reach a log. */
function everything(error: unknown): string {
  return JSON.stringify(error, Object.getOwnPropertyNames(error));
}

describe('the Gmail client', () => {
  let fake: FakeGoogle;
  let client: GmailClient;
  let forgotten: string[];
  let extracted: string[];
  let extractor: Extractor;
  const signal = new AbortController().signal;

  beforeEach(async () => {
    fake = await startFakeGoogle();
    forgotten = [];
    extracted = [];
    // A new access token at each call: the fake Google knows them all.
    const access: GoogleAccess = {
      accessToken: () => Promise.resolve(fake.issueAccessToken()),
      forget: (token) => void forgotten.push(token),
    };
    // The page extractor of the sandbox, faked: the text of the paragraphs.
    extractor = {
      extractArticle: (html) => {
        extracted.push(html);
        const text = [...html.matchAll(/<p>(.*?)<\/p>/g)].map((match) => match[1]).join('\n');
        return Promise.resolve(text === '' ? null : { title: '', text, truncated: false });
      },
    };
    client = createGmailClient({
      access,
      http: createGoogleHttp(),
      extractor,
      apiUrl: fake.gmailApiUrl,
    });
  });
  afterEach(() => fake.close());

  const gmailRequests = () =>
    fake.requests.filter((request) => request.url.pathname.startsWith('/gmail/'));

  /** No request of the reads changed a mail, nor deleted anything. */
  function expectNoWrite(): void {
    for (const request of gmailRequests()) {
      expect(request.method).toBe('GET');
      expect(request.url.pathname).not.toMatch(WRITES);
    }
  }

  it('reads the profile: the address of the account and its history id', async () => {
    await expect(client.profile(signal)).resolves.toEqual({
      emailAddress: FAKE_GMAIL_ACCOUNT,
      historyId: '1000',
    });
    const [request] = gmailRequests();
    expect(request?.url.pathname).toBe('/gmail/v1/users/me/profile');
    expect(request?.headers.authorization).toBe(`Bearer ${fake.accessTokens[0] ?? ''}`);
  });

  describe('search', () => {
    it('lists the mails of a query, newest first, each read in metadata', async () => {
      const mails = await client.search('is:unread', 10, signal);
      expect(mails.map(({ id }) => id)).toEqual(['m-diner', 'm-releve', 'm-sorties', 'm-piege']);
      expect(mails[1]).toEqual({
        id: 'm-releve',
        threadId: 't-releve',
        from: { name: 'Banque Exemple', address: 'info@banque.exemple.test' },
        to: [{ address: FAKE_GMAIL_ACCOUNT }],
        cc: [],
        subject: 'Votre relevé de décembre',
        date: '2026-12-20T07:05:00.000Z',
        snippet: 'Banque Exemple Votre relevé de décembre est disponible dans votre espace.',
        unread: true,
        hasAttachment: false,
        labelIds: ['INBOX', 'UNREAD', 'Label_1'],
      });
      const [list, ...reads] = gmailRequests();
      expect(list?.url.pathname).toBe('/gmail/v1/users/me/messages');
      expect(list?.url.searchParams.get('q')).toBe('is:unread');
      expect(list?.url.searchParams.get('maxResults')).toBe('10');
      expect(reads).toHaveLength(4);
      for (const read of reads) {
        expect(read.url.searchParams.get('format')).toBe('metadata');
        expect(read.url.searchParams.getAll('metadataHeaders')).toEqual([
          'From',
          'To',
          'Cc',
          'Subject',
          'Date',
        ]);
      }
      expectNoWrite();
    });

    it('gives the people, the attachment and the snippet as Gmail holds them, decoded', async () => {
      fake.gmail.receive({
        id: 'm-guillemets',
        from: '=?UTF-8?B?w4lsb2RpZQ==?= <elodie@exemple.test>',
        subject: 'Le "devis" & l\'acompte',
        text: "Rendez-vous à 9 h & demi, d'accord ?",
        receivedAt: new Date('2026-12-21T08:00:00Z'),
      });
      const [elodie] = await client.search('devis', 20, signal);
      expect(elodie).toMatchObject({
        id: 'm-guillemets',
        from: { name: 'Élodie', address: 'elodie@exemple.test' },
        subject: 'Le "devis" & l\'acompte',
        snippet: "Rendez-vous à 9 h & demi, d'accord ?",
      });
      const devis = (await client.search('from:menuiserie', 20, signal)).find(
        ({ id }) => id === 'm-devis-1',
      );
      expect(devis).toMatchObject({
        from: { name: 'Menuiserie Exemple', address: 'devis@menuiserie.exemple.test' },
        cc: [{ name: 'Associé, Menuiserie', address: 'associe@menuiserie.exemple.test' }],
        unread: false,
        hasAttachment: true,
      });
    });

    it('asks for 20 mails at most, and one at least', async () => {
      await client.search('', 50, signal);
      await client.search('', 0, signal);
      const lists = gmailRequests().filter(
        (request) => request.url.pathname === '/gmail/v1/users/me/messages',
      );
      expect(lists.map((request) => request.url.searchParams.get('maxResults'))).toEqual([
        '20',
        '1',
      ]);
    });

    it('gives nothing when nothing answers the query', async () => {
      await expect(client.search('introuvable-xyz', 10, signal)).resolves.toEqual([]);
    });

    it('leaves aside a mail gone between the listing and its read', async () => {
      // The listing answers, then the first mail it named is no longer there (404).
      fake.failures.push(undefined, 'not-found');
      const mails = await client.search('is:unread', 10, signal);
      expect(mails.map(({ id }) => id)).toEqual(['m-releve', 'm-sorties', 'm-piege']);
    });
  });

  describe('message', () => {
    it('reads one mail in metadata', async () => {
      await expect(client.message('m-diner', signal)).resolves.toMatchObject({
        id: 'm-diner',
        threadId: 't-diner',
        from: { name: 'Claire', address: 'claire@exemple.test' },
        subject: 'Dîner samedi ?',
        unread: true,
      });
      expectNoWrite();
    });

    it('fails as not found on a mail gone', async () => {
      await expect(client.message('m-inconnu', signal)).rejects.toMatchObject({
        reason: 'notFound',
        status: 404,
      });
    });
  });

  describe('mail', () => {
    it('reads one mail in full, its text cut at the bound given, without changing it', async () => {
      const mail = await client.mail('m-devis-1', 30, signal);
      expect(mail).toMatchObject({
        id: 'm-devis-1',
        threadId: 't-devis',
        from: { name: 'Menuiserie Exemple', address: 'devis@menuiserie.exemple.test' },
        subject: 'Devis cuisine – réf. 2026-118',
        date: '2026-12-16T09:30:00.000Z',
        labelIds: ['INBOX'],
        text: 'Bonjour,\nVeuillez trouver ci-j',
        textTruncated: true,
      });
      const [request] = gmailRequests();
      expect(request?.url.pathname).toBe('/gmail/v1/users/me/messages/m-devis-1');
      expect(request?.url.searchParams.get('format')).toBe('full');
      expectNoWrite();
    });

    it('reads a mail in HTML alone through the extractor, never past 8 000 characters', async () => {
      expect((await client.mail('m-releve', MAX_MAIL_TEXT + 1, signal)).text).toBe(
        'Votre relevé de décembre est disponible dans votre espace.',
      );
      fake.gmail.receive({
        id: 'm-long',
        from: 'a@exemple.test',
        subject: 'L',
        text: 'a'.repeat(9_000),
      });
      expect((await client.mail('m-long', 10_000, signal)).text).toHaveLength(MAX_MAIL_TEXT);
    });

    it('fails as not found on a mail gone', async () => {
      await expect(client.mail('m-inconnu', 100, signal)).rejects.toMatchObject({
        reason: 'notFound',
      });
    });
  });

  describe('thread', () => {
    it('reads a thread, oldest first: people, text, attachments, headers of a reply', async () => {
      const thread = await client.thread('t-devis', signal);
      expect(thread.id).toBe('t-devis');
      expect(thread.mails.map(({ id }) => id)).toEqual(['m-devis-1', 'm-devis-2']);
      expect(thread.mails[0]).toEqual({
        id: 'm-devis-1',
        threadId: 't-devis',
        from: { name: 'Menuiserie Exemple', address: 'devis@menuiserie.exemple.test' },
        to: [{ address: FAKE_GMAIL_ACCOUNT }],
        cc: [{ name: 'Associé, Menuiserie', address: 'associe@menuiserie.exemple.test' }],
        replyTo: [],
        subject: 'Devis cuisine – réf. 2026-118',
        date: '2026-12-16T09:30:00.000Z',
        snippet: expect.any(String) as string,
        unread: false,
        hasAttachment: true,
        labelIds: ['INBOX'],
        messageIdHeader: '<devis-1@menuiserie.exemple.test>',
        references: [],
        text: 'Bonjour,\nVeuillez trouver ci-joint le devis de la cuisine, pose comprise.\nCordialement',
        textTruncated: false,
        attachments: [
          {
            attachmentId: 'pj-devis-pdf',
            filename: 'devis-cuisine.pdf',
            mimeType: 'application/pdf',
            size: 27,
          },
        ],
      });
      expect(thread.mails[1]).toMatchObject({
        references: ['<devis-1@menuiserie.exemple.test>'],
        messageIdHeader: '<reponse-1@exemple.test>',
        attachments: [],
      });
      const [request] = gmailRequests();
      expect(request?.url.pathname).toBe('/gmail/v1/users/me/threads/t-devis');
      expect(request?.url.searchParams.get('format')).toBe('full');
      expectNoWrite();
    });

    it('reads a mail in HTML alone through the extractor of the sandbox', async () => {
      const thread = await client.thread('t-releve', signal);
      expect(extracted).toHaveLength(1);
      expect(thread.mails[0]).toMatchObject({
        text: 'Votre relevé de décembre est disponible dans votre espace.',
        replyTo: [{ name: 'Ne pas répondre', address: 'noreply@banque.exemple.test' }],
      });
    });

    it('prefers the plain text when the mail holds both, never asking the extractor', async () => {
      fake.gmail.receive({
        id: 'm-double',
        threadId: 't-double',
        from: 'a@exemple.test',
        subject: 'Double',
        text: 'Le texte brut.',
        html: '<p>Le texte en HTML.</p>',
      });
      const thread = await client.thread('t-double', signal);
      expect(thread.mails[0]?.text).toBe('Le texte brut.');
      expect(extracted).toEqual([]);
    });

    it('gives an empty text when the HTML holds none, or the extractor fails', async () => {
      fake.gmail.receive({
        id: 'm-vide',
        threadId: 't-vide',
        from: 'a@exemple.test',
        subject: 'Vide',
        html: '<div></div>',
      });
      expect((await client.thread('t-vide', signal)).mails[0]?.text).toBe('');
      extractor.extractArticle = () => Promise.reject(new Error('processus tué'));
      expect((await client.thread('t-releve', signal)).mails[0]?.text).toBe('');
    });

    it('stops with the signal when the extraction is cut short', async () => {
      const controller = new AbortController();
      const reason = new Error('arrêt');
      extractor.extractArticle = () => {
        controller.abort(reason);
        return Promise.reject(reason);
      };
      await expect(client.thread('t-releve', controller.signal)).rejects.toBe(reason);
    });

    it('cuts each text at 8 000 characters and the thread at 40 000, saying so', async () => {
      expect(MAX_MAIL_TEXT).toBe(8_000);
      expect(MAX_THREAD_TEXT).toBe(40_000);
      for (let index = 0; index < 6; index += 1) {
        fake.gmail.receive({
          id: `m-long-${String(index)}`,
          threadId: 't-long',
          from: 'a@exemple.test',
          subject: 'Long',
          text: `${String(index)}${'a'.repeat(9_999)}`,
          receivedAt: new Date(Date.UTC(2026, 11, 21, index)),
        });
      }
      const { mails } = await client.thread('t-long', signal);
      expect(mails.map(({ text }) => text.length)).toEqual([8_000, 8_000, 8_000, 8_000, 8_000, 0]);
      expect(mails.every(({ textTruncated }) => textTruncated)).toBe(true);
      expect(mails[5]?.text).toBe('');
    });

    it('fails as not found on a thread gone', async () => {
      await expect(client.thread('t-inconnu', signal)).rejects.toMatchObject({
        reason: 'notFound',
      });
    });
  });

  describe('attachment', () => {
    it('downloads an attachment, its bytes decoded, under a bound and a delay of its own', async () => {
      const bytes = await client.attachment('m-devis-1', 'pj-devis-pdf', signal);
      expect(Buffer.from(bytes).toString('utf8')).toBe('%PDF-1.4 faux devis de test');
      const [request] = gmailRequests();
      expect(request?.url.pathname).toBe(
        '/gmail/v1/users/me/messages/m-devis-1/attachments/pj-devis-pdf',
      );
      // 20 MB of document, about 27 MB in base64url, with a margin.
      expect(MAX_ATTACHMENT_RESPONSE_BYTES).toBe(28 * 1024 * 1024);
      expectNoWrite();
    });

    it('refuses an attachment past 20 MB once decoded, as unreadable', async () => {
      const mail = fake.gmail.mails.find(({ id }) => id === 'm-devis-1');
      const big = mail?.attachments?.[0];
      if (big !== undefined) big.data = Buffer.alloc(20 * 1024 * 1024 + 1);
      // Gmail answered well: the size refused is Murphy's own bound, not an HTTP status.
      await expect(client.attachment('m-devis-1', 'pj-devis-pdf', signal)).rejects.toMatchObject({
        reason: 'unreadable',
        status: null,
      });
    });

    it('waits a minute for an attachment, longer than the usual delay', async () => {
      const timers = manualTimers();
      const slow = createGmailClient({
        access: {
          accessToken: () => Promise.resolve(fake.issueAccessToken()),
          forget: () => undefined,
        },
        http: createGoogleHttp({ timers }),
        extractor,
        apiUrl: fake.gmailApiUrl,
      });
      fake.failures.push('hang');
      const attempt = slow
        .attachment('m-devis-1', 'pj-devis-pdf', signal)
        .catch((caught: unknown) => caught);
      await expect.poll(() => gmailRequests().length).toBe(1);
      timers.advance(GOOGLE_TIMEOUT_MS);
      expect(timers.pending()).toBe(1);
      timers.advance(60_000 - GOOGLE_TIMEOUT_MS);
      expect(await attempt).toMatchObject({ reason: 'unavailable' });
    });
  });

  describe('history', () => {
    it('lists the mails added to the inbox since a history id, with the new one', async () => {
      const first = fake.gmail.receive({ from: 'a@exemple.test', subject: 'Un' });
      const second = fake.gmail.receive({ from: 'b@exemple.test', subject: 'Deux' });
      await expect(client.history('1000', signal)).resolves.toEqual({
        historyId: '1002',
        added: [
          { id: first.id, threadId: first.threadId, labelIds: ['INBOX', 'UNREAD'] },
          { id: second.id, threadId: second.threadId, labelIds: ['INBOX', 'UNREAD'] },
        ],
        more: false,
      });
      const [request] = gmailRequests();
      expect(request?.url.pathname).toBe('/gmail/v1/users/me/history');
      expect(request?.url.searchParams.get('startHistoryId')).toBe('1000');
      expect(request?.url.searchParams.get('historyTypes')).toBe('messageAdded');
      expect(request?.url.searchParams.get('labelId')).toBe('INBOX');
      expectNoWrite();
    });

    it('follows the pages, up to a cap', async () => {
      fake.gmail.historyPageSize = 1;
      for (let index = 0; index < 12; index += 1) {
        fake.gmail.receive({ from: 'a@exemple.test', subject: `Mail ${String(index)}` });
      }
      const answer = await client.history('1000', signal);
      expect(answer.added).toHaveLength(10);
      expect(answer.more).toBe(true);
      // Cut short: the history id is the last one read, so that the rest is read next time.
      expect(answer.historyId).toBe('1010');
      expect(gmailRequests()).toHaveLength(10);
    });

    it('gives nothing new when nothing came', async () => {
      await expect(client.history('1000', signal)).resolves.toEqual({
        historyId: '1000',
        added: [],
        more: false,
      });
    });

    it('fails as not found when the history is too old', async () => {
      await expect(client.history('10', signal)).rejects.toMatchObject({ reason: 'notFound' });
    });
  });

  describe('labels', () => {
    it('lists the labels, and creates one', async () => {
      const labels = await client.labels(signal);
      expect(labels).toContainEqual({ id: 'Label_1', name: 'Factures', type: 'user' });
      expect(labels).toContainEqual({ id: 'INBOX', name: 'INBOX', type: 'system' });
      const created = await client.createLabel('Maison', signal);
      expect(created).toMatchObject({ name: 'Maison', type: 'user' });
      expect(await client.labels(signal)).toContainEqual(created);
    });
  });

  describe('modify and trash', () => {
    it('adds and removes labels on many mails in one call', async () => {
      await client.modify(['m-diner', 'm-sorties'], { remove: ['UNREAD', 'INBOX'] }, signal);
      await client.modify(['m-diner'], { add: ['Label_1'] }, signal);
      expect(fake.gmail.mails.find(({ id }) => id === 'm-diner')?.labelIds).toEqual(['Label_1']);
      expect(fake.gmail.mails.find(({ id }) => id === 'm-sorties')?.labelIds).toEqual([]);
      const calls = gmailRequests().filter((request) =>
        request.url.pathname.endsWith('/messages/batchModify'),
      );
      expect(calls).toHaveLength(2);
      expect(calls.every((request) => request.method === 'POST')).toBe(true);
    });

    it('splits more than 1 000 mails into calls of 1 000', async () => {
      const ids = Array.from({ length: 2_500 }, (_, index) => `m-${String(index)}`);
      await client.modify(ids, { remove: ['UNREAD'] }, signal);
      expect(
        gmailRequests().filter((request) => request.url.pathname.endsWith('/batchModify')),
      ).toHaveLength(3);
    });

    it('does nothing for no mail at all', async () => {
      await client.modify([], { remove: ['UNREAD'] }, signal);
      expect(gmailRequests()).toEqual([]);
    });

    it('puts one mail in the trash, never deleting it for good', async () => {
      await client.trash('m-sorties', signal);
      expect(fake.gmail.mails.find(({ id }) => id === 'm-sorties')?.labelIds).toContain('TRASH');
      await expect(client.trash('m-inconnu', signal)).rejects.toMatchObject({
        reason: 'notFound',
      });
      const [request] = gmailRequests();
      expect(request?.method).toBe('POST');
      expect(request?.url.pathname).toBe('/gmail/v1/users/me/messages/m-sorties/trash');
    });
  });

  describe('drafts and sending', () => {
    const raw = (subject: string, to = 'claire@exemple.test') =>
      mailRaw({ to: [{ address: to }], cc: [], subject, body: 'Bonjour', actionId: ACTION });

    it('creates a draft, in a thread when given, and lists the drafts with their mark', async () => {
      const draft = await client.createDraft(raw('Re: Dîner samedi ?'), 't-diner', signal);
      expect(draft).toEqual({
        draftId: expect.stringMatching(/.+/) as string,
        id: expect.stringMatching(/.+/) as string,
        threadId: 't-diner',
      });
      await expect(client.drafts(10, signal)).resolves.toEqual([
        { draftId: draft.draftId, id: draft.id, threadId: 't-diner', murphyAction: ACTION },
      ]);
      expect(fake.gmail.written[0]).toContain(`X-Murphy-Action: ${ACTION}`);
    });

    it('creates a draft outside any thread', async () => {
      const draft = await client.createDraft(raw('Nouveau'), undefined, signal);
      expect(draft.threadId).not.toBe('');
    });

    it('sends a mail, then finds it among the mails sent, with its mark', async () => {
      const sent = await client.send(raw('Bonjour Claire'), undefined, signal);
      expect(sent).toEqual({ id: expect.stringMatching(/.+/) as string, threadId: sent.threadId });
      const listed = await client.sent(20, signal);
      expect(listed[0]).toEqual({ id: sent.id, threadId: sent.threadId, murphyAction: ACTION });
      expect(listed.find(({ id }) => id === 'm-devis-2')).toEqual({
        id: 'm-devis-2',
        threadId: 't-devis',
        murphyAction: null,
      });
      const list = gmailRequests().find(
        (request) => request.method === 'GET' && request.url.pathname.endsWith('/messages'),
      );
      expect(list?.url.searchParams.get('labelIds')).toBe('SENT');
      expect(list?.url.searchParams.get('maxResults')).toBe('20');
      expect(list?.url.searchParams.has('q')).toBe(false);
    });

    it('reads the marks of a thread and the labels of its mails, drafts and mails sent alike, in metadata alone', async () => {
      const sent = await client.send(raw('Re: Devis cuisine'), 't-devis', signal);
      const before = gmailRequests().length;
      const marks = await client.threadMarks('t-devis', signal);
      expect(marks).toEqual([
        { id: 'm-devis-1', threadId: 't-devis', murphyAction: null, labelIds: ['INBOX'] },
        { id: 'm-devis-2', threadId: 't-devis', murphyAction: null, labelIds: ['SENT'] },
        { id: sent.id, threadId: 't-devis', murphyAction: ACTION, labelIds: ['SENT'] },
      ]);
      const reads = gmailRequests().slice(before);
      expect(reads).toHaveLength(1);
      expect(reads[0]?.method).toBe('GET');
      expect(reads[0]?.url.pathname).toMatch(/\/threads\/t-devis$/);
      expect(reads[0]?.url.searchParams.get('format')).toBe('metadata');
      expect(reads[0]?.url.searchParams.getAll('metadataHeaders')).toEqual(['X-Murphy-Action']);
    });

    it('answers in the thread given', async () => {
      const sent = await client.send(raw('Re: Devis cuisine'), 't-devis', signal);
      expect(sent.threadId).toBe('t-devis');
    });

    it.each([
      ['the limit of the day', raw(`Objet ${FAKE_GMAIL_LIMIT_WORD}`), 429, 'sending_limit'],
      ['an address refused', raw('Objet', `x@${FAKE_GMAIL_REFUSED_DOMAIN}`), 400, 'address'],
    ] as const)('fails as refused on %s, never to be tried again', async (_, mail, status, why) => {
      const error: unknown = await client
        .send(mail, undefined, signal)
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(GoogleError);
      expect(error).toMatchObject({ reason: 'refused', status, refusal: why });
      expect(everything(error)).not.toContain(FAKE_GMAIL_REFUSED_DOMAIN);
      expect(await client.sent(5, signal)).not.toContainEqual(
        expect.objectContaining({ murphyAction: ACTION }),
      );
    });

    it('fails as an outage when the answer is lost, the mail sent all the same', async () => {
      await expect(
        client.send(raw(`Objet ${FAKE_GMAIL_OUTAGE_WORD}`), undefined, signal),
      ).rejects.toMatchObject({ reason: 'unavailable', status: 503 });
      expect((await client.sent(5, signal))[0]?.murphyAction).toBe(ACTION);
    });
  });

  describe('errors', () => {
    it('forgets a refused access token and tries once more with a new one', async () => {
      fake.expireAccessTokens();
      const refused = fake.issueAccessToken();
      fake.expireAccessTokens();
      let given = 0;
      const once = createGmailClient({
        access: {
          accessToken: () => {
            given += 1;
            return Promise.resolve(given === 1 ? refused : fake.issueAccessToken());
          },
          forget: (token) => void forgotten.push(token),
        },
        http: createGoogleHttp(),
        extractor,
        apiUrl: fake.gmailApiUrl,
      });
      await expect(once.profile(signal)).resolves.toMatchObject({ historyId: '1000' });
      expect(forgotten).toEqual([refused]);
    });

    it('fails as disconnected when Gmail was withdrawn from the connection (403)', async () => {
      fake.failures.push('insufficient-permissions');
      await expect(client.search('', 5, signal)).rejects.toMatchObject({
        reason: 'disconnected',
        status: 403,
      });
    });

    it('fails as an outage on an error, a quota, or no answer', async () => {
      fake.failures.push('error', 'too-many');
      await expect(client.profile(signal)).rejects.toMatchObject({ reason: 'unavailable' });
      await expect(client.labels(signal)).rejects.toMatchObject({ reason: 'unavailable' });
    });

    it('fails as unreadable on an answer of another shape', async () => {
      fake.failures.push('unreadable');
      await expect(client.profile(signal)).rejects.toMatchObject({ reason: 'unreadable' });
    });

    it('never asks Gmail for a deletion for good, whatever it does', async () => {
      await client.search('', 20, signal);
      await client.thread('t-devis', signal);
      await client.modify(['m-diner'], { remove: ['INBOX'] }, signal);
      await client.trash('m-sorties', signal);
      await client.createDraft(
        mailRaw({
          to: [{ address: 'a@exemple.test' }],
          cc: [],
          subject: 'S',
          body: 'B',
          actionId: ACTION,
        }),
        undefined,
        signal,
      );
      for (const request of fake.requests) {
        expect(request.method).not.toBe('DELETE');
        expect(request.url.pathname).not.toMatch(/(batchDelete|\/delete)$/);
      }
    });
  });
});

describe('the Gmail client, on answers Gmail rarely gives', () => {
  const signal = new AbortController().signal;
  let server: LocalHttpServer | undefined;
  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  /** A client of a Gmail that answers `body` to every request. */
  async function clientAnswering(body: unknown, status = 200): Promise<GmailClient> {
    server = await startLocalHttpServer((_req, res) => {
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    });
    return createGmailClient({
      access: { accessToken: () => Promise.resolve('jeton'), forget: () => undefined },
      http: createGoogleHttp(),
      extractor: { extractArticle: () => Promise.resolve(null) },
      apiUrl: server.url,
    });
  }

  it('reads the date of the header without internalDate, the entities, another charset', async () => {
    const latin1 = Buffer.from('Caf\xe9 noir', 'latin1').toString('base64url');
    const client = await clientAnswering({
      id: 'm',
      threadId: 't',
      snippet: 'Caf&#233; &#x2014; &quot;noir&quot; &inconnu; &#0;',
      payload: {
        mimeType: 'text/plain',
        headers: [
          { name: 'Date', value: 'Sun, 20 Dec 2026 09:00:00 +0100' },
          { name: 'Content-Type', value: 'text/plain; charset=ISO-8859-1' },
        ],
        body: { data: latin1 },
      },
    });
    await expect(client.message('m', signal)).resolves.toMatchObject({
      date: '2026-12-20T08:00:00.000Z',
      snippet: 'Café — "noir" &inconnu; &#0;',
      from: null,
      subject: '',
      labelIds: [],
    });
  });

  it('leaves an entity of a lone surrogate as it is, never failing the read', async () => {
    const client = await clientAnswering({
      id: 'm',
      threadId: 't',
      snippet: 'A &#xD800; B &#56320; C &#x1F600;',
    });
    await expect(client.message('m', signal)).resolves.toMatchObject({
      snippet: 'A &#xD800; B &#56320; C 😀',
    });
  });

  it('leaves aside a message id that is too long, holds a control character or is not ASCII', async () => {
    const long = `<${'a'.repeat(251)}@c>`;
    const client = await clientAnswering({
      id: 't',
      messages: [
        {
          id: 'm',
          threadId: 't',
          payload: {
            mimeType: 'text/plain',
            headers: [
              { name: 'Message-ID', value: long },
              {
                name: 'References',
                value: `<bon@exemple.test> <a\u0001b@c> <é@c> ${long} <aussi-bon@exemple.test>`,
              },
            ],
            body: { data: Buffer.from('Texte').toString('base64url') },
          },
        },
      ],
    });
    const [mail] = (await client.thread('t', signal)).mails;
    expect(mail?.messageIdHeader).toBeNull();
    expect(mail?.references).toEqual(['<bon@exemple.test>', '<aussi-bon@exemple.test>']);
  });

  it('gives no date when neither internalDate nor the header reads', async () => {
    const client = await clientAnswering({ id: 'm', threadId: 't', internalDate: 'x' });
    await expect(client.message('m', signal)).resolves.toMatchObject({ date: null });
  });

  it('reads a text whose charset is unknown as UTF-8', async () => {
    const client = await clientAnswering({
      id: 't',
      messages: [
        {
          id: 'm',
          threadId: 't',
          payload: {
            mimeType: 'text/plain',
            headers: [{ name: 'Content-Type', value: 'text/plain; charset=x-inconnu' }],
            body: { data: Buffer.from('Été').toString('base64url') },
          },
        },
        { pas: 'un mail' },
      ],
    });
    const thread = await client.thread('t', signal);
    expect(thread.mails.map(({ text }) => text)).toEqual(['Été']);
  });

  it('leaves aside the labels it cannot read', async () => {
    const client = await clientAnswering({
      labels: [
        { id: 'L', name: 'Lu', type: 'user' },
        { id: 'X', name: 'X', type: 'autre' },
      ],
    });
    await expect(client.labels(signal)).resolves.toEqual([{ id: 'L', name: 'Lu', type: 'user' }]);
  });

  it('fails the whole search on an outage of one read', async () => {
    let calls = 0;
    server = await startLocalHttpServer((_req, res) => {
      calls += 1;
      if (calls === 1) {
        res
          .writeHead(200, { 'content-type': 'application/json' })
          .end(JSON.stringify({ messages: [{ id: 'm', threadId: 't' }] }));
      } else res.writeHead(500).end();
    });
    const client = createGmailClient({
      access: { accessToken: () => Promise.resolve('jeton'), forget: () => undefined },
      http: createGoogleHttp(),
      extractor: { extractArticle: () => Promise.resolve(null) },
      apiUrl: server.url,
    });
    await expect(client.search('x', 5, signal)).rejects.toMatchObject({ reason: 'unavailable' });
  });
});

describe('the links to Gmail', () => {
  it('opens a thread, or the drafts, in the account given', () => {
    expect(gmailThreadLink('proprietaire@exemple.test', 't-devis')).toBe(
      'https://mail.google.com/mail/?authuser=proprietaire%40exemple.test#all/t-devis',
    );
    expect(gmailDraftsLink('proprietaire@exemple.test')).toBe(
      'https://mail.google.com/mail/?authuser=proprietaire%40exemple.test#drafts',
    );
    expect(gmailThreadLink('a@exemple.test', 'id/../x')).toBe(
      'https://mail.google.com/mail/?authuser=a%40exemple.test#all/id%2F..%2Fx',
    );
  });
});
