/**
 * The reader of a response body (`body.getReader()`): a web stream of bytes, whichever `fetch`
 * gave it (Node's, or undici's for the page reader).
 */
interface ByteReader {
  read(): Promise<ReadableStreamReadResult<Uint8Array>>;
  cancel(): Promise<void>;
}

/**
 * The bytes of a response body, read through `reader`, `null` once they go past `maxBytes`: the
 * rest is then not even read, and the body is cancelled. No reader (no body) is an empty body.
 * Its callers — the page reader, the SearXNG, GitHub and Google clients (through
 * `readResponseAtMost`) — each turn `null` into their own failure.
 */
export async function readAtMost(
  reader: ByteReader | undefined,
  maxBytes: number,
): Promise<Uint8Array | null> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (reader !== undefined) {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  }
  return Buffer.concat(chunks, size);
}

/**
 * The bytes of a fetch response, `null` once they go past `maxBytes`, whether the size was
 * announced (`content-length`) or only read: the body is then not read any further, and cancelled.
 * The GitHub, SearXNG and Google clients each turn `null` into their own failure.
 */
export async function readResponseAtMost(
  response: Response,
  maxBytes: number,
): Promise<Uint8Array | null> {
  if (Number(response.headers.get('content-length')) > maxBytes) {
    await response.body?.cancel();
    return null;
  }
  return readAtMost(response.body?.getReader(), maxBytes);
}
