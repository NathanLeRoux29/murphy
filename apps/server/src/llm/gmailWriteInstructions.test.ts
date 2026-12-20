import { DEFAULT_PERSONALITY } from '@murphy/shared';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, onTestFinished } from 'vitest';
import { createDb } from '../db/client.js';
import {
  GMAIL_DRAFT_TOOL_NAME,
  GMAIL_ORGANIZE_TOOL_NAME,
  GMAIL_SEND_TOOL_NAME,
} from '../tools/gmailWrite.js';
import {
  CALCULATE_INSTRUCTIONS,
  CALENDAR_INSTRUCTIONS,
  chatInstructions,
  GMAIL_INSTRUCTIONS,
  LISTS_INSTRUCTIONS,
  REMINDERS_INSTRUCTIONS,
  REPORT_ISSUE_INSTRUCTIONS,
} from './chatInstructions.js';
import { GMAIL_WRITE_INSTRUCTIONS } from './gmailWriteInstructions.js';

const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));

describe('GMAIL_WRITE_INSTRUCTIONS', () => {
  function instructions(gmail: boolean, gmailWrite: boolean | undefined): string {
    const db = createDb(':memory:', { migrationsFolder });
    onTestFinished(() => {
      db.close();
    });
    return chatInstructions(db, {
      webSearch: false,
      conversationSearch: false,
      calendar: true,
      reportIssue: true,
      gmail,
      gmailWrite,
    });
  }

  it('come right after the rules of Gmail, before report_issue, when its writes are offered', () => {
    expect(instructions(true, true)).toBe(
      [
        DEFAULT_PERSONALITY,
        CALCULATE_INSTRUCTIONS,
        LISTS_INSTRUCTIONS,
        REMINDERS_INSTRUCTIONS,
        CALENDAR_INSTRUCTIONS,
        GMAIL_INSTRUCTIONS,
        GMAIL_WRITE_INSTRUCTIONS,
        REPORT_ISSUE_INSTRUCTIONS,
      ].join('\n\n'),
    );
    expect(instructions(true, false)).not.toContain(GMAIL_WRITE_INSTRUCTIONS);
    expect(instructions(true, undefined)).not.toContain(GMAIL_WRITE_INSTRUCTIONS);
    // Without Gmail, its line saying it is not wired, and none of the writes.
    expect(instructions(false, true)).not.toContain(GMAIL_WRITE_INSTRUCTIONS);
  });

  it('name the three tools, each write by a card', () => {
    for (const name of [GMAIL_DRAFT_TOOL_NAME, GMAIL_SEND_TOOL_NAME, GMAIL_ORGANIZE_TOOL_NAME]) {
      expect(GMAIL_WRITE_INSTRUCTIONS).toContain(name);
    }
    expect(GMAIL_WRITE_INSTRUCTIONS).toContain('carte');
  });
});
