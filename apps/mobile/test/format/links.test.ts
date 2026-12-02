import { Alert, Linking } from 'react-native';

import { openableUrl, openLink } from '../../src/format/links';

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

describe('ouverture d’un lien ou d’une source', () => {
  it.each([
    ['https://exemple.fr/crepes', 'https://exemple.fr/crepes'],
    ['HTTPS://EXEMPLE.FR/Crepes', 'https://EXEMPLE.FR/Crepes'],
    ['mailto:quelquun@exemple.fr', 'mailto:quelquun@exemple.fr'],
  ])('ouvre %s dans le navigateur', (href, opened) => {
    openLink(href);

    expect(openURL).toHaveBeenCalledWith(opened);
    expect(alert).not.toHaveBeenCalled();
  });

  it.each(['javascript:alert(1)', 'intent://scan/#Intent;end', 'file:///etc/passwd', ''])(
    'n’ouvre jamais %j',
    (href) => {
      openLink(href);

      expect(openURL).not.toHaveBeenCalled();
      expect(alert).not.toHaveBeenCalled();
    },
  );

  it('ne journalise rien quand aucune appli n’ouvre le lien', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    openURL.mockRejectedValueOnce(new Error('Aucune appli'));

    openLink('https://exemple.fr');
    await Promise.resolve();

    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it.each(['http://192.168.1.1/admin', 'http://[::1]:8080/', 'http://box.local/', 'http://127.1/'])(
    'prévient avant d’ouvrir %s, qui n’est pas une adresse publique',
    (url) => {
      openLink(url);

      expect(openURL).not.toHaveBeenCalled();
      expect(alert).toHaveBeenCalledTimes(1);
      const [title, text, buttons] = alert.mock.calls[0] ?? [];
      expect(title).toBe('Adresse locale');
      expect(text).toContain(url);
      expect(text).toMatch(/réseau local/);
      expect(buttons?.map((button) => [button.text, button.style])).toEqual([
        ['Annuler', 'cancel'],
        ['Ouvrir quand même', undefined],
      ]);

      // « Annuler » n'ouvre rien ; « Ouvrir quand même » ouvre l'adresse.
      buttons?.[0]?.onPress?.();
      expect(openURL).not.toHaveBeenCalled();
      buttons?.[1]?.onPress?.();
      expect(openURL).toHaveBeenCalledWith(url);
    },
  );

  it('coupe une adresse locale très longue dans l’avertissement', () => {
    const url = `http://192.168.1.1/${'a'.repeat(500)}`;

    openLink(url);

    const [, text = ''] = alert.mock.calls[0] ?? [];
    expect(text).not.toContain(url);
    expect(text).toContain(`${url.slice(0, 80)}…`);
  });
});
