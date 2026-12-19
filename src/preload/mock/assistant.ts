import type {
  AnswerEvent,
  AskRequest,
  AskStarted,
  Conversation,
  ConversationSource,
  ConversationSummary,
  Source,
} from '../../shared/assistant';
import {
  FILE_KINDS,
  type FolderScan,
  type LatestFile,
  fileKindOf,
  isLater,
  summarySentence,
} from '../../shared/folder-summary-sentence';
import type { Result } from '../../shared/result';
import { fail, ok } from './result';
import type { MockSearchScope } from './search-scope';
import { fileIdOf, type MockNode, type MockTree, nodeIdOf } from './tree';

/** A turn as it is saved: sources keep the values sent with the answer. */
type SavedTurn = { question: string; askedAt: string; attachedNames: string[] } & (
  { status: 'answered'; answer: string; sources: Source[] } | { status: 'incomplete' }
);

interface SavedConversation extends ConversationSummary {
  turns: SavedTurn[];
}

// The prototype's `searchFiles`, `answerFromSources`, `makeQuestions`, and `folderSummary`,
// which stand in for search, answer generation, suggested questions, and the summary bar.
// The wording matches the prototype so the reference images match. The summary bar uses
// main's sentence rules, which the prototype follows since AIF-64.

interface Hit {
  node: MockNode;
  body: string;
  bodyHits: string[];
  nameHits: string[];
  focused: boolean;
  contextMatch: boolean;
  score: number;
}

export class MockAssistant {
  private readonly conversationsById = new Map<string, SavedConversation>();
  private requestCount = 0;
  private conversationCount = 0;
  private readonly listeners = new Set<(event: AnswerEvent) => void>();

  constructor(
    private readonly tree: MockTree,
    private readonly scope: MockSearchScope,
    private readonly trashId: number,
    /** The prototype pauses 240 ms after each of the first two stages. */
    private readonly stageMs: number,
    /** Whether both models are installed. Questions need both. */
    private readonly modelsReady: () => boolean,
  ) {}

