import { storedSourceUrls } from '../db/storedSources.js';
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
import { createGmailWriteTools } from './gmailWrite.js';
import type { IssueTracker } from './github.js';
import { createListsTool } from './lists.js';
import { createListsDeleteTool } from './listsDelete.js';
import { createMemoryTool } from './memory.js';
import { createReadPageTool } from './readPage.js';
import { createRemindersTool } from './reminders.js';
import { createTimersTool } from './timers.js';
import { createTrainingPainTool } from './trainingPain.js';
import { createTrainingProgramTool, createTrainingWeekTool } from './trainingPlan.js';
import { createExerciseSearchTool, createTrainingReadTool } from './trainingRead.js';
import { createTrainingLogTool, createTrainingSessionChangeTool } from './trainingSession.js';
import { createToolRegistry, type ToolRegistry } from './registry.js';
import { createReportIssueTool } from './reportIssue.js';
import { createSearchConversationsTool } from './searchConversations.js';
import { createWebSearchTool, type WebSearchServices } from './webSearch.js';

/**
 * The services Murphy's tools run on. Without `web`, there is no web search nor page read at all;
 * without `issues` (the repository's, on GitHub), no `report_issue`; without `calendar` (the
 * owner's Google Calendar), neither `calendar_events` nor the three writes of the agenda; without
 * `rates` (the daily file of the ECB), `calculate` knows no currency; without `gmail` (the owner's
 * Gmail), none of its writes.
 */
export interface ToolServices {
  web?: WebSearchServices | undefined;
  issues?: IssueTracker | undefined;
  calendar?: WritableCalendarClient | undefined;
  gmail?: GmailClient | undefined;
  rates?: CurrencyRatesService | undefined;
  /** Where a breakdown of a tool that relies on the base alone is told (`documents`). */
  log?: { warn(details: object, message: string): void } | undefined;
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
    createTrainingSessionChangeTool(),
    createTrainingLogTool(),
    createTrainingPainTool(),
    ...(calendar === undefined
      ? []
      : [
          createCalendarEventsTool({ calendar }),
          // The events of the sessions of the training are tied to them (#337).
          withSessionCreation(createCalendarCreateTool({ calendar }), calendar),
          withSessionUnlinking(createCalendarUpdateTool({ calendar }), 'update'),
          withSessionUnlinking(createCalendarDeleteTool({ calendar }), 'delete'),
        ]),
    // The writes of Gmail: a draft, a mail sent, mails tidied, each one by a card.
    ...(gmail === undefined ? [] : createGmailWriteTools({ gmail })),
    // Together or not at all: the rules of both come with web_search (`chatInstructions`).
    // read_page may also open again the sources stored with the conversation's replies.
    ...(web === undefined
      ? []
      : [createWebSearchTool(web), createReadPageTool({ ...web, storedSourceUrls })]),
    ...(issues === undefined ? [] : [createReportIssueTool({ tracker: issues })]),
  ]);
}
