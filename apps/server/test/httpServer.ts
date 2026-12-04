import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

/** What a local server does with a request. */
export type Route = (req: IncomingMessage, res: ServerResponse) => void;

/** A request the local server received. */
export interface RecordedRequest {
  method: string | undefined;
  /** The `host` header: the name the client asked for, port included. */
  host: string | undefined;
  /** The path and the query, as the client sent them. */
  path: string;
  /** The same, parsed: under the host asked for. */
  url: URL;
  headers: IncomingMessage['headers'];
  /** The whole response was handed to the socket. */
  served: boolean;
  /** The client went away before the end of the response. */
  closed: boolean;
}

export interface LocalHttpServer {
  port: number;
  /** `http://127.0.0.1:<port>`, without a final slash. */
  url: string;
  /** Every request, in the order received. */
  requests: RecordedRequest[];
  /** Closes the server, cutting the responses still open. */
  close(): Promise<void>;
}

/**
 * An HTTP server on a free local port, for the tests of the page reader and of the SearXNG client:
 * `handle` answers every request, each recorded as it comes.
 */
export async function startLocalHttpServer(handle: Route): Promise<LocalHttpServer> {
  const requests: RecordedRequest[] = [];
  const server = createServer((req, res) => {
    const path = req.url ?? '/';
    const request: RecordedRequest = {
      method: req.method,
      host: req.headers.host,
      path,
      url: new URL(path, `http://${req.headers.host ?? '127.0.0.1'}`),
      headers: req.headers,
      served: false,
      closed: false,
    };
    requests.push(request);
    res.on('finish', () => {
      request.served = true;
    });
    res.on('close', () => {
      request.closed = !res.writableFinished;
    });
    handle(req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    port,
    url: `http://127.0.0.1:${String(port)}`,
    requests,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => {
          resolve();
        });
      }),
  };
}
