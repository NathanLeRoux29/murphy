import { openableUrl } from '../../src/format/links';

describe('liens ouverts depuis une réponse de Murphy', () => {
  it.each([
    'https://example.com',
    'http://example.com/chemin?q=1#ancre',
    'mailto:quelquun@example.com',
  ])('accepte %s', (href) => {
    expect(openableUrl(href)).toBe(href);
  });

  it.each([
    ['HTTPS://EXAMPLE.COM/Chemin', 'https://EXAMPLE.COM/Chemin'],
    ['Http://example.com', 'http://example.com'],
    ['MailTo:Quelquun@example.com', 'mailto:Quelquun@example.com'],
  ])('écrit le schéma de %s en minuscules, sans toucher au reste', (href, expected) => {
    expect(openableUrl(href)).toBe(expected);
  });

  it('retire les espaces autour du lien', () => {
    expect(openableUrl('  https://example.com \n')).toBe('https://example.com');
  });

  it.each([
    'javascript:alert(1)',
    'javascript:alert(1)//https://example.com',
    'xmailto:quelquun@example.com',
    'JavaScript:alert(1)',
    ' javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
    'file:///etc/passwd',
    'intent://scan/#Intent;scheme=zxing;end',
    'tel:0102030405',
    'sms:0102030405',
    'murphy://c/123',
    'ftp://example.com',
    '/chemin/relatif',
    'chemin/relatif',
    '//example.com',
    'https:example.com',
    'https:/example.com',
    'http://',
    'mailto:',
    'https://exa mple.com',
    'https://example.com\u0000',
    'java\u0000script:alert(1)',
    'https://example.com\u0007',
    '',
    '   ',
  ])('refuse %j', (href) => {
    expect(openableUrl(href)).toBeNull();
  });
});
