import { useRef, useState } from 'react';

/** What a change sent from a panel gives back: done, or why it failed, in French. */
export type SendOutcome = { ok: true } | { ok: false; message: string };

/**
 * Sends one change at a time and keeps its failure. `close` does nothing while the server is
 * answering. The memory panels and the panel « Modifier » of an issue use it.
 */
export function useSender<Outcome extends SendOutcome>(onClose: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Set at once: a second press in the same frame, before the panel shows it is busy, does nothing.
  const sending = useRef(false);

  async function send(action: () => Promise<Outcome>): Promise<void> {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    const outcome = await action();
    sending.current = false;
    setBusy(false);
    if (!outcome.ok) setError(outcome.message);
  }

  function close() {
    if (!sending.current) onClose();
  }

  return { busy, error, setError, send, close };
}
