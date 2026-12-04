import { buildRequest } from '../../src/api/client';

const TOKEN = 'code-secret-de-test-0123456789';
const settings = { serverUrl: 'http://h:3000/murphy', accessToken: TOKEN };

describe('buildRequest', () => {
  it('ajoute le chemin à l’adresse par concaténation, en gardant son chemin', () => {
    const { url } = buildRequest(
      settings,
      { method: 'GET', path: '/health' },
      new AbortController().signal,
    );
    expect(url).toBe('http://h:3000/murphy/health');
  });

  it('envoie le code d’accès, refuse les redirections et passe le signal', () => {
    const { signal } = new AbortController();
    const { init } = buildRequest(settings, { method: 'DELETE', path: '/conversations/x' }, signal);
    expect(init.method).toBe('DELETE');
    expect(new Headers(init.headers).get('authorization')).toBe(`Bearer ${TOKEN}`);
    expect(init.redirect).toBe('error');
    expect(init.signal).toBe(signal);
  });

  it('ajoute les en-têtes de la route, sans jamais remplacer le code d’accès ni le type', () => {
    const { init } = buildRequest(
      settings,
      {
        method: 'POST',
        path: '/conversations/x/messages',
        body: { content: 'Bonjour' },
        headers: {
          'X-Murphy-Platform': 'android 15',
          Authorization: 'Bearer autre',
          'Content-Type': 'text/plain',
        },
      },
      new AbortController().signal,
    );
    const headers = new Headers(init.headers);
    expect(headers.get('x-murphy-platform')).toBe('android 15');
    expect(headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
    expect(headers.get('content-type')).toBe('application/json');
  });

  it('sans corps : ni corps, ni type de contenu', () => {
    const { init } = buildRequest(
      settings,
      { method: 'POST', path: '/conversations' },
      new AbortController().signal,
    );
    expect(init.body).toBeUndefined();
    expect(new Headers(init.headers).has('content-type')).toBe(false);
  });

  it('avec un corps : du JSON, avec son type de contenu', () => {
    const { init } = buildRequest(
      settings,
      { method: 'PATCH', path: '/conversations/x', body: { title: 'Crêpes' } },
      new AbortController().signal,
    );
    expect(init.body).toBe('{"title":"Crêpes"}');
    expect(new Headers(init.headers).get('content-type')).toBe('application/json');
  });
});
