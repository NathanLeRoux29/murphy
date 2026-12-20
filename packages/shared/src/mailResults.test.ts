import { describe, expect, it } from 'vitest';
import { messageActivitySchema } from './api';
import {
  GMAIL_LINK_PREFIX,
  MAX_MAIL_SUMMARY_LENGTH,
  MAX_MAILS_SHOWN,
  mailCardResultSchema,
  type MailCardMail,
} from './mailResults';
import { decodeStreamEvent } from './streamEvents';

const TOOL_CALL_ID = '00000000-0000-4000-8000-0000000000aa';

/** A mail as the card of `gmail_show` shows it: invented sender, invented account. */
const MAIL: MailCardMail = {
  id: 'm-devis-1',
  threadId: 't-devis',
  from: 'Menuiserie Exemple',
  date: '2026-12-16T09:30:00.000Z',
  subject: 'Devis cuisine – réf. 2026-118',
  unread: false,
  attachment: true,
  summary: 'Le devis de la cuisine, pose comprise, valable un mois.',
  url: 'https://mail.google.com/mail/?authuser=proprietaire%40exemple.test#all/t-devis',
};

describe('mailCardResultSchema', () => {
  it('reads the mails of a card, from one to five', () => {
    expect(mailCardResultSchema.parse({ mails: [MAIL] })).toEqual({ mails: [MAIL] });
    const five = Array.from({ length: MAX_MAILS_SHOWN }, (_, i) => ({
      ...MAIL,
      id: `m-${String(i)}`,
    }));
    expect(mailCardResultSchema.parse({ mails: five }).mails).toHaveLength(MAX_MAILS_SHOWN);
    expect(mailCardResultSchema.safeParse({ mails: [] }).success).toBe(false);
    expect(mailCardResultSchema.safeParse({ mails: [...five, MAIL] }).success).toBe(false);
  });

  it('takes a mail without sender, subject nor date: Gmail may give none', () => {
    const bare = { ...MAIL, from: '', subject: '', date: null };
    expect(mailCardResultSchema.parse({ mails: [bare] })).toEqual({ mails: [bare] });
  });

  it('refuses a summary empty, too long, or on several lines', () => {
    for (const summary of ['', 'x'.repeat(MAX_MAIL_SUMMARY_LENGTH + 1), 'une\nautre ligne']) {
      expect(mailCardResultSchema.safeParse({ mails: [{ ...MAIL, summary }] }).success).toBe(false);
    }
    const longest = 'x'.repeat(MAX_MAIL_SUMMARY_LENGTH);
    expect(mailCardResultSchema.safeParse({ mails: [{ ...MAIL, summary: longest }] }).success).toBe(
      true,
    );
  });

  it('refuses a sender or a subject holding a hidden character', () => {
    for (const field of ['from', 'subject'] as const) {
      const hidden = { ...MAIL, [field]: 'Banque\u202eExemple' };
      expect(mailCardResultSchema.safeParse({ mails: [hidden] }).success).toBe(false);
    }
  });

  it('opens nothing but Gmail: a link to another site is refused', () => {
    for (const url of [
      'https://exemple.test/#all/t-devis',
      'http://mail.google.com/mail/?authuser=a#all/t',
      'https://mail.google.com.exemple.test/mail/#all/t',
      'javascript:alert(1)',
      'murphy://mails/1',
    ]) {
      expect(mailCardResultSchema.safeParse({ mails: [{ ...MAIL, url }] }).success).toBe(false);
    }
  });

  it('keeps the card with its bubble and in the tool-result event, and drops one it cannot read', () => {
    const entry = { tool: 'gmail_show', label: 'a montré le mail', state: 'done' };
    const card = { mails: [MAIL] };
    expect(messageActivitySchema.parse([{ ...entry, mail: card }])).toEqual([
      { ...entry, mail: card },
    ]);
    expect(messageActivitySchema.parse([{ ...entry, mail: { mails: [] } }])).toEqual([entry]);
    const event = { type: 'tool-result', toolCallId: TOOL_CALL_ID, ...entry };
    expect(decodeStreamEvent(`data: ${JSON.stringify({ ...event, mail: card })}\n\n`)).toEqual({
      ...event,
      mail: card,
    });
    expect(
      decodeStreamEvent(`data: ${JSON.stringify({ ...event, mail: { mails: 'x' } })}\n\n`),
    ).toEqual(event);
  });
});

describe('GMAIL_LINK_PREFIX', () => {
  it('is Gmail on Google’s own site: what every link of a card of the mails starts with', () => {
    expect(GMAIL_LINK_PREFIX).toBe('https://mail.google.com/mail/');
    expect(mailCardResultSchema.safeParse({ mails: [MAIL] }).success).toBe(true);
    expect(MAIL.url.startsWith(GMAIL_LINK_PREFIX)).toBe(true);
  });
});
