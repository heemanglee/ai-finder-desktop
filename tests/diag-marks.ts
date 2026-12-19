// AIF-60 diagnostic only.
import { expect } from 'vitest';

export function marker(): (label: string) => void {
  const start = performance.now();
  const name = expect.getState().currentTestName ?? '';
  return (label) => {
    if (process.env.AIF_DIAG === '1')
      console.log(
        'AIF_DIAG mark',
        JSON.stringify([name.slice(-60), label, Math.round(performance.now() - start)]),
      );
  };
}
