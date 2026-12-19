import { create } from 'zustand';
import type {
  AnswerEvent,
  AskStarted,
  Conversation,
  ConversationSummary,
} from '../../shared/assistant';
import type { EntryKind, FileEntry } from '../../shared/files';
import type { ApiErrorCode, Result } from '../../shared/result';
import { offersSettings } from '../access-settings';
import { aiFinder } from '../api';
import { pathSteps } from '../format';
import {
  applyAnswerEvent,
  askFailure,
  isFinished,
  newTurn,
  sourceErrorMessage,
  type Turn,
} from '../panel/answer-turn';
import { conversationFailure, conversationsFailure, type HistoryContent } from '../panel/history';
import { useBrowserStore } from './browser-store';
import { focusItem } from '../views/focus-item';
import { useModelStore } from './model-store';
import { useViewStore } from './view-store';

/** What a source card says when 열기 or 폴더에서 보기 fails, and whether "설정 열기" follows. */
export interface SourceError {
  text: string;
  settings: boolean;
}

/** A file or folder dragged onto the panel. It is searched first. */
export interface Attachment {
  path: string;
  name: string;
  kind: EntryKind;
}

interface AssistantState {
  /** The question being typed. */
  draft: string;
  /** Items to attach to the next question, each once. */
  attachments: Attachment[];
  /** Suggested questions for the folder open in the browser. */
  suggestions: string[];
  /**
   * The conversation shown in the panel, or null for the welcome screen. The id
   * is null until main has started the conversation. The folder is fixed when a
   * question is sent and stays fixed once main has started the conversation.
   * When the first question fails, nothing is started, so the folder is null
   * again: the scope line and the next question follow the folder open in the
   * browser, as the prototype's `chatRoot ?? current` does.
   */
  conversation: { id: string | null; rootPath: string | null } | null;
  turns: Turn[];
  /** Whether a question is being answered. The send button is off meanwhile. */
  busy: boolean;
  /** Whether the conversation history replaces the thread. */
  historyOpen: boolean;
  /** What the history view shows while it is open. */
  history: HistoryContent;
  /** What a source card says after "열기" or "폴더에서 보기" failed, by `sourceKey`. */
  sourceErrors: Record<string, SourceError>;
  setDraft: (draft: string) => void;
  /** Adds a dragged item to the next question. The same path is attached once. */
  attach: (item: Attachment) => void;
  detach: (path: string) => void;
  /** Reads the suggested questions for a folder. They stay empty if main cannot answer. */
  loadSuggestions: (folderPath: string) => Promise<void>;
  /** Sends the draft, or `question` when given, with the attachments. */
  ask: (question?: string) => Promise<void>;
  /** Applies a preload event. Events of requests this panel did not ask are ignored. */
  receive: (event: AnswerEvent) => void;
  /** Clears the thread for a new conversation. Events of the old one are ignored from now on. */
  newConversation: () => void;
  /** The history button: opens the history with its list, or closes it. */
  toggleHistory: () => void;
  /** Reads the list of conversations and shows it. "‹ 대화 목록" calls this too. */
  showHistory: () => Promise<void>;
  /** Reads a conversation of the list and shows it. */
  openConversation: (id: string) => Promise<void>;
  /** "열기" on a source card: opens the file as a double-click in the browser does. */
  openSource: (turnKey: number, path: string) => Promise<void>;
  /** "폴더에서 보기": opens the folder that holds the file and selects it. */
  revealSource: (turnKey: number, path: string) => Promise<void>;
}

/** The key of a source card, for its error and its element id. */
export function sourceKey(turnKey: number, number: number | string): string {
  return `${String(turnKey)}-${String(number)}`;
}

/**
 * Finds a source's file through its folder listing. This tells a file that is
 * gone (`not-found`) or cannot be read now (`access-denied`) apart before the
 * browser leaves the folder it shows.
 */
export async function locateFile(
  path: string,
): Promise<{ ok: true; entry: FileEntry; folder: string } | { ok: false; code: ApiErrorCode }> {
  const folder = pathSteps(path).at(-2)?.path;
  if (folder === undefined) return { ok: false, code: 'not-found' };
  try {
    const listing = await aiFinder().files.listFolder(folder);
    if (!listing.ok) return { ok: false, code: listing.error.code };
    const entry = listing.value.entries.find((item) => item.path === path);
    return entry ? { ok: true, entry, folder } : { ok: false, code: 'not-found' };
  } catch {
    return { ok: false, code: 'internal' };
  }
}

