import { fetch as expoFetch } from 'expo/fetch';

import { fetch } from '../../src/api/fetch';

jest.mock('expo/fetch', () => ({ fetch: jest.fn() }));

const mockedExpoFetch = jest.mocked(expoFetch);

describe('fetch de l’appli', () => {
  it('passe chaque requête à expo/fetch, avec ses options, et rend sa réponse', async () => {
    const response = new Response('{}', { status: 200 });
    mockedExpoFetch.mockResolvedValueOnce(response as never);
    const controller = new AbortController();
    const init: RequestInit = {
      method: 'GET',
      headers: { authorization: 'Bearer code-de-test-factice-0123456789' },
      redirect: 'error',
      signal: controller.signal,
    };

    await expect(fetch('http://192.168.1.10:3000/health', init)).resolves.toBe(response);

    expect(mockedExpoFetch).toHaveBeenCalledTimes(1);
    expect(mockedExpoFetch).toHaveBeenCalledWith('http://192.168.1.10:3000/health', init);
  });

  it('n’utilise pas le fetch global, que EXPO_PUBLIC_USE_RN_FETCH peut remplacer', async () => {
    const globalFetch = jest.fn<Promise<Response>, Parameters<typeof globalThis.fetch>>();
    const originalFetch = globalThis.fetch;
    globalThis.fetch = globalFetch;
    try {
      mockedExpoFetch.mockResolvedValueOnce(new Response('{}') as never);

      await fetch('http://192.168.1.10:3000/health');

      expect(globalFetch).not.toHaveBeenCalled();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('transmet l’échec d’expo/fetch tel quel', async () => {
    const failure = new TypeError('Network request failed');
    mockedExpoFetch.mockRejectedValueOnce(failure);

    await expect(fetch('http://192.168.1.10:3000/health')).rejects.toBe(failure);
  });
});
