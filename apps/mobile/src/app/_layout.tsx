import { useFonts } from 'expo-font';
import { Redirect, router, Stack, ThemeProvider, usePathname, useSegments } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import * as SystemUI from 'expo-system-ui';
import { useCallback, useEffect, useState } from 'react';
import { AppState } from 'react-native';

import type { Settings } from '../api/client';
import { offlineBannerLayout } from '../components/OfflineBanner';
import { AppUpdateSheet } from '../components/AppUpdateSheet';
import { Notice } from '../components/Notice';
import { StartupSplash } from '../components/StartupSplash';
import { useTrainingReplay } from '../components/useTrainingReplay';
import { fontMap } from '../fonts';
import { useSettingsStore } from '../settings/store';
import { useShareReceiver } from '../share/useShareReceiver';
import {
  handleInitialResponse,
  setBriefingOpener,
  setAppUpdateOpener,
  setMailAlertsOpener,
  setPainsMorningOpener,
  setSessionDoneOpener,
  setWeekReviewOpener,
  startReminders,
  syncAppReminders,
  syncBriefing,
  syncMeals,
  syncTrainingReview,
} from '../reminders/app';
import { syncMailAlerts } from '../mail/app';
import { installAppUpdate, syncAppUpdates } from '../updates/app';
import { openBriefing } from '../state/briefing';
import { listenForeground, useConversationStore } from '../state/conversations';
import { openMailAlerts } from '../state/mailAlerts';
import { useMessageStore } from '../state/messages';
import { refresh } from '../state/refresh';
import { syncWithServer } from '../state/serverSync';
import { sendWaitingMessages } from '../state/waitingSender';
import { openTrainingTurn } from '../state/trainingTurn';
import { useVoiceStore } from '../state/voice';
import { colors, headerScreenOptions, navigationTheme } from '../theme';

// Appelés hors du composant, comme le recommande Expo : sinon l'écran de démarrage peut déjà être caché.
SplashScreen.preventAutoHideAsync().catch(() => {
  // Sans écran de démarrage à retenir, l'appli s'affiche simplement dès qu'elle est prête.
});
SystemUI.setBackgroundColorAsync(colors.background).catch(() => {
  // Le fond natif est déjà noir (`backgroundColor` dans app.json) : rien d'autre à faire.
});
// Le toucher du bilan de la semaine (#336) ouvre la discussion de la semaine et y lance le bilan :
// branché ici, avant la réponse initiale d'une appli ouverte par la notification.
setWeekReviewOpener(() => openTrainingTurn({ reason: 'week-review' }));
// Le toucher du lendemain matin d'une séance (#528), ou son « Moins bien », ouvre la discussion de
// la séance, où Murphy demande comment vont les douleurs.
setPainsMorningOpener((turn) => openTrainingTurn(turn));
// Un ressenti donné sans réseau, parti de la file au retour du réseau (#463) : Murphy réagit dans
// la discussion de la séance, comme après la réponse de l'écran du ressenti.
setSessionDoneOpener((sessionId) => openTrainingTurn({ reason: 'session-done', sessionId }));
// Le toucher du briefing du matin (#386) ouvre la discussion du jour, et y lance le briefing s'il
// n'est pas encore rédigé.
setBriefingOpener(openBriefing);
// Le toucher des mails importants (#443) ouvre la discussion du lot, et y lance le tour de Murphy.
setMailAlertsOpener(openMailAlerts);
// Le toucher d'une mise à jour prête (#509), ou son bouton « Installer », ouvre l'installation.
setAppUpdateOpener(installAppUpdate);

/**
 * Reads the conversation list once the settings are known and after each change of the settings;
 * reads it again with the open conversation each time the app comes back to the foreground.
 */
