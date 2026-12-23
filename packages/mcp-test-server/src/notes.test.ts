import { describe, expect, it } from 'vitest';

import { callNotesTool, createNotesState, listedTools } from './notes.ts';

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
});
