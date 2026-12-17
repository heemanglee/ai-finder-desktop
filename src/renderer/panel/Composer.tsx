import { useLayoutEffect, type RefObject } from 'react';
import { FileIcon } from '../FileIcon';
import { pathSteps } from '../format';
import { Icon } from '../Icon';
import { useAssistantStore } from '../store/assistant-store';

/** The question box grows with its text up to this height, then scrolls. */
const QUERY_MAX_HEIGHT = 110;

/**
 * The question box with the attached items above it. Enter sends, Shift+Enter
 * starts a new line, and Enter while a Korean syllable is being composed does
 * not send. The send button is off while the box is empty or an answer is on its way.
 */
export function Composer({ queryRef }: { queryRef: RefObject<HTMLTextAreaElement | null> }) {
  const draft = useAssistantStore((state) => state.draft);
  const attachments = useAssistantStore((state) => state.attachments);
  const busy = useAssistantStore((state) => state.busy);
  const { setDraft, detach, ask } = useAssistantStore.getState();

  useLayoutEffect(() => {
    const query = queryRef.current;
    if (!query) return;
    query.style.height = 'auto';
    query.style.height = `${String(Math.min(query.scrollHeight, QUERY_MAX_HEIGHT))}px`;
  }, [draft, queryRef]);

  return (
    <form
      id="ask"
      className="composer"
      onSubmit={(event) => {
        event.preventDefault();
        void ask();
      }}
    >
      <div id="attachments" aria-label="질문에 포함할 항목">
        {attachments.map((item) => (
          <div
            key={item.path}
            className="attachment"
            title={pathSteps(item.path)
              .map((step) => step.name)
              .join(' / ')}
          >
            <FileIcon name={item.name} kind={item.kind} size={14} />
            <span className="label">{item.name}</span>
            <button
              type="button"
              aria-label={`${item.name} 첨부 해제`}
              title={`${item.name} 첨부 해제`}
              onClick={() => {
                detach(item.path);
                queryRef.current?.focus();
              }}
            >
              <Icon name="close" />
            </button>
          </div>
        ))}
      </div>
      <div className="composer-row">
        <textarea
          id="query"
          ref={queryRef}
          rows={1}
          aria-label="폴더에 대한 질문"
          placeholder="무엇이든 물어보세요…"
          value={draft}
          onChange={(event) => {
            setDraft(event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            void ask();
          }}
        />
        <button
          type="submit"
          className="send"
          aria-label="전송"
          title="전송 (Enter)"
          disabled={busy || !draft.trim()}
        >
          <Icon name="arrow-up" />
        </button>
      </div>
    </form>
  );
}
