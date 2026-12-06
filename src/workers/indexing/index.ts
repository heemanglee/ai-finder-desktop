// Entry point of the indexing worker, started by main with utilityProcess.fork.
// Scanning, text extraction, and embedding are added in AIF-33.

interface ShutdownMessage {
  type: 'shutdown';
}

function isShutdown(data: unknown): data is ShutdownMessage {
  return (
    typeof data === 'object' && data !== null && (data as { type?: unknown }).type === 'shutdown'
  );
}

process.parentPort.on('message', (event) => {
  if (isShutdown(event.data)) process.exit(0);
});
