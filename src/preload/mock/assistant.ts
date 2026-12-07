import type {
  AnswerEvent,
  AskRequest,
  AskStarted,
  Conversation,
  ConversationSummary,
  Source,
} from '../../shared/assistant';
import type { Result } from '../../shared/result';
import { fail, ok } from './result';
import type { MockSearchScope } from './search-scope';
import { fileIdOf, type MockNode, type MockTree } from './tree';

// The prototype's `searchFiles`, `answerFromSources`, `makeQuestions`, and `folderSummary`,
// which stand in for search, answer generation, suggested questions, and the summary bar.
// The wording matches the prototype so the reference images match.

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
  private readonly conversationsById = new Map<string, Conversation>();
  private requestCount = 0;
  private conversationCount = 0;
  private readonly listeners = new Set<(event: AnswerEvent) => void>();

  constructor(
    private readonly tree: MockTree,
    private readonly scope: MockSearchScope,
    /** The prototype pauses 240 ms after each of the first two stages. */
    private readonly stageMs: number,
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

    const question = request.question.trim();
    const askedAt = new Date().toISOString();
    const conversation: Conversation = existing ?? {
      id: `conversation-${String(++this.conversationCount)}`,
      title: generatedTitle(question),
      rootPath,
      lastAskedAt: askedAt,
      turns: [],
    };
    conversation.lastAskedAt = askedAt;
    // The question is saved before it is answered, as the prototype does.
    const turn = {
      question,
      askedAt,
      attachedNames: attached.map((node) => node.name),
      answer: '',
      sources: [] as Source[],
    };
    conversation.turns.push(turn);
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
          turn.sources = hits.map((hit, index) => this.source(hit, index, root));
          turn.answer = answerFromHits(hits);
          this.emit({ type: 'sources', requestId, sources: turn.sources });
          this.emit({ type: 'answer-delta', requestId, text: turn.answer });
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

  conversation(id: string): Result<Conversation> {
    const conversation = this.conversationsById.get(id);
    return conversation ? ok(conversation) : fail('not-found', `No conversation ${id}.`);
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

  /** The prototype's `folderSummary`: folder names and document names below the folder. */
  folderSummary(folder: MockNode): string {
    const items = this.tree.descendants(folder.id);
    if (!items.length) return '빈 폴더입니다.';
    const groups = [...new Set(items.filter((node) => node.folder).map((node) => node.name))];
    const topics = [
      ...new Set(
        items.filter((node) => !node.folder).map((node) => node.name.replace(/\.[^.]+$/, '')),
      ),
    ];
    const parts: string[] = [];
    if (groups.length) parts.push(`${groups.join(' · ')} 폴더`);
    if (topics.length) parts.push(topics.join(', '));
    return parts.join('에 걸쳐 ') + (topics.length ? ' 자료가 있습니다.' : '가 있습니다.');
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

  private source(hit: Hit, index: number, root: MockNode): Source {
    const showsText = hit.bodyHits.length > 0 || (hit.contextMatch && hit.body !== '');
    const source: Source = {
      number: index + 1,
      fileId: fileIdOf(hit.node.id),
      path: this.tree.pathOf(hit.node.id),
      name: hit.node.name,
      relativeFolder: this.relativeFolder(hit.node, root),
      matchedIn: hit.contextMatch ? 'attachment' : hit.bodyHits.length ? 'body' : 'name',
      matchedTerms: hit.contextMatch ? [] : hit.bodyHits.length ? hit.bodyHits : hit.nameHits,
      attached: hit.focused,
    };
    return showsText ? { ...source, excerpt: hit.body } : source;
  }

  /** The folder relative to the root, with `..` for attached items outside it. */
  private relativeFolder(node: MockNode, root: MockNode): string[] {
    const from = this.tree.ancestors(root.id);
    const to = this.tree.ancestors(node.parent);
    let shared = 0;
    while (shared < from.length && shared < to.length && from[shared]?.id === to[shared]?.id) {
      shared++;
    }
    return [...from.slice(shared).map(() => '..'), ...to.slice(shared).map((n) => n.name)];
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
