import { createSocket, type RemoteInfo } from 'node:dgram';

import ipaddr from 'ipaddr.js';

const TYPE_A = 1;
const TYPE_AAAA = 28;

/** The records of a name, or `hang`: the server never answers about it. */
export type FakeDnsRecords = { A?: readonly string[]; AAAA?: readonly string[] } | 'hang';

export interface FakeDns {
  /** `127.0.0.1:<port>`, for `Resolver.setServers`. */
  server: string;
  /** Every name asked about, with its record type. */
  queries: { name: string; type: 'A' | 'AAAA' | number }[];
  close(): Promise<void>;
}

/**
 * A DNS server over UDP on 127.0.0.1 that answers A and AAAA questions from a table: a name
 * missing from it does not exist (NXDOMAIN), a type missing from its records has no data.
 */
export async function startFakeDns(
  table: Readonly<Record<string, FakeDnsRecords>>,
): Promise<FakeDns> {
  const socket = createSocket('udp4');
  const queries: FakeDns['queries'] = [];
  socket.on('message', (query: Buffer, from: RemoteInfo) => {
    const question = readQuestion(query);
    const type = typeLabel(question.type);
    queries.push({ name: question.name, type });
    const records = table[question.name.toLowerCase()];
    if (records === 'hang') return;
    socket.send(
      answer(query, question.end, records === undefined, question.type, recordsFor(records, type)),
      from.port,
      from.address,
    );
  });
  await new Promise<void>((resolve) => socket.bind(0, '127.0.0.1', resolve));
  return {
    server: `127.0.0.1:${String(socket.address().port)}`,
    queries,
    close: () =>
      new Promise((resolve) => {
        socket.close(() => {
          resolve();
        });
      }),
  };
}

/** The name of a record type the server knows, or its number. */
function typeLabel(type: number): FakeDns['queries'][number]['type'] {
  if (type === TYPE_A) return 'A';
  if (type === TYPE_AAAA) return 'AAAA';
  return type;
}

/** The addresses to answer: none for a missing name or an unknown type. */
function recordsFor(
  records: Exclude<FakeDnsRecords, 'hang'> | undefined,
  type: FakeDns['queries'][number]['type'],
): readonly string[] {
  if (records === undefined || typeof type === 'number') return [];
  return records[type] ?? [];
}

/** The name and type of the first question, and where the question section ends. */
function readQuestion(query: Buffer): { name: string; type: number; end: number } {
  const labels: string[] = [];
  let offset = 12;
  for (let length = query.readUInt8(offset); length !== 0; length = query.readUInt8(offset)) {
    labels.push(query.toString('latin1', offset + 1, offset + 1 + length));
    offset += 1 + length;
  }
  const type = query.readUInt16BE(offset + 1);
  // The zero length of the root label, then the type and the class.
  return { name: labels.join('.'), type, end: offset + 5 };
}

function answer(
  query: Buffer,
  questionEnd: number,
  missing: boolean,
  type: number,
  addresses: readonly string[],
): Buffer {
  const header = Buffer.alloc(12);
  query.copy(header, 0, 0, 2);
  // Response, recursion desired and available; NXDOMAIN for a missing name.
  header.writeUInt16BE(missing ? 0x8183 : 0x8180, 2);
  header.writeUInt16BE(1, 4);
  header.writeUInt16BE(addresses.length, 6);
  const records = addresses.map((address) => {
    const data = Buffer.from(ipaddr.parse(address).toByteArray());
    const record = Buffer.alloc(12);
    // A pointer to the name of the question, at offset 12.
    record.writeUInt16BE(0xc00c, 0);
    record.writeUInt16BE(type, 2);
    record.writeUInt16BE(1, 4);
    record.writeUInt32BE(60, 6);
    record.writeUInt16BE(data.length, 10);
    return Buffer.concat([record, data]);
  });
  return Buffer.concat([header, query.subarray(12, questionEnd), ...records]);
}
