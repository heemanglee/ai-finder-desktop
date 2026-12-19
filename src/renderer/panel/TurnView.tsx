import { useEffect, useRef, useState } from 'react';
import type { Source } from '../../shared/assistant';
import type { ItemSearchState } from '../../shared/search-scope';
import { SettingsButton } from '../access-settings';
import { FileIcon } from '../FileIcon';
import { Icon } from '../Icon';
import { SearchMark } from '../SearchMark';
import { sourceKey, useAssistantStore } from '../store/assistant-store';
import {
  activeStep,
  answerParts,
  isFinished,
  progressText,
  sourceFolderLabel,
  sourceReason,
  stepLabels,
  type Turn,
} from './answer-turn';

/** How long a source card stays highlighted after its number in the answer is clicked. */
const FLASH_MS = 900;

function cardId(turnKey: number, number: number): string {
  return `source-${sourceKey(turnKey, number)}`;
}

function Steps({ turn, rootName }: { turn: Turn; rootName: string }) {
  const at = activeStep(turn.stage);
  return (
    <ol className="steps">
      {stepLabels(rootName, turn.candidateCount).map((label, index) => (
        <li key={index} className={index < at ? 'done' : index === at ? 'active' : ''}>
          <span className="step-mark">
            {index < at ? (
              <Icon name="check" />
            ) : index === at ? (
              <span className="spinner"></span>
            ) : (
              <span className="dot"></span>
            )}
          </span>
          <span>{label}</span>
        </li>
      ))}
    </ol>
  );
}

/** The answer with each [n] as a button that scrolls to source card n and highlights it. */
function Answer({ turn }: { turn: Turn }) {
  return (
    <p className="answer">
      {answerParts(turn.answer).map((part, index) =>
        'text' in part ? (
          part.text
        ) : (
          <button
            key={index}
            type="button"
            className="cite"
            aria-label={`근거 ${String(part.cite)}로 이동`}
            onClick={() => {
              const card = document.getElementById(cardId(turn.key, part.cite));
              card?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
              card?.classList.add('flash');
              setTimeout(() => card?.classList.remove('flash'), FLASH_MS);
            }}
          >
            {part.cite}
          </button>
        ),
      )}
    </p>
  );
}

interface SourceCardProps {
  turnKey: number;
  source: Source;
  mark: ItemSearchState;
  chosen: boolean;
  onChoose: () => void;
}

function SourceCard({ turnKey, source, mark, chosen, onChoose }: SourceCardProps) {
  const error = useAssistantStore((state) => state.sourceErrors[sourceKey(turnKey, source.number)]);
  const { openSource, revealSource } = useAssistantStore.getState();
  const open = () => void openSource(turnKey, source.path);
  return (
    <div id={cardId(turnKey, source.number)} className={chosen ? 'source chosen' : 'source'}>
      <button
        type="button"
        className="source-main"
        aria-label={`근거 ${String(source.number)} ${source.name}`}
        onClick={onChoose}
        onDoubleClick={open}
        onKeyDown={(event) => {
          if (event.key !== 'Enter') return;
          event.preventDefault();
          open();
        }}
      >
        <FileIcon name={source.name} kind="file" size={28} />
        <span className="source-title">
          <span className="source-name">
            <span className="num">{`[${String(source.number)}]`}</span>
            {source.name}
            <SearchMark state={mark} kind="file" />
          </span>
          <span className="source-path">{sourceFolderLabel(source)}</span>
        </span>
      </button>
      <p className="source-reason">
        {source.attached && <span className="source-tag">첨부 항목</span>}
        {sourceReason(source)}
      </p>
      {source.excerpt !== undefined && <q>{source.excerpt}</q>}
      <div className="source-actions">
        <button type="button" onClick={open}>
          <Icon name="open" />
          열기
        </button>
        <button type="button" onClick={() => void revealSource(turnKey, source.path)}>
          <Icon name="reveal" />
          폴더에서 보기
        </button>
      </div>
      {error !== undefined && (
        <p className="source-error" role="alert">
          <Icon name="warn" />
          {error.text}
          {error.settings && <SettingsButton />}
        </p>
      )}
    </div>
  );
}

/**
 * One question and its answer: the question bubble, the progress steps while
 * the answer is prepared, then the answer and its source cards.
 */
export function TurnView({ turn, rootName }: { turn: Turn; rootName: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [chosen, setChosen] = useState<number | null>(null);
  const finished = isFinished(turn);

  // As in the prototype, the turn scrolls into view when it is asked and when it is answered.
  useEffect(() => {
    ref.current?.scrollIntoView({ block: 'nearest' });
  }, [finished]);

  const sources = turn.sources ?? [];
  return (
    <div className="turn" ref={ref}>
      <div className="bubble">
        <p className="question">{turn.question}</p>
      </div>
      {turn.attachedNames.length > 0 && (
        <div className="bubble-attachments">
          <Icon name="clip" />
          {`우선 검색 · ${turn.attachedNames.join(', ')}`}
        </div>
      )}
      <div className="assistant">
        <span className="avatar" aria-hidden="true">
          <Icon name="sparkle" />
        </span>
        <div className="assistant-body">
          <p className="progress" role="status">
            {turn.stage === 'done' && <Icon name="check" />}
            {progressText(turn, rootName)}
            {turn.stage === 'failed' && turn.failureSettings && <SettingsButton />}
          </p>
          {!finished && <Steps turn={turn} rootName={rootName} />}
          {turn.answer !== '' && <Answer turn={turn} />}
          {sources.length > 0 && (
            <div className="sources">
              <h4>{`근거 파일 ${String(sources.length)}개`}</h4>
              {sources.map((source) => (
                <SourceCard
                  key={source.number}
                  turnKey={turn.key}
                  source={source}
                  mark={turn.marks[source.path] ?? null}
                  chosen={chosen === source.number}
                  onChoose={() => {
                    setChosen(source.number);
                  }}
                />
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
