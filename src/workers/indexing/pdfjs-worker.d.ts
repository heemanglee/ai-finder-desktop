// pdfjs-dist ships no types for its worker module. The indexing worker only
// hands the module to pdfjs (see loadPdfJs in extract.ts).
declare module 'pdfjs-dist/legacy/build/pdf.worker.mjs' {
  export const WorkerMessageHandler: unknown;
}
