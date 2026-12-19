// The worker of PDF.js comes without types: the extraction only hands it to PDF.js, which runs it
// in the same process (see pdf.ts).
declare module 'pdfjs-dist/legacy/build/pdf.worker.mjs' {
  export const WorkerMessageHandler: unknown;
}
