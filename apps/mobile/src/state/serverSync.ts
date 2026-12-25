import { syncMailAlerts } from '../mail/app';
import { syncAppReminders, syncBriefing, syncTrainingReview } from '../reminders/app';
import { syncAppUpdates } from '../updates/app';
import { useVoiceStore } from './voice';
import { sendWaitingMessages } from './waitingSender';

/**
 * What follows the server again once it can be reached: back to the foreground, and the server
 * found again after it was unreachable (#520) — the queues kept offline leave then, without
 * waiting for the next return to the foreground. The notifications of the reminders, of the
 * review (#336) and of the briefing (#385), the mails (#443), a new version of the app (#509),
 * the voice services (#413), and the messages to Murphy written without the network (#463). Each
 * one never throws: its failure waits for the next call.
 */
export function syncWithServer(): void {
  void syncAppReminders();
  void syncTrainingReview();
  void syncBriefing();
  void syncMailAlerts();
  void syncAppUpdates();
  void useVoiceStore.getState().refresh();
  void sendWaitingMessages();
}
