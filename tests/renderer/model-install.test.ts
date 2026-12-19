import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockApi } from '../../src/preload/mock';
import { gigabytes, modelNotice } from '../../src/renderer/panel/model-notice';
import { ModelNotice } from '../../src/renderer/panel/ModelNotice';
import { useModelStore } from '../../src/renderer/store/model-store';
import type { AiFinderApi } from '../../src/shared/api';
import type { ModelName, ModelStatus } from '../../src/shared/assistant';
import type { ApiErrorCode, Result } from '../../src/shared/result';

// The model install notice of the panel (MVP spec "모델 설치, 접근 권한, 일시적 실패
// 안내", preload API "모델 설치 상태와 설정 열기", AIF-45). Reference images 33~35
// show three of its four states. These tests check the rules behind them.

const EMBEDDING = 634_554_272;
const ANSWER = 3_032_091_584;
const TOTAL = EMBEDDING + ANSWER;

const statuses = (embedding: ModelStatus, answer: ModelStatus) => ({ embedding, answer });
const missing = (totalBytes: number): ModelStatus => ({ state: 'missing', totalBytes });
const ready = (totalBytes: number): ModelStatus => ({ state: 'ready', totalBytes });
const downloading = (receivedBytes: number, totalBytes: number): ModelStatus => ({
  state: 'downloading',
  receivedBytes,
  totalBytes,
});
const interrupted = (receivedBytes: number, totalBytes: number): ModelStatus => ({
  state: 'interrupted',
  receivedBytes,
  totalBytes,
});
const verifyFailed = (totalBytes: number): ModelStatus => ({ state: 'verify-failed', totalBytes });

describe('modelNotice', () => {
  it('shows nothing while the states are unknown or both models are ready', () => {
    expect(modelNotice(null)).toBeNull();
    expect(modelNotice(statuses(ready(EMBEDDING), ready(ANSWER)))).toBeNull();
  });

  it('adds both models into one progress: a ready one whole, a missing one as 0', () => {
    expect(modelNotice(statuses(ready(EMBEDDING), downloading(465_439_498, ANSWER)))).toEqual({
      state: 'downloading',
      receivedBytes: 1_099_993_770,
      totalBytes: TOTAL,
      percent: 30,
    });
    expect(modelNotice(statuses(missing(EMBEDDING), missing(ANSWER)))).toEqual({
      state: 'missing',
      receivedBytes: 0,
      totalBytes: TOTAL,
      percent: 0,
    });
  });

  it('rounds the percent down', () => {
    // 99.99…% is not yet 100%.
    const notice = modelNotice(statuses(ready(EMBEDDING), downloading(ANSWER - 1, ANSWER)));
    expect(notice?.percent).toBe(99);
  });

  it('prefers downloading, then interrupted, then verify-failed, then missing', () => {
    // Main keeps downloading the answer model after the embedding model failed its check.
    expect(modelNotice(statuses(verifyFailed(EMBEDDING), downloading(1_000, ANSWER)))?.state).toBe(
      'downloading',
    );
    expect(modelNotice(statuses(verifyFailed(EMBEDDING), interrupted(1_000, ANSWER)))?.state).toBe(
      'interrupted',
    );
    expect(modelNotice(statuses(verifyFailed(EMBEDDING), missing(ANSWER)))?.state).toBe(
      'verify-failed',
    );
    expect(modelNotice(statuses(ready(EMBEDDING), missing(ANSWER)))?.state).toBe('missing');
  });

  it('counts a corrupt model as 0 bytes, so the progress can go down', () => {
    const notice = modelNotice(statuses(verifyFailed(EMBEDDING), downloading(1_000, ANSWER)));
    expect(notice?.receivedBytes).toBe(1_000);
  });

  it('writes GB as 10⁹ bytes with one decimal', () => {
    expect(gigabytes(TOTAL)).toBe('3.7GB');
    expect(gigabytes(1_099_993_770)).toBe('1.1GB');
    expect(gigabytes(0)).toBe('0.0GB');
  });
});

describe('ModelNotice', () => {
  const html = (embedding: ModelStatus, answer: ModelStatus) => {
    const notice = modelNotice(statuses(embedding, answer));
    if (!notice) throw new Error('no notice');
    return renderToStaticMarkup(createElement(ModelNotice, { notice }));
  };

  it('asks to download before anything is received', () => {
    const markup = html(missing(EMBEDDING), missing(ANSWER));
    expect(markup).toContain('검색 모델을 내려받으면 질문할 수 있어요');
    expect(markup).toContain(
      '모델 2개(약 3.7GB)를 이 컴퓨터에 한 번 내려받아요. 내려받은 뒤에는 인터넷 없이 동작하고, 문서 내용은 컴퓨터 밖으로 보내지 않아요.',
    );
    expect(markup).toContain('모델 내려받기</button>');
    expect(markup).not.toContain('progressbar');
    expect(markup).not.toContain('role="alert"');
  });

  it('shows the progress while downloading, without a button', () => {
    const markup = html(ready(EMBEDDING), downloading(465_439_498, ANSWER));
    expect(markup).toContain('검색 모델을 내려받는 중 · 30%');
    expect(markup).toContain('class="job-bar model-bar" role="progressbar"');
    expect(markup).toContain('aria-valuenow="30"');
    expect(markup).toContain('1.1GB / 3.7GB · 내려받는 동안에도 파일을 둘러볼 수 있어요.');
    expect(markup).not.toContain('<button');
  });

  it('announces a stopped download, grays its bar, and offers 다시 시도', () => {
    const markup = html(ready(EMBEDDING), interrupted(832_104_088, ANSWER));
    expect(markup).toContain('<p class="notice-title" role="alert">내려받기가 멈췄어요 · 40%</p>');
    expect(markup).toContain('class="job-bar model-bar stopped"');
    expect(markup).toContain(
      '1.5GB / 3.7GB · 인터넷 연결과 저장 공간을 확인한 뒤 다시 시도해 주세요. 받은 부분부터 이어서 받아요.',
    );
    expect(markup).toContain('다시 시도</button>');
  });

  it('announces a corrupt file and offers 다시 내려받기', () => {
    const markup = html(verifyFailed(EMBEDDING), ready(ANSWER));
    expect(markup).toContain(
      '<p class="notice-title" role="alert">내려받은 모델 파일이 손상됐어요</p>',
    );
    expect(markup).toContain('처음부터 다시 내려받아야 질문할 수 있어요.');
    expect(markup).toContain('다시 내려받기</button>');
  });
  // The install failure line reads the store, which server rendering does not see:
  // tests/ui/model-install.spec.ts checks it.
});

