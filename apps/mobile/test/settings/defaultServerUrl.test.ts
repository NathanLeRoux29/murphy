import { defaultServerUrl } from '../../src/settings/defaultServerUrl';

// Jest donne à chaque fichier sa copie de process.env : effacer avant chaque test suffit, même si
// la variable vient du shell.
beforeEach(() => {
  delete process.env.EXPO_PUBLIC_DEFAULT_SERVER_URL;
});

describe('defaultServerUrl', () => {
  it('propose l’adresse donnée, normalisée comme le champ des Réglages', () => {
    expect(defaultServerUrl(' http://192.168.1.10:3000/ ')).toBe('http://192.168.1.10:3000');
  });

  it.each(['', '   '])('ne propose rien sans adresse (%j)', (raw) => {
    expect(defaultServerUrl(raw)).toBe('');
  });

  it.each([
    '192.168.1.10:3000',
    'ftp://192.168.1.10',
    'http://moi@192.168.1.10:3000',
    'http://192.168.1.10:3000/?x=1',
  ])('ne propose rien pour une adresse que les Réglages refuseraient (%j)', (raw) => {
    expect(defaultServerUrl(raw)).toBe('');
  });

  it('lit par défaut EXPO_PUBLIC_DEFAULT_SERVER_URL', () => {
    process.env.EXPO_PUBLIC_DEFAULT_SERVER_URL = 'http://100.64.0.1:3000';

    expect(defaultServerUrl()).toBe('http://100.64.0.1:3000');
  });

  it('ne propose rien quand EXPO_PUBLIC_DEFAULT_SERVER_URL est absente', () => {
    expect(defaultServerUrl()).toBe('');
  });
});
