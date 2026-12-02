/**
 * Variables of `apps/mobile/.env` (see `.env.example`). Expo writes every `EXPO_PUBLIC_…` value
 * as is into the app when it is built, where anyone can read it: none of them may hold a secret.
 */
declare namespace NodeJS {
  interface ProcessEnv {
    /** Server address offered in the Settings while no complete settings are saved (`src/settings/defaultServerUrl.ts`). */
    EXPO_PUBLIC_DEFAULT_SERVER_URL?: string;
  }
}
