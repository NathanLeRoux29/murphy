import * as WebBrowser from 'expo-web-browser';

import { expoWebBrowserMemory, resetExpoWebBrowser } from './expoWebBrowserStandIn';

/**
 * La doublure d'`expo-web-browser` garde ce que l'appli ouvre, et répond ce que le test lui dit :
 * par défaut, l'onglet est fermé sans retour (`dismiss`), comme le vrai sur Android.
 */

beforeEach(resetExpoWebBrowser);

describe('la doublure de expo-web-browser', () => {
  it('garde l’adresse ouverte et l’adresse de retour, et répond « dismiss » par défaut', async () => {
    await expect(
      WebBrowser.openAuthSessionAsync('https://exemple.test/auth', 'murphy://google'),
    ).resolves.toEqual({ type: 'dismiss' });

    expect(expoWebBrowserMemory.opened).toEqual([
      { url: 'https://exemple.test/auth', redirectUrl: 'murphy://google' },
    ]);
  });

  it('répond ce que le test a choisi, et l’oublie à la remise à zéro', async () => {
    expoWebBrowserMemory.answer = () =>
      Promise.resolve({ type: 'success', url: 'murphy://google?attempt=a' });

    await expect(WebBrowser.openAuthSessionAsync('https://exemple.test/auth')).resolves.toEqual({
      type: 'success',
      url: 'murphy://google?attempt=a',
    });

    resetExpoWebBrowser();
    expect(expoWebBrowserMemory.opened).toEqual([]);
    await expect(WebBrowser.openAuthSessionAsync('https://exemple.test/auth')).resolves.toEqual({
      type: 'dismiss',
    });
  });
});
