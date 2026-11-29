import { useFonts } from 'expo-font';
import { Stack, ThemeProvider } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import * as SystemUI from 'expo-system-ui';
import { useEffect } from 'react';

import { fontMap } from '../fonts';
import { useSettingsStore } from '../settings/store';
import { colors, headerScreenOptions, navigationTheme } from '../theme';

// Appelés hors du composant, comme le recommande Expo : sinon l'écran de démarrage peut déjà être caché.
SplashScreen.preventAutoHideAsync().catch(() => {
  // Sans écran de démarrage à retenir, l'appli s'affiche simplement dès qu'elle est prête.
});
SystemUI.setBackgroundColorAsync(colors.background).catch(() => {
  // Le fond natif est déjà noir (`backgroundColor` dans app.json) : rien d'autre à faire.
});

export default function RootLayout() {
  const [fontsLoaded, fontError] = useFonts(fontMap);
  const settingsLoaded = useSettingsStore((state) => state.settings !== undefined);
  const loadSettings = useSettingsStore((state) => state.load);
  // Si la police ne se charge pas, l'appli s'affiche quand même avec la police du système.
  const ready = (fontsLoaded || fontError !== null) && settingsLoaded;

  // Lecture synchrone : les écrans savent dès leur premier rendu si les réglages sont complets.
  useEffect(() => {
    loadSettings();
  }, [loadSettings]);

  useEffect(() => {
    if (ready) SplashScreen.hide();
  }, [ready]);

  if (!ready) return null;

  return (
    <ThemeProvider value={navigationTheme}>
      <StatusBar style="light" />
      <Stack screenOptions={headerScreenOptions}>
        <Stack.Screen name="settings" options={{ title: 'Réglages' }} />
      </Stack>
    </ThemeProvider>
  );
}
