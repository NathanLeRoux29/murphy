import { describe, expect, it } from 'vitest';

import { ReplyMails } from './replyMails.js';
import { ReplySources } from './sources.js';

describe('ReplyMails', () => {
  it('knows the mails the reply was given, and no other', () => {
    const mails = new ReplyMails();
    expect(mails.has('m-1')).toBe(false);
    mails.add({ id: 'm-1', threadId: 't-1', subject: 'Devis cuisine' });
    expect(mails.has('m-1')).toBe(true);
    expect(mails.has('m-2')).toBe(false);
  });

  it('gives the subject of a mail, or of a thread by its newest mail given', () => {
    const mails = new ReplyMails();
    mails.add({ id: 'm-1', threadId: 't-1', subject: 'Devis cuisine' });
    mails.add({ id: 'm-2', threadId: 't-1', subject: 'Re: Devis cuisine' });
    expect(mails.subjectOf({ messageId: 'm-1' })).toBe('Devis cuisine');
    expect(mails.subjectOf({ threadId: 't-1' })).toBe('Re: Devis cuisine');
    expect(mails.subjectOf({ messageId: 'm-9' })).toBeUndefined();
    expect(mails.subjectOf({ threadId: 't-9' })).toBeUndefined();
    expect(mails.subjectOf({})).toBeUndefined();
  });

  it('has no subject for a mail without one', () => {
    const mails = new ReplyMails();
    mails.add({ id: 'm-1', threadId: 't-1', subject: '   ' });
    expect(mails.subjectOf({ messageId: 'm-1' })).toBeUndefined();
  });

  it('gives the name of an attachment the reply saw, by its mail and its id', () => {
    const mails = new ReplyMails();
    mails.addAttachment('m-1', 'pj-1', 'devis-cuisine.pdf');
    expect(mails.attachmentName('m-1', 'pj-1')).toBe('devis-cuisine.pdf');
    expect(mails.attachmentName('m-2', 'pj-1')).toBeUndefined();
    expect(mails.attachmentName('m-1', 'pj-2')).toBeUndefined();
  });

  it('comes with the sources of a reply: one per reply', () => {
    const first = new ReplySources();
    first.mails.add({ id: 'm-1', threadId: 't-1', subject: 'Devis' });
    expect(first.mails.has('m-1')).toBe(true);
    expect(new ReplySources().mails.has('m-1')).toBe(false);
  });
});
