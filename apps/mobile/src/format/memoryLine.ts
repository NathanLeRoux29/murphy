import type { ChatMemoryEvent } from '../state/messages';
import { originLabel } from './memory';

/** What the line « Murphy a retenu » says of one event: in bold, then the fact, then its notes. */
export interface MemoryLineParts {
  /** « Murphy a retenu », « Tu as supprimé »…: in bold, followed by « : ». */
  lead: string;
  /** The fact. */
  text: string;
  /** After the fact, quieter: « (avant : …) », « (pour faire de la place) », « · Dit par toi ». */
  notes: string[];
  /** The fact is gone: struck out for the eye; screen readers hear the verb only. */
  struck: boolean;
  /** What screen readers say: the whole line, in words. */
  label: string;
}

/** « Dit par toi » read in the middle of a sentence: « dit par toi ». */
function inSentence(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1);
}

/** The line as Murphy left it, or as an undo left it. */
function baseLine(event: ChatMemoryEvent): Omit<MemoryLineParts, 'label'> & { said: string[] } {
  switch (event.kind) {
    case 'saved':
      return event.undone
        ? { lead: 'Tu as annulé', text: event.text, notes: [], said: [], struck: true }
        : { lead: 'Murphy a retenu', text: event.text, notes: [], said: [], struck: false };
    case 'updated':
      return event.undone
        ? { lead: 'Mise à jour annulée', text: event.previous, notes: [], said: [], struck: false }
        : {
            lead: 'Murphy a mis à jour',
            text: event.text,
            notes: [`(avant : ${event.previous})`],
            said: [`avant : ${event.previous}`],
            struck: false,
          };
    case 'forgotten': {
      if (event.undone)
        return { lead: 'Remis en mémoire', text: event.text, notes: [], said: [], struck: false };
      const room = event.reason === 'make_room';
      return {
        lead: 'Murphy a oublié',
        text: event.text,
        notes: room ? ['(pour faire de la place)'] : [],
        said: room ? ['pour faire de la place'] : [],
        struck: true,
      };
    }
  }
}

/**
 * What the line says of an event: what Murphy did (« Murphy a retenu : Habite à Annecy »), what
 * an undo did (« Mise à jour annulée : … »), or what the owner did from the line since (a fact
 * deleted, « Tu as supprimé : … »; a fact corrected, its new text and origin, as in the mockup).
 */
export function memoryLine(event: ChatMemoryEvent): MemoryLineParts {
  const { trace } = event;
  if (trace?.kind === 'deleted') {
    const lead = 'Tu as supprimé';
    return { lead, text: trace.text, notes: [], struck: true, label: `${lead} : ${trace.text}` };
  }
  const base = baseLine(event);
  const notes = [...base.notes];
  const said = [...base.said];
  let { text } = base;
  if (trace?.kind === 'corrected') {
    text = trace.text;
    notes.push(`· ${originLabel(trace.origin)}`);
    said.push(inSentence(originLabel(trace.origin)));
  }
  return {
    lead: base.lead,
    text,
    notes,
    struck: base.struck,
    label: [`${base.lead} : ${text}`, ...said].join(', '),
  };
}

/** Whether the fact of the line is gone from the card: an oubli not undone, an undone saved, a deleted fact. */
function isGone(event: ChatMemoryEvent): boolean {
  return memoryLine(event).struck;
}

/** What touching the line does, for screen readers. */
export function memoryLineHint(event: ChatMemoryEvent): string {
  if (!isGone(event)) return 'Ouvre le panneau pour corriger ou supprimer';
  if (event.kind === 'forgotten' && !event.undone && event.trace === undefined)
    return 'Ouvre le panneau pour annuler';
  return 'Ouvre le panneau';
}

/** Up to this many events, one line each; beyond, one grouped line. */
const MAX_SEPARATE_LINES = 2;

/** Whether the events of a reply show as one grouped line, « Murphy a retenu 3 choses ». */
export function isMemoryGrouped(events: readonly ChatMemoryEvent[]): boolean {
  return events.length > MAX_SEPARATE_LINES;
}

const GROUP_VERBS = Object.freeze({
  saved: 'a retenu',
  updated: 'a mis à jour',
  forgotten: 'a oublié',
} as const);

/**
 * The grouped line: « Murphy a retenu 3 choses », or the verb of the updates or the oublis when
 * they are alone, « Murphy a changé 3 choses dans sa mémoire » for a mix.
 */
export function groupedMemoryLine(events: readonly ChatMemoryEvent[]): string {
  const count = String(events.length);
  const kind = events[0]?.kind;
  return kind !== undefined && events.every((event) => event.kind === kind)
    ? `Murphy ${GROUP_VERBS[kind]} ${count} choses`
    : `Murphy a changé ${count} choses dans sa mémoire`;
}

/**
 * The undo the panel offers, `null` once undone or after an action of the owner. `siblings`: the
 * events of the same reply, where the other half of a replacement is.
 */
export function memoryUndoLabel(
  event: ChatMemoryEvent,
  siblings: readonly ChatMemoryEvent[],
): string | null {
  if (event.undone || event.trace !== undefined) return null;
  switch (event.kind) {
    case 'saved': {
      const old = siblings.find(
        (other) => other.kind === 'forgotten' && other.replacedBy === event.factId,
      );
      return old === undefined
        ? 'Annuler : ne pas le retenir'
        : `Annuler : remettre « ${old.text} »`;
    }
    case 'updated':
      return `Annuler : revenir à « ${event.previous} »`;
    case 'forgotten': {
      const instead =
        event.reason === 'make_room'
          ? siblings.find((other) => other.kind === 'saved' && other.factId === event.replacedBy)
          : undefined;
      return instead === undefined
        ? 'Annuler : s’en souvenir de nouveau'
        : `Annuler : le remettre à la place de « ${instead.text} »`;
    }
  }
}
