import { storedSourceUrls } from '../db/storedSources.js';
import type { DocumentExtractor } from '../documents/extraction.js';
import type { WritableCalendarClient } from '../google/calendar.js';
import type { GmailClient } from '../google/gmail.js';
import { createCalculateTool } from './calculate.js';
import type { CurrencyRatesService } from './currencyRates.js';
import { createCalendarEventsTool } from './calendarEvents.js';
import { withSessionCreation, withSessionUnlinking } from './calendarSessions.js';
import {
  createCalendarCreateTool,
  createCalendarDeleteTool,
  createCalendarUpdateTool,
} from './calendarWrite.js';
import { createDateTimeTool } from './date.js';
import { createDocumentsTool } from './documents.js';
import type { GmailAccount } from './gmailCommon.js';
import { createGmailReadTools } from './gmailRead.js';
import { createGmailWriteTools } from './gmailWrite.js';
import type { IssueTracker } from './github.js';
import { createListsTool } from './lists.js';
import { createListsDeleteTool } from './listsDelete.js';
import { createMemoryTool } from './memory.js';
import { createReadPageTool } from './readPage.js';
import { createRemindersTool } from './reminders.js';
import { createTimersTool } from './timers.js';
import { createTrainingPainTool } from './trainingPain.js';
import { createTrainingPhasesTool } from './trainingPhases.js';
import { createTrainingProgramTool, createTrainingWeekTool } from './trainingPlan.js';
import { createExerciseSearchTool, createTrainingReadTool } from './trainingRead.js';
import { createTrainingLogTool, createTrainingSessionChangeTool } from './trainingSession.js';
import { createToolRegistry, type ToolRegistry } from './registry.js';
import { createReportIssueTool } from './reportIssue.js';
import { createSearchConversationsTool } from './searchConversations.js';
import { createWebSearchTool, type WebSearchServices } from './webSearch.js';

/**
 * The owner's Gmail for its tools: the client, the reader of the documents for the attachments,
 * and the address of the account for the links of the cards (one for every tool of Gmail).
 */
interface GmailServices {
  client: GmailClient;
  documents: DocumentExtractor;
  account: GmailAccount;
}

/**
 * The services Murphy's tools run on. Without `web`, there is no web search nor page read at all;
 * without `issues` (the repository's, on GitHub), no `report_issue`; without `calendar` (the
 * owner's Google Calendar), neither `calendar_events` nor the three writes of the agenda; without
 * `gmail` (the owner's Gmail, of the same connection), none of the tools of Gmail; without
 * `rates` (the daily file of the ECB), `calculate` knows no currency.
 */
export interface ToolServices {
  web?: WebSearchServices | undefined;
  issues?: IssueTracker | undefined;
  calendar?: WritableCalendarClient | undefined;
  gmail?: GmailServices | undefined;
  rates?: CurrencyRatesService | undefined;
  /** Where a breakdown of a tool that relies on the base alone is told (`documents`). */
  log?: { warn(details: object, message: string): void } | undefined;
  /**
   * Google can be connected again from the app (`appConnectReady`): the tools of the agenda and
   * of Gmail send the owner to Réglages › Google when the access is lost, else to the PC (#570).
   */
  googleAppConnect?: boolean | undefined;
}

/**
 * Murphy's tools. The services are given by the caller: SearXNG and the page reader in production,
 * fakes in the tests, which never reach the network. No weather tool: the weather comes from web
 * search (`WEB_SEARCH_INSTRUCTIONS`). The calculation, the search in the earlier conversations,
 * the documents of the conversation, the memory, the lists and the training are always there: they run on nothing but themselves and
 * the database.
 */
export function createProductionTools({
  web,
  issues,
  calendar,
  gmail,
  rates,
  log,
  googleAppConnect: appConnect = false,
}: ToolServices): ToolRegistry {
  return createToolRegistry([
    createDateTimeTool(),
    createCalculateTool({ ...(rates === undefined ? {} : { rates }) }),
    createSearchConversationsTool(),
    // Offered only in a conversation that holds documents (`streamAssistantReply`).
    createDocumentsTool({ log }),
    createMemoryTool(),
    createListsTool(),
    createListsDeleteTool(),
    createRemindersTool(),
    createTimersTool(),
    createTrainingReadTool(),
    createExerciseSearchTool(),
    createTrainingProgramTool(),
    createTrainingWeekTool(),
    createTrainingPhasesTool(),
    createTrainingSessionChangeTool(),
    createTrainingLogTool(),
    createTrainingPainTool(),
    ...(calendar === undefined
      ? []
      : [
          createCalendarEventsTool({ calendar, appConnect }),
          // The events of the sessions of the training are tied to them (#337).
          withSessionCreation(createCalendarCreateTool({ calendar, appConnect }), calendar, {
            appConnect,
          }),
          withSessionUnlinking(createCalendarUpdateTool({ calendar, appConnect }), 'update'),
          withSessionUnlinking(createCalendarDeleteTool({ calendar, appConnect }), 'delete'),
        ]),
    // Offered only while the connection holds the right of Gmail (`streamAssistantReply`): the
    // reads, then the writes (a draft, a mail sent, mails tidied, each one by a card).
    ...(gmail === undefined
      ? []
      : [
          ...createGmailReadTools({
            gmail: gmail.client,
            documents: gmail.documents,
            account: gmail.account,
            appConnect,
          }),
          ...createGmailWriteTools({ gmail: gmail.client, account: gmail.account, appConnect }),
        ]),
    // Together or not at all: the rules of both come with web_search (`chatInstructions`).
    // read_page may also open again the sources stored with the conversation's replies.
    ...(web === undefined
      ? []
      : [createWebSearchTool(web), createReadPageTool({ ...web, storedSourceUrls })]),
    ...(issues === undefined ? [] : [createReportIssueTool({ tracker: issues })]),
  ]);
}
