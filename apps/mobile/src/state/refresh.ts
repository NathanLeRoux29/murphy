import { useSettingsStore } from '../settings/store';
import { useConversationStore } from './conversations';
import { useMessageStore } from './messages';

/**
 * Reads the conversation list and the open conversation again: back to the foreground, menu
 * opened. The open conversation is not read during a reply. Without settings (first launch),
 * nothing is read: the server is unknown.
 */
export async function refresh(): Promise<void> {
  if (useSettingsStore.getState().settings == null) return;
  await Promise.all([
    useConversationStore.getState().refreshList(),
    useMessageStore.getState().reload(),
  ]);
}
