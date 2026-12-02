import { Alert, Linking } from 'react-native';

import { openableUrl, openLink, openWebLink } from '../../src/format/links';

const openURL = jest.spyOn(Linking, 'openURL');
const alert = jest.spyOn(Alert, 'alert');

beforeEach(() => {
  openURL.mockReset();
  openURL.mockResolvedValue(undefined);
  alert.mockReset();
});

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

describe.each([
  ['un lien de réponse', openLink],
  ['une source', openWebLink],
])('ouverture de %s', (_kind, openIt) => {
  it.each([
    ['https://exemple.fr/crepes', 'https://exemple.fr/crepes'],
    ['HTTPS://EXEMPLE.FR/Crepes', 'https://exemple.fr/Crepes'],
    ['https://exemple.fr', 'https://exemple.fr/'],
  ])('ouvre %s dans le navigateur, écrit comme il a été vérifié : %s', (href, opened) => {
    openIt(href);

    expect(openURL).toHaveBeenCalledWith(opened);
    expect(alert).not.toHaveBeenCalled();
  });

  it('ouvre exactement l’adresse vérifiée : la barre oblique inverse n’ouvre pas 127.0.0.1', () => {
    // Pour l'analyseur WHATWG, « \ » finit le nom : le site est exemple.fr, « @127.0.0.1 » est
    // dans le chemin. L'analyseur d'Android pourrait lire 127.0.0.1 dans la chaîne brute.
    openIt('https://exemple.fr\\@127.0.0.1/');

    expect(openURL).toHaveBeenCalledWith('https://exemple.fr/@127.0.0.1/');
    expect(alert).not.toHaveBeenCalled();
  });

  it('ouvre l’adresse sans ses caractères invisibles, comme elle a été vérifiée', () => {
    openIt('https://exem\u00adple.fr/');

    expect(openURL).toHaveBeenCalledWith('https://exemple.fr/');
  });

  it.each(['javascript:alert(1)', 'intent://scan/#Intent;end', 'file:///etc/passwd', ''])(
    'n’ouvre jamais %j',
    (href) => {
      openIt(href);

      expect(openURL).not.toHaveBeenCalled();
      expect(alert).not.toHaveBeenCalled();
    },
  );

  it('ne journalise rien quand aucune appli n’ouvre le lien', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    openURL.mockRejectedValueOnce(new Error('Aucune appli'));

    openIt('https://exemple.fr');
    await Promise.resolve();

    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it.each([
    ['http://192.168.1.1/admin', 'http://192.168.1.1/admin'],
    ['http://[::1]:8080/', 'http://[::1]:8080/'],
    ['http://box.local/', 'http://box.local/'],
    ['http://127.1/', 'http://127.0.0.1/'],
  ])('prévient avant d’ouvrir %s, qui n’est pas une adresse publique', (href, checked) => {
    openIt(href);

    expect(openURL).not.toHaveBeenCalled();
    expect(alert).toHaveBeenCalledTimes(1);
    const [title, text, buttons] = alert.mock.calls[0] ?? [];
    expect(title).toBe('Adresse locale');
    expect(text).toContain(checked);
    expect(text).toMatch(/réseau local/);
    expect(buttons?.map((button) => [button.text, button.style])).toEqual([
      ['Annuler', 'cancel'],
      ['Ouvrir quand même', undefined],
    ]);

    // « Annuler » n'ouvre rien ; « Ouvrir quand même » ouvre l'adresse vérifiée.
    buttons?.[0]?.onPress?.();
    expect(openURL).not.toHaveBeenCalled();
    buttons?.[1]?.onPress?.();
    expect(openURL).toHaveBeenCalledWith(checked);
  });

  it('coupe une adresse locale très longue dans l’avertissement', () => {
    const url = `http://192.168.1.1/${'a'.repeat(500)}`;

    openIt(url);

    const [, text = ''] = alert.mock.calls[0] ?? [];
    expect(text).not.toContain(url);
    expect(text).toContain(`${url.slice(0, 80)}…`);
  });
});

describe('mailto : pour un lien de réponse, jamais pour une source', () => {
  it('un lien de réponse ouvre une adresse mailto', () => {
    openLink('mailto:quelquun@exemple.fr');

    expect(openURL).toHaveBeenCalledWith('mailto:quelquun@exemple.fr');
  });

  it('une source ne s’ouvre que sur le web : jamais en mailto', () => {
    openWebLink('mailto:quelquun@exemple.fr');

    expect(openURL).not.toHaveBeenCalled();
    expect(alert).not.toHaveBeenCalled();
  });
});
