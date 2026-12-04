import { AccessibilityInfo } from 'react-native';

/**
 * Said to screen readers politely, after what is being said: an announcement never cuts another
 * one. The tool steps of a reply and the line « Murphy a retenu » use it.
 */
export function announcePolitely(text: string): void {
  AccessibilityInfo.announceForAccessibilityWithOptions(text, { queue: true });
}