  onEvent(listener: (event: AnswerEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  ask(request: AskRequest): Result<AskStarted> {
    const existing =
      request.conversationId === undefined
        ? undefined
        : this.conversationsById.get(request.conversationId);
    if (request.conversationId !== undefined && !existing) {
      return fail('not-found', `No conversation ${request.conversationId}.`);
    }
    // The order of the checks follows the preload API, "정책 2".
    if (!this.modelsReady()) return fail('model-not-installed', 'The models are not installed.');
    // The folder is fixed when the first question is asked.
    const rootPath = existing?.rootPath ?? request.rootPath;
    const root = this.tree.find(rootPath);
    if (!root?.folder) return fail('not-found', `No folder at ${rootPath}.`, rootPath);
    const attached: MockNode[] = [];
    for (const path of request.attachedPaths) {
      const node = this.tree.find(path);
      if (!node) return fail('not-found', `No item at ${path}.`, path);
      attached.push(node);
    }

    // Nothing is saved before this point, so a failed ask leaves the history as it was.
    const question = request.question.trim();
    const askedAt = new Date().toISOString();
    const conversation: SavedConversation = existing ?? {
      id: `conversation-${String(++this.conversationCount)}`,
      title: generatedTitle(question),
      rootPath,
      lastAskedAt: askedAt,
      turns: [],
    };
    conversation.lastAskedAt = askedAt;
    // The question is saved before it is answered. It stays incomplete unless the answer is done.
    const asked = { question, askedAt, attachedNames: attached.map((node) => node.name) };
    const turnIndex = conversation.turns.push({ ...asked, status: 'incomplete' }) - 1;
    this.conversationsById.set(conversation.id, conversation);

    const requestId = `request-${String(++this.requestCount)}`;
    const candidates = this.candidates(root, attached);
    setTimeout(() => {
      this.emit({ type: 'stage', requestId, stage: 'scope' });
      setTimeout(() => {
        // Each file once, attached or below the folder, of any format. Folders are not counted.
        this.emit({ type: 'stage', requestId, stage: 'match', candidateCount: candidates.length });
        const hits = this.search(candidates, question);
        setTimeout(() => {
          this.emit({ type: 'stage', requestId, stage: 'answer' });
          const sources = hits.map((hit, index) => this.source(hit, index, rootPath));
          const answer = answerFromHits(hits);
          this.emit({ type: 'sources', requestId, sources });
          this.emit({ type: 'answer-delta', requestId, text: answer });
          // The answer and its sources are saved before `done`, so the history always has them then.
          conversation.turns[turnIndex] = { ...asked, status: 'answered', answer, sources };
          this.emit({ type: 'done', requestId });
        }, this.stageMs);
      }, this.stageMs);
    }, 0);
    return ok({ requestId, conversationId: conversation.id });
  }

  conversations(): ConversationSummary[] {
    return [...this.conversationsById.values()]
      .map(({ id, title, rootPath, lastAskedAt }) => ({ id, title, rootPath, lastAskedAt }))
      .reverse()
      .sort((a, b) => b.lastAskedAt.localeCompare(a.lastAskedAt));
  }

  /**
   * The saved conversation, with each source checked by FileId. Opening it does
   * not change `lastAskedAt`, and the saved sources are not changed.
   */
  conversation(id: string): Result<Conversation> {
    const saved = this.conversationsById.get(id);
    if (!saved) return fail('not-found', `No conversation ${id}.`);
    return ok({
      ...saved,
      turns: saved.turns.map((turn) =>
        turn.status === 'answered'
          ? {
              ...turn,
              sources: turn.sources.map((source) => this.checkedSource(source, saved.rootPath)),
            }
          : turn,
      ),
    });
  }

  /**
   * A file outside the trash is `available` at its current path. A file that is
   * gone or in the trash is `missing` with the values saved with the answer.
   */
  private checkedSource(source: Source, rootPath: string): ConversationSource {
    const nodeId = nodeIdOf(source.fileId);
    const node = nodeId === undefined ? undefined : this.tree.get(nodeId);
    if (!node || this.tree.within(node.id, this.trashId)) {
      return { ...source, fileState: 'missing' };
    }
    return {
      ...source,
      path: this.tree.pathOf(node.id),
      name: node.name,
      relativeFolder: this.relativeFolder(node, rootPath),
      fileState: 'available',
    };
  }

  /** The prototype's `makeQuestions`, from the documents in the published index. */
  suggestedQuestions(folder: MockNode): string[] {
    const files = this.tree.descendants(folder.id).filter((node) => !node.folder);
    const docs = files.filter((node) => this.scope.publishedText(node.id) !== undefined);
    const questions = docs.map((doc) => {
      if (doc.name === 'AGENTS.md') return 'AGENTS.md의 작업 지침은 뭐야?';
      if (doc.name.includes('mvp-design')) return 'MVP 명세의 프로젝트 목표를 찾아줘';
      if (doc.name.includes('예약 확인서')) return '제주 숙소 체크인은 몇 시야?';
      return `${doc.name}에 어떤 내용이 있어?`;
    });
    const first = files[0];
    if (first) {
      questions.push(
        `${first.name} 파일은 어디 있어?`,
        '이 폴더에 어떤 파일이 있어?',
        '하위 폴더에도 파일이 있어?',
      );
    } else {
      questions.push(
        '이 폴더에 어떤 파일이 있어?',
        '검색 가능한 문서가 있어?',
        '하위 폴더에도 파일이 있어?',
      );
    }
    return [...new Set(questions)].slice(0, 3);
  }

  /**
   * The summary bar sentence by the rules main uses (MVP spec "요약 바"), from
   * the sample tree: the folders right below with the number of items under
   * each, the kinds of every file below, and the file changed last. The sample
   * has no hidden items and no links, and is far below main's item limit.
   */
  folderSummary(folder: MockNode): string {
    const scan: FolderScan = {
      subfolders: this.tree
        .children(folder.id)
        .filter((node) => node.folder)
        .map((node) => ({ name: node.name, itemCount: this.tree.descendants(node.id).length })),
      kindCounts: FILE_KINDS.map(() => 0),
      hasFiles: false,
      latest: undefined,
      truncated: false,
    };
    const depthOfFolder = this.tree.ancestors(folder.id).length;
    for (const node of this.tree.descendants(folder.id)) {
      if (node.folder) continue;
      scan.hasFiles = true;
      const kind = fileKindOf(node.name);
      if (kind !== undefined) scan.kindCounts[kind] = (scan.kindCounts[kind] ?? 0) + 1;
      const below = this.tree.ancestors(node.id).slice(depthOfFolder);
      const candidate: LatestFile = {
        name: node.name,
        modifiedMs: Date.parse(node.modifiedAt),
        relativePath: below.map((item) => item.name).join('/'),
        depth: below.length,
      };
      if (isLater(candidate, scan.latest)) scan.latest = candidate;
    }
    return summarySentence(scan);
  }

  /** Attached items first, then every file below the conversation's folder. */
  private candidates(root: MockNode, attached: MockNode[]): { node: MockNode; focused: boolean }[] {
    const focused = new Set<number>();
    for (const item of attached) {
      if (item.folder) {
        for (const child of this.tree.descendants(item.id))
          if (!child.folder) focused.add(child.id);
      } else {
        focused.add(item.id);
      }
    }
    const inRoot = this.tree.descendants(root.id).filter((node) => !node.folder);
    const ids = new Set([...focused, ...inRoot.map((node) => node.id)]);
    return [...ids].flatMap((id) => {
      const node = this.tree.get(id);
      return node ? [{ node, focused: focused.has(id) }] : [];
    });
  }

  private search(candidates: { node: MockNode; focused: boolean }[], question: string): Hit[] {
    const terms = [
      ...new Set(
        question
          .toLowerCase()
          .split(/[^가-힣a-z0-9.]+/u)
          .map((word) => word.replace(/(에서는|에서|으로|은|는|을|를|이야|야|인가요)$/u, ''))
          .filter(
            (word) =>
              word.length > 1 &&
              !['알려줘', '찾아줘', '몇시', '언제', '어디', '무엇'].includes(word),
          ),
      ),
    ];
    const overview = /요약|정리해|어떤 내용/.test(question);
    return candidates
      .map(({ node, focused }) => {
        const body = this.scope.publishedText(node.id) ?? '';
        const bodyHits = terms.filter((term) => body.toLowerCase().includes(term));
        const nameHits = terms.filter((term) => node.name.toLowerCase().includes(term));
        const score = bodyHits.length * 2 + nameHits.length;
        const contextMatch = focused && overview && score === 0;
        return {
          node,
          body,
          bodyHits,
          nameHits,
          focused,
          contextMatch,
          score: contextMatch ? 0.5 : score,
        };
      })
      .filter((hit) => hit.score > 0)
      .sort((a, b) => Number(b.focused) - Number(a.focused) || b.score - a.score);
  }

  private source(hit: Hit, index: number, rootPath: string): Source {
    const showsText = hit.bodyHits.length > 0 || (hit.contextMatch && hit.body !== '');
    const source: Source = {
      number: index + 1,
      fileId: fileIdOf(hit.node.id),
      path: this.tree.pathOf(hit.node.id),
      name: hit.node.name,
      relativeFolder: this.relativeFolder(hit.node, rootPath),
      matchedIn: hit.contextMatch ? 'attachment' : hit.bodyHits.length ? 'body' : 'name',
      matchedTerms: hit.contextMatch ? [] : hit.bodyHits.length ? hit.bodyHits : hit.nameHits,
      attached: hit.focused,
    };
    return showsText ? { ...source, excerpt: hit.body } : source;
  }

  /**
   * The node's folder relative to the conversation's root path, with `..` for
   * items outside it. It compares paths, as the root folder itself may have
   * been moved since the conversation started.
   */
  private relativeFolder(node: MockNode, rootPath: string): string[] {
    const from = rootPath.split('/').filter(Boolean);
    const to = this.tree.ancestors(node.parent).map((folder) => folder.name);
    let shared = 0;
    while (shared < from.length && shared < to.length && from[shared] === to[shared]) {
      shared++;
    }
    return [...from.slice(shared).map(() => '..'), ...to.slice(shared)];
  }

  private emit(event: AnswerEvent): void {
    for (const listener of [...this.listeners]) listener(structuredClone(event));
  }
}

function answerFromHits(hits: Hit[]): string {
  const top = hits[0];
  if (!top) {
    return '이 폴더와 하위 폴더에서는 질문에 맞는 파일을 찾지 못했어요. 다른 폴더로 이동하거나 표현을 바꿔서 다시 물어봐 주세요.';
  }
  if (top.contextMatch && top.body) {
    return `첨부한 ‘${top.node.name}’에는 “${top.body}”라고 적혀 있어요 [1].`;
  }
  if (!top.bodyHits.length) {
    return `파일명으로 찾은 자료는 ‘${top.node.name}’예요 [1]. 파일명만으로는 질문의 세부 내용까지는 확인할 수 없어요.`;
  }
  return `‘${top.node.name}’에서 찾았어요. 문서에는 “${top.body}”라고 적혀 있어요 [1].`;
}

function generatedTitle(question: string): string {
  const text = question
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[?？.!]+$/u, '');
  const characters = Array.from(text || question);
  return characters.slice(0, 42).join('') + (characters.length > 42 ? '…' : '');
}
