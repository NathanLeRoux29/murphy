// Une importation par graisse : l'index du paquet ferait embarquer les 14 fichiers de la famille.
import { PlusJakartaSans_400Regular } from '@expo-google-fonts/plus-jakarta-sans/400Regular';
import { PlusJakartaSans_500Medium } from '@expo-google-fonts/plus-jakarta-sans/500Medium';
import { PlusJakartaSans_600SemiBold } from '@expo-google-fonts/plus-jakarta-sans/600SemiBold';
import { PlusJakartaSans_700Bold } from '@expo-google-fonts/plus-jakarta-sans/700Bold';
import { PlusJakartaSans_800ExtraBold } from '@expo-google-fonts/plus-jakarta-sans/800ExtraBold';
import { useFonts } from 'expo-font';
import { DarkTheme, Stack, type Theme, ThemeProvider } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import * as SystemUI from 'expo-system-ui';
import { useEffect } from 'react';

import { colors, fontFamily } from '../theme';

// Appelés hors du composant, comme le recommande Expo : sinon l'écran de démarrage peut déjà être caché.
void SplashScreen.preventAutoHideAsync();
void SystemUI.setBackgroundColorAsync(colors.background);

const fonts = {
  [fontFamily.regular]: PlusJakartaSans_400Regular,
  [fontFamily.medium]: PlusJakartaSans_500Medium,
  [fontFamily.semiBold]: PlusJakartaSans_600SemiBold,
  [fontFamily.bold]: PlusJakartaSans_700Bold,
  [fontFamily.extraBold]: PlusJakartaSans_800ExtraBold,
};

// La graisse est portée par le nom de la police : `fontWeight: 'normal'` évite qu'Android la grossisse encore.
const navigationTheme: Theme = {
  ...DarkTheme,
  colors: {
    primary: colors.accent,
    background: colors.background,
    card: colors.background,
    text: colors.textStrong,
    border: colors.border,
    notification: colors.danger,
  },
  fonts: {
    regular: { fontFamily: fontFamily.regular, fontWeight: 'normal' },
    medium: { fontFamily: fontFamily.medium, fontWeight: 'normal' },
    bold: { fontFamily: fontFamily.semiBold, fontWeight: 'normal' },
    heavy: { fontFamily: fontFamily.bold, fontWeight: 'normal' },
  },
};

export default function RootLayout() {
  const [fontsLoaded, fontError] = useFonts(fonts);
  // Si la police ne se charge pas, l'appli s'affiche quand même avec la police du système.
  const ready = fontsLoaded || fontError !== null;

  useEffect(() => {
    if (ready) SplashScreen.hide();
  }, [ready]);

  if (!ready) return null;

  return (
    <ThemeProvider value={navigationTheme}>
      <StatusBar style="light" />
      <Stack
        screenOptions={{
          headerStyle: { backgroundColor: colors.background },
          headerTintColor: colors.textStrong,
          headerTitleStyle: { fontFamily: fontFamily.semiBold },
        }}
      />
    </ThemeProvider>
  );
}