// A new conversation makes every answer in flight stale.
let generation = 0;
let turnCount = 0;
let latestSuggestions = 0;
/**
 * Events can arrive before `ask` returns the request id (preload API: the order
 * is not guaranteed). While an ask is in flight, events of unknown requests wait
 * here and are replayed once the id is known.
 */
let asksInFlight = 0;
let waiting: AnswerEvent[] = [];
/**
 * Opening, closing, and each choice in the history make the history reads in
 * flight stale, as the prototype's `historyVersion` does. A late reply, done or
 * failed, is ignored.
 */
let historyVersion = 0;

/** A rejected call has no Result: it is shown as `internal`, the "그 밖" wording. */
async function read<T>(call: () => Promise<Result<T>>): Promise<Result<T>> {
  try {
    return await call();
  } catch (error) {
    return { ok: false, error: { code: 'internal', message: String(error) } };
  }
}

export const useAssistantStore = create<AssistantState>()((set, get) => {
  const updateTurn = (key: number, change: (turn: Turn) => Turn) => {
    set((state) => ({
      turns: state.turns.map((turn) => (turn.key === key ? change(turn) : turn)),
    }));
  };

  /** Reads the ✦ marks of the source cards, which follow the list's marks. */
  const loadMarks = async (key: number, paths: string[]) => {
    if (!paths.length) return;
    try {
      const marks = await aiFinder().searchScope.itemStates(paths);
      if (marks.ok) updateTurn(key, (turn) => ({ ...turn, marks: marks.value }));
    } catch {
      // The cards still show without marks.
    }
  };

  const apply = (turn: Turn, event: AnswerEvent) => {
    const next = applyAnswerEvent(turn, event);
    updateTurn(turn.key, () => next);
    if (event.type === 'sources' && next !== turn) {
      void loadMarks(
        turn.key,
        event.sources.map((source) => source.path),
      );
    }
    if (isFinished(next) && !isFinished(turn)) set({ busy: false });
  };

  const showSourceError = (turnKey: number, path: string, code: ApiErrorCode | null) => {
    const turn = get().turns.find((item) => item.key === turnKey);
    const source = turn?.sources?.find((item) => item.path === path);
    if (!source) return;
    const key = sourceKey(turnKey, source.number);
    const text = code === null ? null : sourceErrorMessage(code);
    const others = Object.entries(get().sourceErrors).filter(([other]) => other !== key);
    const error: SourceError | null =
      text === null || code === null
        ? null
        : { text, settings: offersSettings(code, aiFinder().platform) };
    set({
      sourceErrors: Object.fromEntries(error === null ? others : [...others, [key, error]]),
    });
  };

  return {
    draft: '',
    attachments: [],
    suggestions: [],
    conversation: null,
    turns: [],
    busy: false,
    historyOpen: false,
    history: { view: 'list', conversations: null },
    sourceErrors: {},
    setDraft: (draft) => {
      set({ draft });
    },
    attach: (item) => {
      const { attachments } = get();
      if (attachments.some((attached) => attached.path === item.path)) return;
      set({ attachments: [...attachments, item] });
    },
    detach: (path) => {
      set({ attachments: get().attachments.filter((item) => item.path !== path) });
    },
    loadSuggestions: async (folderPath) => {
      const request = ++latestSuggestions;
      let suggestions: string[] = [];
      try {
        const result = await aiFinder().assistant.suggestedQuestions(folderPath);
        if (result.ok) suggestions = result.value;
      } catch {
        // No handler in main yet: the welcome screen shows no suggestions.
      }
      if (request === latestSuggestions) set({ suggestions });
    },
    ask: async (text) => {
      const question = (text ?? get().draft).trim();
      const { busy, conversation, attachments, turns } = get();
      if (!question || busy) return;
      const rootPath = conversation?.rootPath ?? useBrowserStore.getState().view?.folder.path;
      if (rootPath === undefined) return;

      const request = generation;
      const turn = newTurn(
        ++turnCount,
        question,
        attachments.map((item) => item.name),
      );
      set({
        draft: '',
        attachments: [],
        busy: true,
        conversation: { id: conversation?.id ?? null, rootPath },
        turns: [...turns, turn],
      });

      const attachedPaths = attachments.map((item) => item.path);
      asksInFlight += 1;
      let result: Result<AskStarted>;
      try {
        result = await aiFinder().assistant.ask({
          ...(conversation?.id ? { conversationId: conversation.id } : {}),
          rootPath,
          attachedPaths,
          question,
        });
      } catch (error) {
        result = { ok: false, error: { code: 'internal', message: String(error) } };
      } finally {
        asksInFlight -= 1;
      }
      const early = waiting;
      if (asksInFlight === 0) waiting = [];
      if (request !== generation) return;

      if (!result.ok) {
        // The failed question is not saved, so the conversation id stays as it was.
        // Without an id no conversation was started, so its folder is not fixed.
        const failure = askFailure(result.error, attachedPaths);
        updateTurn(turn.key, (current) => ({
          ...current,
          stage: 'failed',
          failure: failure ?? '',
          failureSettings: offersSettings(result.error.code, aiFinder().platform),
        }));
        // The models are missing after all (their status may not have been read): show the install notice.
        if (result.error.code === 'model-not-installed') useModelStore.getState().notInstalled();
        set((state) => ({
          busy: false,
          conversation: state.conversation && {
            ...state.conversation,
            rootPath: state.conversation.id === null ? null : state.conversation.rootPath,
          },
        }));
        return;
      }
      const { requestId, conversationId } = result.value;
      set((state) => ({
        conversation: state.conversation && { ...state.conversation, id: conversationId },
      }));
      updateTurn(turn.key, (current) => ({ ...current, requestId }));
      for (const event of early) {
        if (event.requestId !== requestId) continue;
        const current = get().turns.find((item) => item.key === turn.key);
        if (current) apply(current, event);
      }
    },
    receive: (event) => {
      const turn = get().turns.find((item) => item.requestId === event.requestId);
      if (turn) {
        apply(turn, event);
        return;
      }
      // Not known yet: it may belong to the ask in flight.
      if (asksInFlight > 0) waiting.push(event);
    },
    newConversation: () => {
      generation += 1;
      historyVersion += 1;
      waiting = [];
      set({
        draft: '',
        attachments: [],
        conversation: null,
        turns: [],
        busy: false,
        historyOpen: false,
        sourceErrors: {},
      });
    },
    toggleHistory: () => {
      if (!get().historyOpen) {
        void get().showHistory();
        return;
      }
      historyVersion += 1;
      set({ historyOpen: false });
    },
    showHistory: async () => {
      const version = ++historyVersion;
      set({ historyOpen: true, history: { view: 'list', conversations: null } });
      const result = await read<ConversationSummary[]>(() => aiFinder().assistant.conversations());
      if (version !== historyVersion) return;
      if (result.ok) {
        set({ history: { view: 'list', conversations: result.value } });
        return;
      }
      const message = conversationsFailure(result.error.code);
      if (message !== null) set({ history: { view: 'list-failed', message } });
    },
    openConversation: async (id) => {
      // The list stays until the conversation is read.
      const version = ++historyVersion;
      const result = await read<Conversation>(() => aiFinder().assistant.conversation(id));
      if (version !== historyVersion) return;
      if (result.ok) {
        set({ history: { view: 'detail', conversation: result.value } });
        return;
      }
      const message = conversationFailure(result.error.code);
      if (message !== null) set({ history: { view: 'detail-failed', message } });
    },
    openSource: async (turnKey, path) => {
      const found = await locateFile(path);
      showSourceError(turnKey, path, found.ok ? null : found.code);
      if (found.ok) useViewStore.getState().open(found.entry);
    },
    revealSource: async (turnKey, path) => {
      const found = await locateFile(path);
      showSourceError(turnKey, path, found.ok ? null : found.code);
      if (!found.ok) return;
      await useBrowserStore.getState().openFolder(found.folder);
      if (useBrowserStore.getState().view?.folder.path !== found.folder) return;
      useViewStore.getState().select(path);
      // The file view draws the folder after this store update.
      await new Promise((resolve) => setTimeout(resolve, 0));
      focusItem(path);
    },
  };
});