function useRefresh(settings: Settings | null | undefined): void {
  useEffect(() => {
    if (settings != null) {
      void useConversationStore.getState().refreshList();
      // Les notifications programmées suivent ce que le serveur garde (#281), le bilan aussi (#336),
      // et le briefing du matin (#385).
      void syncAppReminders();
      void syncTrainingReview();
      void syncBriefing();
      // Les notifications de la Cuisine (#602).
      void syncMeals();
      // La tâche de fond des mails importants suit l'interrupteur, et une relève part tout de
      // suite (#443).
      void syncMailAlerts();
      // Une nouvelle version de l'appli (#509) : à l'ouverture, puis une fois par heure au plus.
      void syncAppUpdates();
      // Le micro et le haut-parleur suivent les services vocaux du serveur (#413) : relus sans le
      // cache, le serveur a pu changer avec les réglages.
      void useVoiceStore.getState().refresh({ force: true });
      // Les messages à Murphy écrits sans réseau partent (#463).
      void sendWaitingMessages();
    }
  }, [settings]);
  useEffect(() => {
    // Les canaux, les boutons et l'écoute des touches : une seule fois par lancement.
    startReminders();
  }, []);
  useEffect(
    () =>
      listenForeground(
        AppState,
        () => {
          useMessageStore.getState().resumeActionWatch('background');
          void refresh();
          // Les mêmes synchronisations qu'après une reconnexion (#520).
          syncWithServer();
        },
        // In the background, a running action is no longer read again: it is at the return.
        () => {
          useMessageStore.getState().pauseActionWatch('background');
        },
      ),
    [],
  );
}

const SETTINGS_PATH = '/settings';

/**
 * Answers the failures of any call to the server (`reportFailure`): a refused access code opens
 * Réglages, with « Code d'accès incorrect. », unless they are open; a conversation deleted
 * elsewhere leads back to the opening screen when it is the one on screen. Waits until the screens
 * are `shown`: a failure that comes earlier is answered then.
 */
function useFailureRedirects(shown: boolean): void {
  const redirect = useConversationStore((state) => state.redirect);
  const pathname = usePathname();

  useEffect(() => {
    if (!shown || redirect === null) return;
    // Under Réglages, the conversation on screen is not known: the redirect waits until they close.
    if (redirect.kind === 'not_found' && pathname === SETTINGS_PATH) return;
    useConversationStore.getState().clearRedirect();
    if (redirect.kind === 'unauthorized') {
      // Singular: Réglages already open stay as they are, with what is being typed, and a second
      // refusal answered before the path changes does not stack a second Réglages screen.
      router.push(
        { pathname: SETTINGS_PATH, params: { error: 'unauthorized' } },
        { dangerouslySingular: true },
      );
    } else if (pathname === `/c/${redirect.conversationId}`) {
      router.replace('/');
    }
  }, [shown, redirect, pathname]);
}

