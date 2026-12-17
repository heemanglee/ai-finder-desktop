import { mkdtempSync, rmSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  type AssistantIpcMainLike,
  modelsInstalledIn,
  registerAssistantIpc,
} from '../../../src/main/assistant/assistant-ipc';
import { AssistantService } from '../../../src/main/assistant/assistant-service';
import { Conversations } from '../../../src/main/assistant/conversations';
import type { AnswerEvent } from '../../../src/shared/assistant';
import { IPC } from '../../../src/shared/ipc-channels';
import { IndexStore } from '../../../src/workers/indexing/index-store';
import { ANSWER_MODEL_FILE, EMBEDDING_MODEL_FILE } from '../../../src/workers/indexing/model-files';
import { storeWorker } from './conversation-helpers';

type Handler = Parameters<AssistantIpcMainLike['handle']>[1];

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

/** A real index database in a temporary folder, for the saved conversations. */
function tempStore(): IndexStore {
  const dir = mkdtempSync(join(tmpdir(), 'aif-ipc-'));
  const store = new IndexStore(join(dir, 'index.db'));
  cleanups.push(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return store;
}

function setup() {
  const store = tempStore();
  const handlers = new Map<string, Handler>();
  const searched: unknown[] = [];
  const service = new AssistantService({
    modelsInstalled: () => Promise.resolve(true),
    searchBodies: (request) => {
      searched.push(request);
      return Promise.resolve({ ok: true, value: { hits: [], attachedLeads: [] } });
    },
    answers: {
      prepare: () => Promise.resolve({ ok: true, value: null }),
      write: () => Promise.resolve({ ok: true, value: '' }),
    },
    collectCandidates: () => Promise.resolve([]),
    conversations: new Conversations(storeWorker(() => store)),
  });
  registerAssistantIpc({ handle: (channel, listener) => handlers.set(channel, listener) }, service);
  const sent: { channel: string; payload: AnswerEvent }[] = [];
  let destroyed = false;
  const sender = {
    send: (channel: string, payload: AnswerEvent) => sent.push({ channel, payload }),
    isDestroyed: () => destroyed,
  };
  const ask = (request: unknown) => handlers.get(IPC.assistant.ask)?.({ sender }, request);
  const conversations = () => handlers.get(IPC.assistant.conversations)?.({ sender });
  const conversation = (id: unknown) => handlers.get(IPC.assistant.conversation)?.({ sender }, id);
  return {
    ask,
    conversations,
    conversation,
    sent,
    searched,
    destroy: () => (destroyed = true),
  };
}

/** A folder that exists, as `ask` opens it before it starts. */
const root = tmpdir();

async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 100 && !check(); i++) await new Promise((r) => setTimeout(r, 5));
}

describe('assistant IPC', () => {
  it('rejects invalid input, including relative paths, without searching', async () => {
    const { ask, searched } = setup();
    for (const request of [
      undefined,
      { rootPath: root, attachedPaths: [], question: '   ' },
      { rootPath: '문서', attachedPaths: [], question: '질문' },
      { rootPath: root, attachedPaths: ['../a.md'], question: '질문' },
    ])
      expect(await ask(request)).toMatchObject({
        ok: false,
        error: { code: 'invalid-input' },
      });
    expect(searched).toEqual([]);
  });

  it('sends the answer events only to the window that asked, on the assistant event channel', async () => {
    const { ask, sent } = setup();
    const started = (await ask({ rootPath: root, attachedPaths: [], question: '질문' })) as {
      ok: true;
      value: { requestId: string };
    };
    expect(started.ok).toBe(true);
    await until(() => sent.length > 0);
    expect(sent[0]).toEqual({
      channel: IPC.assistant.event,
      payload: { type: 'stage', requestId: started.value.requestId, stage: 'scope' },
    });
  });

  it('lists the saved conversations and opens one by id', async () => {
    const { ask, conversations, conversation, sent } = setup();
    expect(await conversations()).toEqual({ ok: true, value: [] });
    const started = (await ask({ rootPath: root, attachedPaths: [], question: '질문?' })) as {
      ok: true;
      value: { conversationId: string };
    };
    await until(() => sent.some((e) => e.payload.type === 'done'));

    expect(await conversations()).toMatchObject({
      ok: true,
      value: [{ id: started.value.conversationId, title: '질문', rootPath: root }],
    });
    expect(await conversation(started.value.conversationId)).toMatchObject({
      ok: true,
      value: { turns: [{ question: '질문?', status: 'answered', sources: [] }] },
    });
  });

  it('rejects an invalid conversation id and answers not-found for an unknown one', async () => {
    const { conversation } = setup();
    for (const id of [undefined, '', 7])
      expect(await conversation(id)).toMatchObject({ ok: false, error: { code: 'invalid-input' } });
    expect(await conversation('no-such-conversation')).toMatchObject({
      ok: false,
      error: { code: 'not-found' },
    });
  });

  it('stops sending to a window that closed', async () => {
    const { ask, sent, destroy } = setup();
    destroy();
    await ask({ rootPath: root, attachedPaths: [], question: '질문' });
    await new Promise((r) => setTimeout(r, 30));
    expect(sent).toEqual([]);
  });
});

describe('modelsInstalledIn', () => {
  it('needs both the embedding and the answer model in the model folder', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aif-models-'));
    try {
      await expect(modelsInstalledIn(dir)).resolves.toBe(false);
      await mkdir(join(dir, 'models'));
      await writeFile(join(dir, 'models', EMBEDDING_MODEL_FILE), '');
      await expect(modelsInstalledIn(dir)).resolves.toBe(false);
      await writeFile(join(dir, 'models', ANSWER_MODEL_FILE), '');
      await expect(modelsInstalledIn(dir)).resolves.toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
