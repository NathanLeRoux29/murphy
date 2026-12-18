// Ce que partagent les mesures de performance (Reassure) : l'appli entière, montée par Expo Router
// comme dans les tests des écrans (test/screens), et le faux serveur des tests.
//
// Reassure rend lui-même l'élément mesuré, entouré d'un React.Profiler : renderRouter (qui fait le
// rendu) ne peut donc pas servir. `appAt` rend la même racine que lui (ExpoRoot sur le dossier
// src/app), et `resetApp` refait avant chaque passage ce que renderRouter et les `beforeEach` des
// tests des écrans font avant chaque test.
//
// Ce qui compte, c'est le nombre de rendus : FlashList rend toutes ses cellules sous Jest, la mesure
// porte donc sur un rendu non virtualisé. Les durées ne sont données qu'à titre d'information.
import { cleanup, render } from '@testing-library/react-native';
import { ExpoRoot } from 'expo-router';
import { getMockContext } from 'expo-router/testing-library';
import { configure } from 'reassure';

import { useSettingsStore } from '../src/settings/store';
import { useConversationStore } from '../src/state/conversations';
import { useMessageStore } from '../src/state/messages';
import { resetSecureStore, seedSettings } from '../test/secureStore';

configure({ testingLibrary: { render, cleanup } });

/** Une mesure monte l'appli une dizaine de fois : bien plus que le budget de 5 s d'un test. */
export const PERF_TIMEOUT_MS = 300_000;

/** L'appli entière, ouverte à cette adresse, comme `renderRouter('./src/app', { initialUrl })`. */
export function appAt(url: string) {
  return <ExpoRoot context={getMockContext('./src/app')} location={url} />;
}

/**
 * Avant chaque passage : une horloge neuve, des réglages enregistrés et aucune conversation
 * ouverte, comme au lancement de l'appli (les stores survivent d'un passage à l'autre).
 */
export function resetApp(): void {
  jest.useFakeTimers();
  // Comme renderRouter : les écrans sont chargés tout de suite, pas à la demande.
  process.env.EXPO_ROUTER_IMPORT_MODE = 'sync';
  resetSecureStore();
  seedSettings();
  useSettingsStore.setState({ settings: undefined });
  useMessageStore.setState({ conversationId: null, loaded: false });
  useConversationStore.setState({
    conversations: [],
    loaded: false,
    error: null,
    redirect: null,
    connectivity: 'online',
  });
}
