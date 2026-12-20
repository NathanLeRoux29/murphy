import { describe, expect, it } from 'vitest';
import {
  isMailAddress,
  buildMail,
  decodeHeader,
  MailMessageError,
  mailRaw,
  parseAddresses,
  replySubject,
  type OutgoingMail,
} from './mailMessage.js';

const ACTION = '0f8e6c1a-2b3c-4d5e-8f90-1a2b3c4d5e6f';

const mail: OutgoingMail = {
  to: [{ name: 'Menuiserie Exemple', address: 'devis@menuiserie.exemple.test' }],
  cc: [],
  subject: 'Devis cuisine',
  body: 'Bonjour,\nJ’accepte le devis.\n',
  actionId: ACTION,
};

/** The headers of a built mail, unfolded, by name; and its body, decoded. */
function parsed(text: string): { headers: Map<string, string>; body: string } {
  const [head = '', encoded = ''] = text.split('\r\n\r\n');
  const headers = new Map<string, string>();
  for (const line of head.replace(/\r\n[ \t]/g, ' ').split('\r\n')) {
    const at = line.indexOf(':');
    headers.set(line.slice(0, at).toLowerCase(), line.slice(at + 1).trim());
  }
  return { headers, body: Buffer.from(encoded.replace(/\r\n/g, ''), 'base64').toString('utf8') };
}

