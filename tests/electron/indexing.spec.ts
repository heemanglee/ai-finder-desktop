import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';
import type { AiFinderApi } from '../../src/shared/api';
import type { IndexEvent } from '../../src/shared/search-scope';

const modelPath = process.env.AIF_MODEL_PATH;
const DOCUMENTS = 120;
const SENTENCES = [
  '제주 숙소 체크인은 오후 세 시부터이고 체크아웃은 오전 열한 시까지다.',
  '분기 예산 회의에서 마케팅 비용을 다시 검토하기로 했다.',
  '프로젝트 일정은 다음 달 말까지 두 주 늦춰졌다.',
  '계약서 초안의 위약금 조항을 법무팀이 확인했다.',
  '출장 경비 정산은 영수증 원본과 함께 제출해야 한다.',
];

interface Measured {
  events: IndexEvent[];
  maxFrameGapMs: number;
  maxRoundTripMs: number;
  roundTrips: number;
}

test.skip(!modelPath, 'Set AIF_MODEL_PATH to the KURE-v1 GGUF file to run Electron tests.');

test('main and the renderer stay responsive while the worker processes a folder', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'aif-e2e-'));
  const userData = join(dir, 'user-data');
  const docs = join(dir, 'docs');
  mkdirSync(join(userData, 'models'), { recursive: true });
  const installed = join(userData, 'models', 'KURE-v1-Q8_0.gguf');
  try {
    symlinkSync(modelPath ?? '', installed);
  } catch {
    // Windows allows symbolic links only in developer mode.
    copyFileSync(modelPath ?? '', installed);
  }
  mkdirSync(docs);
  for (let i = 0; i < DOCUMENTS; i++) {
    const text = Array.from({ length: 30 }, (_, s) => SENTENCES[(i + s) % SENTENCES.length]).join(
      ' ',
    );
    writeFileSync(join(docs, `문서-${String(i)}.md`), `# 문서 ${String(i)}\n\n${text}`);
  }

  const app = await electron.launch({
    args: [join(import.meta.dirname, '../../out/main/index.js')],
    env: { ...process.env, AIF_USER_DATA_DIR: userData },
  });
  try {
    const window = await app.firstWindow();
    await window.waitForLoadState('domcontentloaded');

    // Include the folder, and meanwhile measure animation frame gaps (renderer)
    // and the round trip of searchScope.jobs(), which main answers itself.
    const run = (folder: string) =>
      window.evaluate(async (path): Promise<Measured> => {
        const api = (window as unknown as { aiFinder: AiFinderApi }).aiFinder;
        const events: IndexEvent[] = [];
        let maxFrameGapMs = 0;
        let maxRoundTripMs = 0;
        let roundTrips = 0;
        let running = true;
        let last = performance.now();
        const frame = (now: number) => {
          maxFrameGapMs = Math.max(maxFrameGapMs, now - last);
          last = now;
          if (running) requestAnimationFrame(frame);
        };
        requestAnimationFrame(frame);
        const ping = async () => {
          while (running) {
            const start = performance.now();
            await api.searchScope.jobs();
            maxRoundTripMs = Math.max(maxRoundTripMs, performance.now() - start);
            roundTrips += 1;
            await new Promise((resolve) => setTimeout(resolve, 20));
          }
        };
        const done = new Promise<void>((resolve) => {
          api.searchScope.onEvent((event) => {
            events.push(event);
            if (['published', 'cancelled', 'failed'].includes(event.type)) resolve();
          });
        });
        const pinging = ping();
        const started = await api.searchScope.include(path);
        if (!started.ok) throw new Error(started.error.message);
        await done;
        running = false;
        await pinging;
        return { events, maxFrameGapMs, maxRoundTripMs, roundTrips };
      }, folder);

    const first = await run(docs);
    const types = first.events.map((e) => e.type);
    console.log(
      JSON.stringify({
        documents: DOCUMENTS,
        maxFrameGapMs: Math.round(first.maxFrameGapMs),
        maxRoundTripMs: Math.round(first.maxRoundTripMs),
        roundTrips: first.roundTrips,
      }),
    );
    expect(first.events.at(-1)?.type, JSON.stringify(first.events.at(-1))).toBe('published');
    expect(types.filter((t) => t === 'document-started')).toHaveLength(DOCUMENTS);
    expect(types.filter((t) => t === 'document-finished')).toHaveLength(DOCUMENTS);
    expect(first.maxRoundTripMs).toBeLessThan(100);
    expect(first.maxFrameGapMs).toBeLessThan(250);

    // Asking again finds nothing to process.
    const second = await run(docs);
    expect(second.events.find((e) => e.type === 'scan-finished')).toMatchObject({ total: 0 });
    expect(second.events.some((e) => e.type === 'document-started')).toBe(false);
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
