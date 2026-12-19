import { useEffect, useRef, useState } from 'react';
import { aiFinder } from '../api';
import { droppedItem, isItemDrag } from '../drag';
import { pathSteps } from '../format';
import { Icon } from '../Icon';
import { IndexNotice } from '../search-scope/IndexNotice';
import { useAssistantStore } from '../store/assistant-store';
import { useBrowserStore } from '../store/browser-store';
import { useModelStore } from '../store/model-store';
import { useUiStore } from '../store/ui-store';
import { Composer } from './Composer';
import { HistoryView } from './HistoryView';
import { modelNotice } from './model-notice';
import { ModelNotice } from './ModelNotice';
import { TurnView } from './TurnView';

const NONE: string[] = [];

/**
 * The folder line under the panel head: `홈 › ai-finder 및 하위 폴더에서 찾아요`.
 * Steps start at the home folder when the folder is inside it, as the column view does.
 */
function scopeLabel(path: string, homePath: string | undefined): string {
  const steps = pathSteps(path);
  const home = steps.findIndex((step) => step.path === homePath);
  const names = steps.slice(Math.max(home, 0)).map((step) => step.name);
  return `${names.join(' › ')} 및 하위 폴더에서 찾아요`;
}

/**
 * The greeting, the suggested questions, and the drop hint. Before the models
 * are downloaded the questions and the hint are left out: they lead to a
 * question, which cannot be asked yet.
 */
function Welcome({ folderName, modelsReady }: { folderName: string; modelsReady: boolean }) {
  const suggestions = useAssistantStore((state) => (modelsReady ? state.suggestions : NONE));
  const ask = useAssistantStore((state) => state.ask);
  return (
    <div id="welcome">
      <span className="hello-badge" aria-hidden="true">
        <Icon name="sparkle" />
      </span>
      <h3>반가워요!</h3>
      <p id="greeting">{`‘${folderName}’에서 무엇을 찾아볼까요?`}</p>
      <div id="suggestions">
        {suggestions.map((question) => (
          <button key={question} type="button" onClick={() => void ask(question)}>
            <Icon name="sparkle" />
            <span>{question}</span>
          </button>
        ))}
      </div>
      <p className="drop-hint" hidden={!modelsReady}>
        <Icon name="clip" />
        파일이나 폴더를 이 패널로 끌어오면 그 항목부터 살펴봐요.
      </p>
    </div>
  );
}

/**
 * The file assistant panel: welcome screen with suggested questions, the
 * question and answer thread, and the composer. Items dropped on it are
 * attached to the next question.
 */
export function Panel() {
  const panelOpen = useUiStore((state) => state.panelOpen);
  const folderPath = useBrowserStore((state) => state.view?.folder.path);
  const folderName = useBrowserStore((state) => state.view?.folder.name ?? '');
  const homePath = useBrowserStore(
    (state) => state.places.find((place) => place.role === 'home')?.path,
  );
  const conversation = useAssistantStore((state) => state.conversation);
  const turns = useAssistantStore((state) => state.turns);
  const historyOpen = useAssistantStore((state) => state.historyOpen);
  // Until both models are ready the install notice takes the notice place first.
  const notice = modelNotice(useModelStore((state) => state.statuses));
  const modelsReady = notice === null;
  const [dropReady, setDropReady] = useState(false);
  const queryRef = useRef<HTMLTextAreaElement>(null);

  // Subscribed before any question is asked, so no event of an answer is missed.
  useEffect(
    () =>
      aiFinder().assistant.onEvent((event) => {
        useAssistantStore.getState().receive(event);
      }),
    [],
  );

  // Suggested questions follow the folder open in the browser, and change when a new index is published.
  useEffect(() => {
    if (folderPath === undefined) return;
    void useAssistantStore.getState().loadSuggestions(folderPath);
    return aiFinder().searchScope.onEvent((event) => {
      if (event.type === 'published') {
        void useAssistantStore.getState().loadSuggestions(folderPath);
      }
    });
  }, [folderPath]);

  // Opening the panel puts the cursor in the question box, as in the prototype.
  useEffect(() => {
    if (panelOpen) queryRef.current?.focus();
  }, [panelOpen]);

  // A drag that ends anywhere, dropped or not, takes the drop overlay away.
  useEffect(() => {
    const clear = () => {
      setDropReady(false);
    };
    document.addEventListener('dragend', clear);
    return () => {
      document.removeEventListener('dragend', clear);
    };
  }, []);

  const rootPath = conversation?.rootPath ?? folderPath;
  const rootName = rootPath === undefined ? '' : (pathSteps(rootPath).at(-1)?.name ?? '');
  const { newConversation, toggleHistory } = useAssistantStore.getState();

  return (
    <aside
      id="panel"
      aria-label="파일 도우미"
      hidden={!panelOpen}
      className={[dropReady && 'drop-ready', historyOpen && 'history-open']
        .filter(Boolean)
        .join(' ')}
      onDragOver={(event) => {
        // Without the models nothing can be asked about the item, so the panel takes no drop.
        if (!modelsReady || !isItemDrag(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
        setDropReady(true);
      }}
      onDragLeave={(event) => {
        if (!(
          event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)
        )) {
          setDropReady(false);
        }
      }}
      onDrop={(event) => {
        event.preventDefault();
        setDropReady(false);
        const item = droppedItem(event);
        if (!item) return;
        useAssistantStore.getState().attach({ path: item.path, name: item.name, kind: item.kind });
        queryRef.current?.focus();
      }}
    >
      <div className="panel-head">
        <span className="assistant-badge" aria-hidden="true">
          <Icon name="sparkle" />
        </span>
        <h2>파일에 질문하기</h2>
        <button
          id="restart"
          type="button"
          className="icon-button"
          aria-label="새 대화"
          title="새 대화"
          hidden={conversation === null}
          onClick={() => {
            newConversation();
            queryRef.current?.focus();
          }}
        >
          <Icon name="compose" />
        </button>
        <button
          id="history-toggle"
          type="button"
          className="icon-button"
          aria-label="대화 기록"
          title="대화 기록"
          aria-expanded={historyOpen}
          aria-controls="history-view"
          onClick={toggleHistory}
        >
          <Icon name="clock" />
        </button>
      </div>
      <p id="scope" className="scope">
        <Icon name="folder-line" />
        <span>{rootPath === undefined ? '' : scopeLabel(rootPath, homePath)}</span>
      </p>
      {notice ? (
        <ModelNotice notice={notice} />
      ) : rootPath === undefined ? (
        <div id="index-notice" className="index-notice" hidden></div>
      ) : (
        <IndexNotice folder={rootPath} />
      )}
      <HistoryView />
      <div id="thread">
        {conversation === null && <Welcome folderName={folderName} modelsReady={modelsReady} />}
        <div id="results">
          {turns.map((turn) => (
            <TurnView key={turn.key} turn={turn} rootName={rootName} />
          ))}
        </div>
      </div>
      <Composer queryRef={queryRef} modelsReady={modelsReady} />
      <small className="composer-hint">Enter로 보내기 · Shift+Enter로 줄바꿈</small>
      <div className="drop-overlay" aria-hidden="true">
        <Icon name="clip" />
        여기에 놓으면 이 항목부터 살펴봐요
      </div>
    </aside>
  );
}
