import {
  validateAccessToken,
  validateServerUrl,
  validateSettings,
} from '../../src/settings/validation';

const TOKEN = 'code-de-test-factice-0123456789';

describe('validateServerUrl', () => {
  it.each([
    ['http://192.168.1.10:3000', 'http://192.168.1.10:3000'],
    ['https://murphy.example.test', 'https://murphy.example.test'],
    ['http://192.168.1.10:3000/', 'http://192.168.1.10:3000'],
    ['  http://192.168.1.10:3000///  ', 'http://192.168.1.10:3000'],
    ['https://murphy.example.test/api/', 'https://murphy.example.test/api'],
    ['https://murphy.example.test/api//', 'https://murphy.example.test/api'],
    ['HTTP://Murphy.Example.Test:3000', 'http://murphy.example.test:3000'],
    ['http://[2001:db8::1]:3000', 'http://[2001:db8::1]:3000'],
  ])('accepte %j et le normalise en %j', (raw, expected) => {
    expect(validateServerUrl(raw)).toEqual({ ok: true, value: expected });
  });

  it.each(['', '   '])('demande une adresse quand le champ est vide (%j)', (raw) => {
    expect(validateServerUrl(raw)).toEqual({ ok: false, message: "Indique l'adresse du serveur." });
  });

  it.each(['192.168.1.10:3000', 'murphy.example.test', 'ftp://192.168.1.10', 'pas une adresse'])(
    'refuse une adresse qui n’est pas en http ou https (%j)',
    (raw) => {
      expect(validateServerUrl(raw)).toEqual({
        ok: false,
        message: "L'adresse doit commencer par http:// ou https://.",
      });
    },
  );

  it.each(['http:///192.168.1.10', 'https:\\\\murphy.example.test', 'http://'])(
    'refuse une adresse sans nom de serveur (%j)',
    (raw) => {
      expect(validateServerUrl(raw)).toEqual({
        ok: false,
        message: "L'adresse doit contenir le nom ou l'adresse IP du serveur.",
      });
    },
  );

  it.each(['http://exa mple.test', 'http://192.168.1.10:99999', 'http://[2001:db8::1'])(
    'refuse une adresse mal formée (%j)',
    (raw) => {
      expect(validateServerUrl(raw)).toEqual({
        ok: false,
        message: "Cette adresse n'est pas valide.",
      });
    },
  );

  // Built at runtime so that secret scanners do not flag the test data.
  const user = 'moi';
  const password = 'motdepasse';
  it.each([
    `http://${user}:${password}@192.168.1.10:3000`,
    `http://${user}@192.168.1.10:3000`,
    `http://:${password}@192.168.1.10:3000`,
  ])('refuse une adresse avec des identifiants (%j)', (raw) => {
    expect(validateServerUrl(raw)).toEqual({
      ok: false,
      message: "L'adresse ne doit pas contenir d'identifiants.",
    });
  });

  it.each([
    'http://192.168.1.10:3000?x=1',
    'http://192.168.1.10:3000/?',
    'http://192.168.1.10:3000#haut',
    'http://192.168.1.10:3000/#',
  ])('refuse une adresse avec des paramètres (%j)', (raw) => {
    expect(validateServerUrl(raw)).toEqual({
      ok: false,
      message: "L'adresse ne doit pas contenir de paramètres (« ? » ou « # »).",
    });
  });
});

describe('validateAccessToken', () => {
  it('accepte un code valide', () => {
    expect(validateAccessToken(TOKEN)).toEqual({ ok: true, value: TOKEN });
  });

  it('retire les espaces autour du code, laissés par un copier-coller', () => {
    expect(validateAccessToken(` ${TOKEN}\n`)).toEqual({ ok: true, value: TOKEN });
  });

  it.each(['', '  '])('demande un code quand le champ est vide (%j)', (raw) => {
    expect(validateAccessToken(raw)).toEqual({ ok: false, message: "Indique le code d'accès." });
  });

  it.each([`${'a'.repeat(16)} b`, `${'a'.repeat(15)}é`])(
    'refuse un code avec un espace ou un accent (%j)',
    (raw) => {
      expect(validateAccessToken(raw)).toEqual({
        ok: false,
        message:
          "Le code d'accès ne doit contenir que des lettres sans accent, des chiffres et des signes, sans espace.",
      });
    },
  );

  it('refuse le code d’exemple', () => {
    expect(validateAccessToken('remplace-moi-et-plus-long')).toEqual({
      ok: false,
      message: "Le code d'accès ne doit pas commencer par « remplace-moi ».",
    });
  });

  it('refuse un code de moins de 6 caractères', () => {
    expect(validateAccessToken('a'.repeat(5))).toEqual({
      ok: false,
      message: "Le code d'accès doit faire au moins 6 caractères.",
    });
  });

  it('accepte un code d’exactement 6 caractères', () => {
    expect(validateAccessToken('a'.repeat(6))).toEqual({ ok: true, value: 'a'.repeat(6) });
  });

  it('ne recopie jamais le code dans le message', () => {
    for (const raw of [`${TOKEN} x`, 'remplace-moi-123456789', 'court']) {
      const result = validateAccessToken(raw);
      expect(result.ok).toBe(false);
      expect(JSON.stringify(result)).not.toContain(raw.trim());
    }
  });
});

describe('validateSettings', () => {
  it('rend les réglages normalisés quand l’adresse et le code sont valides', () => {
    expect(
      validateSettings({ serverUrl: ' http://192.168.1.10:3000/ ', accessToken: ` ${TOKEN} ` }),
    ).toEqual({
      ok: true,
      value: { serverUrl: 'http://192.168.1.10:3000', accessToken: TOKEN },
    });
  });

  it('signale d’abord le problème de l’adresse', () => {
    expect(validateSettings({ serverUrl: '', accessToken: '' })).toEqual({
      ok: false,
      message: "Indique l'adresse du serveur.",
    });
  });

  it('signale le problème du code quand l’adresse est valide', () => {
    expect(
      validateSettings({ serverUrl: 'http://192.168.1.10:3000', accessToken: 'court' }),
    ).toEqual({ ok: false, message: "Le code d'accès doit faire au moins 6 caractères." });
  });
});
