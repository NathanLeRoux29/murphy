import { router } from 'expo-router';

/**
 * Opens the Mémoire screen over the screen on show: from Réglages (« Mémoire  N / 100 »), and
 * later from the panel of the line « Murphy a retenu » (« Voir toute la mémoire », #163). Back
 * returns there.
 */
export function openMemory(): void {
  router.push('/memory');
}
