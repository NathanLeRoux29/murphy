import { describe, expect, it } from 'vitest';

import { ProtocolError } from '@modelcontextprotocol/server';

import {
  callNotesTool,
  createNotesState,
  HEADER_MISMATCH_CODE,
  HEADER_MISMATCH_WORD,
  listedTools,
} from './notes.ts';

const SIGNAL = new AbortController().signal;

describe('callNotesTool', () => {
  it('exports the notes once note_export appeared', async () => {
    const state = createNotesState();
    state.scenarios.add('new-tool');
    expect(listedTools(state).map((tool) => tool.name)).toContain('note_export');
    const result = await callNotesTool(state, 'note_export', {}, SIGNAL);
    expect(JSON.stringify(result.content)).toContain('Idées de cadeaux');
  });

  it('answers an error for a note it does not know', async () => {
    const result = await callNotesTool(createNotesState(), 'note_delete', { id: 99 }, SIGNAL);
    expect(result).toMatchObject({ isError: true });
  });

  it('takes a note without tags nor pin, and counts every call', async () => {
    const state = createNotesState();
    await callNotesTool(state, 'note_create', { title: 7, tags: 'vélo' }, SIGNAL);
    expect(state.notes.at(-1)).toMatchObject({ title: '', text: '', tags: [], pinned: false });
    const none = await callNotesTool(state, 'notes_search', { query: 'introuvable' }, SIGNAL);
    expect(none.content).toEqual([{ type: 'text', text: 'Aucune note trouvée.' }]);
    expect(state.calls).toBe(2);
  });

  it('answers the refusal of a mismatched header on its word, as a modern server would', async () => {
    const state = createNotesState();
    const call = callNotesTool(state, 'notes_search', { query: HEADER_MISMATCH_WORD }, SIGNAL);
    await expect(call).rejects.toBeInstanceOf(ProtocolError);
    await expect(call).rejects.toMatchObject({ code: HEADER_MISMATCH_CODE });
    expect(state.calls).toBe(1);
  });

  it('keeps the arguments of every call, as received', async () => {
    const state = createNotesState();
    await callNotesTool(state, 'notes_search', { query: 'vélo', extra: { a: 1 } }, SIGNAL);
    expect(state.received).toEqual([
      { name: 'notes_search', args: { query: 'vélo', extra: { a: 1 } } },
    ]);
  });

  it('starts without any listing of the tools counted', () => {
    expect(createNotesState().listings).toBe(0);
  });
});
