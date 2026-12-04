import { router } from 'expo-router';

/**
 * Opens the Mémoire screen over the screen on show: from Réglages (« Mémoire  N / 100 »), and
 * from the panel of the line « Murphy a retenu » (« Voir toute la mémoire »). Back
 * returns there.
 */
export function openMemory(): void {
  router.push('/memory');
}
