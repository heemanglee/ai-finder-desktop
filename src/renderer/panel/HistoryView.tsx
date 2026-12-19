import { Fragment } from 'react';
import type { Conversation } from '../../shared/assistant';
import { Icon } from '../Icon';
import { useAssistantStore } from '../store/assistant-store';
import { useBrowserStore } from '../store/browser-store';
import { conversationFolder, NO_CONVERSATIONS, savedAnswer, summaryLine } from './history';

/** "‹ 대화 목록": back to the list, which is read again. */
function BackButton() {
  const showHistory = useAssistantStore((state) => state.showHistory);
  return (
    <button
      type="button"
      className="history-back"
      aria-label="‹ 대화 목록"
      onClick={() => void showHistory()}
    >
      <Icon name="back" />
      대화 목록
    </button>
  );
}

/** A saved conversation as the prototype's `displayArchive` draws it. */
function Archive({
  conversation,
  homePath,
}: {
  conversation: Conversation;
  homePath: string | undefined;
}) {
  return (
    <div className="archive">
      <h3>{conversation.title}</h3>
      <small>{conversationFolder(conversation.rootPath, homePath)}</small>
      {conversation.turns.map((turn, index) => {
        const { answer, sources } = savedAnswer(turn);
        return (
          <Fragment key={index}>
            {index > 0 && <hr />}
            <div className="bubble">
              <p className="question">{turn.question}</p>
            </div>
            {turn.attachedNames.length > 0 && (
              <small className="archive-meta">{`우선 검색 · ${turn.attachedNames.join(', ')}`}</small>
            )}
            <p className="archive-answer">{answer}</p>
            {sources.map((line, number) => (
              <p key={number} className="archive-source">
                {line}
              </p>
            ))}
          </Fragment>
        );
      })}
    </div>
  );
}

/**
 * The conversation history, in place of the thread: the list of conversations,
 * last asked first, or one conversation. A failed read shows one line where
 * the list or the conversation would be.
 */
export function HistoryView() {
  const open = useAssistantStore((state) => state.historyOpen);
  const history = useAssistantStore((state) => state.history);
  const openConversation = useAssistantStore((state) => state.openConversation);
  const homePath = useBrowserStore(
    (state) => state.places.find((place) => place.role === 'home')?.path,
  );

  let content;
  switch (history.view) {
    case 'list':
      content =
        history.conversations === null ? null : history.conversations.length === 0 ? (
          <p className="archive-source">{NO_CONVERSATIONS}</p>
        ) : (
          history.conversations.map((summary) => (
            <button
              key={summary.id}
              type="button"
              className="history-item"
              onClick={() => void openConversation(summary.id)}
            >
              <strong>{summary.title}</strong>
              <small>{summaryLine(summary, homePath)}</small>
            </button>
          ))
        );
      break;
    case 'list-failed':
      content = <p className="archive-source">{history.message}</p>;
      break;
    case 'detail':
      content = (
        <>
          <BackButton />
          <Archive conversation={history.conversation} homePath={homePath} />
        </>
      );
      break;
    case 'detail-failed':
      content = (
        <>
          <BackButton />
          <p className="archive-source">{history.message}</p>
        </>
      );
      break;
  }

  return (
    <div id="history-view" hidden={!open}>
      <h2>대화 기록</h2>
      <small id="history-note"></small>
      <div id="history-content">{open && content}</div>
    </div>
  );
}
