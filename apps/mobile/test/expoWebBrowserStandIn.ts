/**
 * The stand-in of `expo-web-browser`, mapped onto the module by jest.config.js
 * (`moduleNameMapper`): the real one opens a tab of the phone's browser, which does not exist
 * under Jest. What the app opens is kept in memory; the answer is the test's, by default the tab
 * closed without a return (`dismiss`), as the real one answers on Android.
 */

type AuthSessionResult =
  { type: 'success'; url: string } | { type: 'cancel' | 'dismiss' | 'opened' | 'locked' };

export const WebBrowserResultType = {
  CANCEL: 'cancel',
  DISMISS: 'dismiss',
  OPENED: 'opened',
  LOCKED: 'locked',
} as const;

const dismissed = (): Promise<AuthSessionResult> => Promise.resolve({ type: 'dismiss' });

/** What the app opened since the last reset, and how the next sessions end. */
const memory = {
  opened: [] as { url: string; redirectUrl: string | null | undefined }[],
  answer: dismissed as (url: string) => Promise<AuthSessionResult>,
};

/** Empties the stand-in between tests. */
export function resetExpoWebBrowser(): void {
  memory.opened.length = 0;
  memory.answer = dismissed;
}

export function openAuthSessionAsync(
  url: string,
  redirectUrl?: string | null,
): Promise<AuthSessionResult> {
  memory.opened.push({ url, redirectUrl });
  return memory.answer(url);
}

/** The memory of the stand-in, for the tests that read what the app opened, or answer it. */
export const expoWebBrowserMemory = memory;