export default function RootLayout() {
  const [fontsLoaded, fontError] = useFonts(fontMap);
  const settings = useSettingsStore((state) => state.settings);
  const settingsLoaded = settings !== undefined;
  const settingsMissing = settings === null;
  const segments = useSegments();
  const loadSettings = useSettingsStore((state) => state.load);
  const offline = useConversationStore((state) => state.connectivity === 'offline');
  // Si la police ne se charge pas, l'appli s'affiche quand même avec la police du système.
  const ready = (fontsLoaded || fontError !== null) && settingsLoaded;
  // Le clin d'œil du démarrage : monté une seule fois par lancement à froid, jamais au retour
  // depuis l'arrière-plan (le composant n'est pas remonté, il ne rejoue donc jamais).
  const [startupDone, setStartupDone] = useState(false);
  const finishStartup = useCallback(() => {
    setStartupDone(true);
  }, []);

  // Lecture synchrone : les écrans savent dès leur premier rendu si les réglages sont complets.
  useEffect(() => {
    loadSettings();
  }, [loadSettings]);

  useRefresh(settings);
  // Ce qui attend dans la file de l'entraînement part de lui-même, où que l'on soit (#463).
  useTrainingReplay();
  // The stack is rendered once ready, and with the settings: the redirect to Réglages comes first.
  useFailureRedirects(ready && !settingsMissing);
  // « Partager vers Murphy » (#400): the files shared lead to « Nouvelle discussion » once the
  // screens are there, settings included.
  useShareReceiver(ready && !settingsMissing);
  // The touch that opened the app (the body of a notification) is answered once the screens are
  // ready to receive the navigation; unmounted, they no longer take one (#434).
  useEffect(() => (ready ? handleInitialResponse() : undefined), [ready]);

  if (!ready) return null;

  // Premier lancement, ou réglages incomplets : toute route autre que les Réglages (accueil, lien
  // profond vers une conversation…) mène aux Réglages. La pile n'est pas rendue entre-temps, donc
  // l'écran demandé n'est jamais monté sans réglages. `Stack.Protected` ne garderait que les écrans
  // nommés ici : une route oubliée dans la liste resterait ouverte.
  const screens =
    settingsMissing && segments[0] !== 'settings' ? (
      <Redirect href="/settings" />
    ) : (
      <ThemeProvider value={navigationTheme}>
        <StatusBar style="light" />
        <Stack screenOptions={headerScreenOptions} layout={offlineBannerLayout}>
          {/* The side menu, over the opening screen and the conversations, which draw their own header. */}
          <Stack.Screen name="(drawer)" options={{ headerShown: false }} />
          <Stack.Screen
            name="settings"
            options={{
              title: 'Réglages',
              // Android: the native header takes the status bar's height from the window, not from
              // the safe-area context. Under the offline banner, which already takes it, it must not.
              unstable_nativeProps: { headerConfig: { disableTopInsetApplication: offline } },
            }}
          />
          <Stack.Screen
            name="personality"
            options={{
              title: 'Personnalité',
              // Same reason as the settings screen: under the offline banner, the native header
              // would take the status bar's height a second time.
              unstable_nativeProps: { headerConfig: { disableTopInsetApplication: offline } },
            }}
          />
          <Stack.Screen
            name="memory"
            options={{
              title: 'Mémoire',
              // Same reason as the settings screen.
              unstable_nativeProps: { headerConfig: { disableTopInsetApplication: offline } },
            }}
          />
          <Stack.Screen
            name="reminders"
            // La page dessine son en-tête : le retour, « Rappels » et « Nouveau rappel » (#282).
            options={{ headerShown: false }}
          />
          <Stack.Screen
            name="lists/[id]"
            options={{
              // La page dessine elle-même son en-tête (le nom de la liste, relu à chaque rendu,
              // et le bouton « Menu de la liste »), comme les écrans du menu de côté : sous la
              // barre d'état, pas de second bandeau natif.
              headerShown: false,
            }}
          />
          <Stack.Screen
            name="recipes/index"
            // La page Cuisine dessine son en-tête : le retour et « Cuisine » (#586).
            options={{ headerShown: false }}
          />
          <Stack.Screen
            name="recipes/[id]"
            // Une recette dessine son en-tête : le retour et le crayon « Modifier ».
            options={{ headerShown: false }}
          />
          <Stack.Screen
            name="recipes/[id]/cook"
            // Le mode cuisine dessine son en-tête : la croix, le titre et les parts, le haut-parleur.
            options={{ headerShown: false }}
          />
          <Stack.Screen
            name="recipes/settings"
            options={{
              title: 'Réglages de la Cuisine',
              // Same reason as the settings screen.
              unstable_nativeProps: { headerConfig: { disableTopInsetApplication: offline } },
            }}
          />
          <Stack.Screen
            name="recipes/shopping"
            // « Faire les courses » dessine son en-tête : la croix et son titre (#601).
            options={{ headerShown: false }}
          />
          <Stack.Screen
            name="recipes/edit"
            // Le formulaire dessine son en-tête : la croix, son titre et « Garder ».
            options={{ headerShown: false }}
          />
          <Stack.Screen
            name="exercises/[id]"
            // La fiche dessine son en-tête : le nom de l'exercice, sur deux lignes au besoin.
            options={{ headerShown: false }}
          />
          <Stack.Screen
            name="sessions/[id]"
            // La séance dessine son en-tête : son titre et le menu ⋮.
            options={{ headerShown: false }}
          />
          <Stack.Screen
            name="feeling/[id]"
            // « C’était comment ? » dessine son en-tête, comme la séance.
            options={{ headerShown: false }}
          />
          <Stack.Screen
            name="progress/index"
            // Les progrès dessinent leur en-tête, comme la fiche d'un exercice.
            options={{ headerShown: false }}
          />
          <Stack.Screen
            name="progress/[key]"
            // Les progrès d'un exercice dessinent leur en-tête : son nom.
            options={{ headerShown: false }}
          />
          <Stack.Screen
            name="progress/run"
            // Les progrès de la course dessinent leur en-tête, comme les autres.
            options={{ headerShown: false }}
          />
          <Stack.Screen
            name="briefing-settings"
            options={{
              title: 'Briefing du matin',
              // Same reason as the settings screen.
              unstable_nativeProps: { headerConfig: { disableTopInsetApplication: offline } },
            }}
          />
          <Stack.Screen
            name="google-settings"
            options={{
              title: 'Google',
              // Same reason as the settings screen.
              unstable_nativeProps: { headerConfig: { disableTopInsetApplication: offline } },
            }}
          />
          <Stack.Screen
            name="services"
            options={{
              title: 'Services',
              // Same reason as the settings screen.
              unstable_nativeProps: { headerConfig: { disableTopInsetApplication: offline } },
            }}
          />
          <Stack.Screen
            name="services/add"
            options={{
              title: 'Ajouter un serveur',
              // Same reason as the settings screen.
              unstable_nativeProps: { headerConfig: { disableTopInsetApplication: offline } },
            }}
          />
          <Stack.Screen
            name="services/[id]"
            options={{
              // Le titre est le nom du serveur, posé par l'écran une fois lu.
              title: '',
              // Same reason as the settings screen.
              unstable_nativeProps: { headerConfig: { disableTopInsetApplication: offline } },
            }}
          />
          <Stack.Screen
            name="voice-settings"
            options={{
              title: 'Voix',
              // Same reason as the settings screen.
              unstable_nativeProps: { headerConfig: { disableTopInsetApplication: offline } },
            }}
          />
          <Stack.Screen
            name="hands-free"
            // Plein écran par-dessus la discussion (#415) : il dessine tout, sans bandeau natif.
            options={{ headerShown: false, animation: 'fade' }}
          />
          <Stack.Screen
            name="mails/[batch]"
            // Le lien d'un lot de mails importants (#444) ne dessine rien et repart aussitôt.
            options={{ headerShown: false, animation: 'none' }}
          />
          <Stack.Screen
            name="credits"
            options={{
              title: 'Crédits',
              // Same reason as the settings screen.
              unstable_nativeProps: { headerConfig: { disableTopInsetApplication: offline } },
            }}
          />
        </Stack>
      </ThemeProvider>
    );

  // L'écran de démarrage dessiné par l'appli recouvre les écrans une fois prêts : il cache l'écran
  // natif lui-même (`StartupSplash`), joue le clin d'œil et s'efface vers l'appli (#267).
  return (
    <>
      {screens}
      {/* Le message d'une action finie (« 6 ajoutés, 1 mis à jour », #601), par-dessus tout écran. */}
      {!settingsMissing && <Notice />}
      {/* L'explication avant le réglage d'Android des installations (#509), par-dessus tout écran. */}
      <AppUpdateSheet />
      {!startupDone && <StartupSplash onDone={finishStartup} />}
    </>
  );
}