describe('buildMail', () => {
  it('writes a plain UTF-8 text mail, its lines ending in CRLF, marked with the action', () => {
    const text = buildMail(mail);
    const { headers, body } = parsed(text);
    expect(headers.get('to')).toBe('"Menuiserie Exemple" <devis@menuiserie.exemple.test>');
    expect(headers.has('cc')).toBe(false);
    expect(headers.get('subject')).toBe('Devis cuisine');
    expect(headers.get('mime-version')).toBe('1.0');
    expect(headers.get('content-type')).toBe('text/plain; charset=UTF-8');
    expect(headers.get('content-transfer-encoding')).toBe('base64');
    expect(headers.get('x-murphy-action')).toBe(ACTION);
    expect(headers.has('in-reply-to')).toBe(false);
    expect(body).toBe('Bonjour,\r\nJ’accepte le devis.\r\n');
    expect(text.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
    for (const line of text.split('\r\n')) expect(line.length).toBeLessThanOrEqual(78);
  });

  it('encodes a subject and names that are not ASCII (RFC 2047), never cutting a character', () => {
    const subject = 'Assemblée générale du 12 janvier — pouvoir donné à Élodie, ' + 'é'.repeat(80);
    const { headers } = parsed(
      buildMail({
        ...mail,
        to: [{ name: 'Élodie Exemple', address: 'elodie@exemple.test' }],
        cc: [
          { name: 'Syndic', address: 'contact@syndic.exemple.test' },
          { address: 'claire@exemple.test' },
        ],
        subject,
      }),
    );
    expect(decodeHeader(headers.get('subject') ?? '')).toBe(subject);
    expect(headers.get('subject')).toMatch(/^=\?UTF-8\?B\?/);
    expect(headers.get('to')).toMatch(/^=\?UTF-8\?B\?.+\?= <elodie@exemple\.test>$/);
    expect(headers.get('cc')).toBe('"Syndic" <contact@syndic.exemple.test>, claire@exemple.test');
    expect(parseAddresses(headers.get('to') ?? '')).toEqual([
      { name: 'Élodie Exemple', address: 'elodie@exemple.test' },
    ]);
  });

  it('quotes a name that holds quotes or backslashes', () => {
    const { headers } = parsed(
      buildMail({ ...mail, to: [{ name: 'Le "chef" \\ dépôt', address: 'a@exemple.test' }] }),
    );
    expect(parseAddresses(headers.get('to') ?? '')).toEqual([
      { name: 'Le "chef" \\ dépôt', address: 'a@exemple.test' },
    ]);
    const ascii = parsed(
      buildMail({ ...mail, to: [{ name: 'Le "chef"', address: 'a@exemple.test' }] }),
    );
    expect(ascii.headers.get('to')).toBe('"Le \\"chef\\"" <a@exemple.test>');
  });

  it('answers in a thread: In-Reply-To and References, the one answered added last', () => {
    const { headers } = parsed(
      buildMail({
        ...mail,
        inReplyTo: '<reponse-2@mail.exemple.test>',
        references: ['<debut@mail.exemple.test>', '<reponse-1@mail.exemple.test>'],
      }),
    );
    expect(headers.get('in-reply-to')).toBe('<reponse-2@mail.exemple.test>');
    expect(headers.get('references')).toBe(
      '<debut@mail.exemple.test> <reponse-1@mail.exemple.test> <reponse-2@mail.exemple.test>',
    );
  });

  it('takes a reply id of 250 characters between its brackets', () => {
    const id = `<${'a'.repeat(248)}@c>`;
    expect(parsed(buildMail({ ...mail, inReplyTo: id })).headers.get('in-reply-to')).toBe(id);
  });

  it('keeps the references of a long thread short of the line limit, folded', () => {
    const references = Array.from(
      { length: 60 },
      (_, index) => `<message-${String(index)}@mail.exemple.test>`,
    );
    const text = buildMail({ ...mail, inReplyTo: '<dernier@mail.exemple.test>', references });
    for (const line of text.split('\r\n')) expect(line.length).toBeLessThanOrEqual(78);
    expect(parsed(text).headers.get('references')?.split(' ')).toHaveLength(61);
  });

  it.each([
    ['a subject', { subject: 'Objet\r\nBcc: espion@exemple.test' }],
    ['a subject with a bare line feed', { subject: 'Objet\nBcc: espion@exemple.test' }],
    ['a name', { to: [{ name: 'Nom\r\nBcc: x@exemple.test', address: 'a@exemple.test' }] }],
    ['an address', { to: [{ address: 'a@exemple.test\r\nBcc: x@exemple.test' }] }],
    ['an address without a domain', { to: [{ address: 'personne' }] }],
    ['an address with two @', { to: [{ address: 'a@b@exemple.test' }] }],
    ['an address with spaces', { to: [{ address: 'a b@exemple.test' }] }],
    ['an address with an angle bracket', { to: [{ address: 'a>@exemple.test' }] }],
    ['a domain without a dot', { to: [{ address: 'a@localhost' }] }],
    ['a reply id with a line feed', { inReplyTo: '<a@b>\r\nBcc: x@exemple.test' }],
    ['a reply id without brackets', { inReplyTo: 'a@b' }],
    ['a reference with a space', { inReplyTo: '<a@b>', references: ['<a b@c>'] }],
    ['a reply id with a control character', { inReplyTo: '<a\u0001b@c>' }],
    ['a reply id with a tab', { inReplyTo: '<a\tb@c>' }],
    ['a reply id that is not ASCII', { inReplyTo: '<é@c>' }],
    ['a reference with a delete character', { inReplyTo: '<a@b>', references: ['<a\u007fb@c>'] }],
    ['a reply id over 250 characters', { inReplyTo: `<${'a'.repeat(249)}@c>` }],
    ['an empty reply id', { inReplyTo: '<>' }],
    ['an action id with a line feed', { actionId: 'abc\r\nBcc: x@exemple.test' }],
    ['no recipient', { to: [] }],
  ])('refuses %s that could inject a header or is not an address', (_name, change) => {
    expect(() => buildMail({ ...mail, ...change })).toThrow(MailMessageError);
  });

  it('keeps no value of the mail in its error', () => {
    const error: unknown = (() => {
      try {
        buildMail({ ...mail, subject: 'Secret\r\nBcc: espion@exemple.test' });
      } catch (caught) {
        return caught;
      }
      return undefined;
    })();
    expect(error).toBeInstanceOf(MailMessageError);
    expect((error as Error).message).not.toContain('espion');
  });

  it('gives the mail encoded in base64url, as `raw` wants it', () => {
    const raw = mailRaw(mail);
    expect(raw).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(Buffer.from(raw, 'base64url').toString('utf8')).toBe(buildMail(mail));
  });
});

describe('isMailAddress', () => {
  it('takes an address Murphy may write, `local@domain`, and nothing else', () => {
    expect(isMailAddress('claire@exemple.test')).toBe(true);
    expect(isMailAddress('prenom.nom+mails@sous.exemple.test')).toBe(true);
    for (const address of [
      'claire',
      'claire@exemple',
      'Claire <claire@exemple.test>',
      'claire@exemple.test\r\nBcc: x@exemple.test',
      ' claire@exemple.test',
      `${'a'.repeat(250)}@exemple.test`,
    ]) {
      expect(isMailAddress(address)).toBe(false);
    }
  });
});

describe('replySubject', () => {
  it.each([
    ['Devis cuisine', 'Re: Devis cuisine'],
    ['Re: Devis cuisine', 'Re: Devis cuisine'],
    ['RE : Devis cuisine', 'RE : Devis cuisine'],
    ['re:Devis', 're:Devis'],
    ['  Devis  ', 'Re: Devis'],
    ['', 'Re:'],
    ['Reprise du chantier', 'Re: Reprise du chantier'],
  ])('answers « %s » with « %s »', (subject, expected) => {
    expect(replySubject(subject)).toBe(expected);
  });
});

describe('parseAddresses', () => {
  it.each([
    ['claire@exemple.test', [{ address: 'claire@exemple.test' }]],
    ['Claire <claire@exemple.test>', [{ name: 'Claire', address: 'claire@exemple.test' }]],
    [
      '"Exemple, Banque" <banque@exemple.test>, <autre@exemple.test>',
      [
        { name: 'Exemple, Banque', address: 'banque@exemple.test' },
        { address: 'autre@exemple.test' },
      ],
    ],
    [
      '=?UTF-8?Q?=C3=89lodie?= <elodie@exemple.test>',
      [{ name: 'Élodie', address: 'elodie@exemple.test' }],
    ],
    ['"Le \\"chef\\"" <chef@exemple.test>', [{ name: 'Le "chef"', address: 'chef@exemple.test' }]],
    ['Pas une adresse, ni celle-ci <x>', []],
    ['', []],
  ])('reads « %s »', (header, expected) => {
    expect(parseAddresses(header)).toEqual(expected);
  });

  it('lowers nothing but trims, and keeps an address with a plus', () => {
    expect(parseAddresses(' Moi <Moi+tri@Exemple.test> ')).toEqual([
      { name: 'Moi', address: 'Moi+tri@Exemple.test' },
    ]);
  });
});

describe('decodeHeader', () => {
  it('decodes the encoded words in UTF-8 and Latin-1, B and Q, the spaces between dropped', () => {
    expect(decodeHeader('=?UTF-8?B?w4l0w6k=?= =?UTF-8?Q?_=C3=A0_la_mer?=')).toBe('Été à la mer');
    expect(decodeHeader('=?ISO-8859-1?Q?caf=E9?= noir')).toBe('café noir');
    expect(decodeHeader('Texte simple')).toBe('Texte simple');
  });

  it('leaves an encoded word of an unknown charset as it is', () => {
    expect(decodeHeader('=?X-INCONNU?B?YWJj?=')).toBe('=?X-INCONNU?B?YWJj?=');
  });
});