describe('model store', () => {
  let api: AiFinderApi;
  let stop: (() => void) | undefined;

  const fail = (code: ApiErrorCode): Promise<Result<never>> =>
    Promise.resolve({ ok: false, error: { code, message: code } });
  const store = () => useModelStore.getState();
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

  beforeEach(() => {
    useModelStore.setState({ statuses: null, installFailed: false });
    api = createMockApi({ models: 'missing' });
    vi.stubGlobal('window', { aiFinder: api });
  });
  afterEach(() => {
    stop?.();
    stop = undefined;
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('reads the states when it starts', async () => {
    stop = store().start();
    await flush();
    expect(store().statuses).toEqual(statuses(missing(EMBEDDING), missing(ANSWER)));
  });

  it('shows no notice when the states cannot be read', async () => {
    api.models.status = () => fail('internal');
    stop = store().start();
    await flush();
    expect(store().statuses).toBeNull();
    expect(modelNotice(store().statuses)).toBeNull();
  });

  it('keeps an event newer than the read', async () => {
    let answer: (result: Result<Record<ModelName, ModelStatus>>) => void = () => undefined;
    api.models.status = () =>
      new Promise((resolve) => {
        answer = resolve;
      });
    let send: (status: Record<ModelName, ModelStatus>) => void = () => undefined;
    api.models.onStatus = (listener) => {
      send = listener;
      return () => undefined;
    };
    stop = store().start();
    const newer = statuses(downloading(1_000, EMBEDDING), missing(ANSWER));
    send(newer);
    answer({ ok: true, value: statuses(missing(EMBEDDING), missing(ANSWER)) });
    await flush();
    expect(store().statuses).toEqual(newer);
  });

  it('follows the download and drops the notice once both are ready', async () => {
    vi.useFakeTimers();
    stop = store().start();
    await vi.advanceTimersByTimeAsync(0);
    await store().install();
    await vi.advanceTimersByTimeAsync(3000);
    expect(modelNotice(store().statuses)).toMatchObject({ state: 'downloading', percent: 30 });
    await vi.advanceTimersByTimeAsync(7000);
    expect(modelNotice(store().statuses)).toBeNull();
  });

  it('says so when install fails, once, and not for cancelled', async () => {
    api.models.install = () => fail('internal');
    await store().install();
    await store().install();
    expect(store().installFailed).toBe(true);

    useModelStore.setState({ installFailed: false });
    api.models.install = () => fail('cancelled');
    await store().install();
    expect(store().installFailed).toBe(false);
  });

  it('counts a rejected install as a failure', async () => {
    api.models.install = () => Promise.reject(new Error('no handler'));
    await store().install();
    expect(store().installFailed).toBe(true);
  });

  it('drops the failure line when install succeeds again', async () => {
    useModelStore.setState({ installFailed: true });
    await store().install();
    expect(store().installFailed).toBe(false);
  });

  it('drops the failure line when the notice changes, and keeps it while it stays the same', async () => {
    let send: (status: Record<ModelName, ModelStatus>) => void = () => undefined;
    api.models.onStatus = (listener) => {
      send = listener;
      return () => undefined;
    };
    stop = store().start();
    await flush();
    useModelStore.setState({ installFailed: true });

    // Still before downloading: the line stays.
    send(statuses(missing(EMBEDDING), missing(ANSWER)));
    expect(store().installFailed).toBe(true);
    // Downloading now: the line goes.
    send(statuses(downloading(1_000, EMBEDDING), missing(ANSWER)));
    expect(store().installFailed).toBe(false);
  });

  it('shows the notice before downloading when a question finds the models missing', () => {
    // The states were never read (status failed).
    store().notInstalled();
    expect(store().statuses).toEqual(statuses(missing(EMBEDDING), missing(ANSWER)));
  });

  it('keeps the notice it shows when a question finds the models missing', () => {
    const now = statuses(ready(EMBEDDING), downloading(1_000, ANSWER));
    useModelStore.setState({ statuses: now });
    store().notInstalled();
    expect(store().statuses).toBe(now);
  });
});
