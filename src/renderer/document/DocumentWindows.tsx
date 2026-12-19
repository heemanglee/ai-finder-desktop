import { useEffect, useRef, useState, type KeyboardEvent, type SubmitEvent } from 'react';
import type { FileEntry, TextFile } from '../../shared/files';
import type { Result } from '../../shared/result';
import { offersSettings, SettingsButton } from '../access-settings';
import { aiFinder } from '../api';
import { FileIcon } from '../FileIcon';
import { dateLabel, kindLabel, sizeLabel } from '../format';
import { Icon } from '../Icon';
import { showChangesAround } from '../menu/commands';
import { showFailureNotice } from '../menu/failure-notice';
import { isSaveKey, shortcutLabel } from '../shortcuts';
import { useUiStore, type OpenedDocument } from '../store/ui-store';
import { focusItem } from '../views/focus-item';
import type { PreviewBody } from '../views/Preview';
import { OPEN_TITLE, readFailure, saveFailure } from './failure-text';

// The editor and quick look (`#editor`, `#quicklook`, and `#close-confirm` in
// the prototype). Both are 640 × 480 whatever the text's length. The editor is
// a modal dialog. Quick look is not, so the list keeps the focus and the arrow
// keys move what it shows.

/** Runs a preload call. A call main has no handler for rejects, which counts as `internal`. */
async function settle<T>(call: () => Promise<Result<T>>): Promise<Result<T>> {
  try {
    return await call();
  } catch (error) {
    return { ok: false, error: { code: 'internal', message: String(error) } };
  }
}

/** The window for `openedDocument`: the editor, quick look, or nothing. */
export function DocumentWindows() {
  const opened = useUiStore((state) => state.openedDocument);
  if (!opened) return null;
  // A new key for each file draws a fresh window, so nothing of the last file stays.
  return opened.mode === 'editor' ? (
    <EditorLoader key={`editor:${opened.path}`} document={opened} />
  ) : (
    <QuickLook key={`quicklook:${opened.path}`} entry={opened.entry} />
  );
}

/**
 * Reads the file, then shows the editor. A file over 800,000 bytes or not text
 * opens in quick look instead, without a message (MVP spec "편집 창 저장 규칙").
 */
function EditorLoader({ document }: { document: OpenedDocument }) {
  const [file, setFile] = useState<TextFile | null>(null);

  useEffect(() => {
    let live = true;
    void settle(() => aiFinder().files.readText(document.path)).then((result) => {
      if (!live) return;
      if (result.ok) {
        setFile(result.value);
        return;
      }
      const failure = readFailure(result.error.code);
      const ui = useUiStore.getState();
      if (failure.kind === 'quicklook') {
        ui.openDocument({ ...document, mode: 'quicklook' });
        return;
      }
      ui.closeDocument();
      if (failure.kind === 'notice') {
        const refresh = failure.refresh;
        showFailureNotice(
          OPEN_TITLE,
          failure.text,
          result.error.code,
          refresh ? () => void showChangesAround(document.path) : undefined,
        );
      }
    });
    return () => {
      live = false;
    };
  }, [document]);

  return file ? <Editor entry={document.entry} file={file} /> : null;
}

/**
 * The editor: the text with the cursor at its start, "— 편집됨" once it differs
 * from what was read, and 취소 / 저장. Saving (저장, ⌘S, Ctrl+S on Windows) writes
 * the file and closes. 취소 and Esc close at once when nothing changed, and ask
 * 저장 / 저장 안 함 / 취소 first otherwise (MVP spec "저장하지 않고 닫기").
 */
function Editor({ entry, file }: { entry: FileEntry; file: TextFile }) {
  const { platform } = aiFinder();
  const dialog = useRef<HTMLDialogElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const saving = useRef(false);
  /** Set when the editor closes itself, so its close event can tell other closes apart. */
  const closing = useRef(false);
  /** Where the cursor and the scroll were when the confirmation opened. */
  const place = useRef({ start: 0, end: 0, scrollTop: 0 });
  const [text, setText] = useState(file.text);
  // A new number for each confirmation, so asking again right after one closed draws a new one.
  const asked = useRef(0);
  const [confirming, setConfirming] = useState<number | null>(null);
  // Why saving failed, and whether "설정 열기" follows (a permission failure on macOS).
  const [failure, setFailure] = useState<{ text: string; settings: boolean } | null>(null);
  // The same condition shows "— 편집됨" and asks before closing. Undoing the
  // edits back to the text that was read counts as no change.
  const dirty = text !== file.text;

  useEffect(() => {
    const node = dialog.current;
    const field = textarea.current;
    if (!node || !field) return;
    if (!node.open) node.showModal();
    field.focus();
    field.setSelectionRange(0, 0);
    field.scrollTop = 0;
  }, []);

  /** Closes the editor and gives the focus back to the file's item. */
  const close = () => {
    closing.current = true;
    // Closing the dialog first makes the list leave the inert state, so it can take the focus.
    dialog.current?.close();
    useUiStore.getState().closeDocument();
    focusItem(entry.path);
  };

  /** Remembers where the cursor and the scroll are, for `backToText`. */
  const rememberPlace = () => {
    const field = textarea.current;
    if (!field) return;
    place.current = {
      start: field.selectionStart,
      end: field.selectionEnd,
      scrollTop: field.scrollTop,
    };
  };

  /**
   * Writes the file and closes, or shows why it could not and goes back to the
   * text. Saving from the confirmation keeps the place remembered when it
   * opened. Saving from 저장 or the save key remembers the place now.
   */
  const save = async (fromConfirmation = false) => {
    if (saving.current) return;
    if (!fromConfirmation) rememberPlace();
    saving.current = true;
    const result = await settle(() =>
      aiFinder().files.writeText({
        path: file.path,
        text: textarea.current?.value ?? text,
        modifiedAt: file.modifiedAt,
      }),
    );
    saving.current = false;
    if (!result.ok) {
      const text = saveFailure(result.error.code);
      setFailure(
        text === null
          ? null
          : { text, settings: offersSettings(result.error.code, aiFinder().platform) },
      );
      backToText();
      return;
    }
    close();
    // The size and date in the list change. In the app the folder watch also reports it.
    void showChangesAround(entry.path);
  };

  const requestClose = () => {
    if (!dirty) {
      close();
      return;
    }
    rememberPlace();
    asked.current += 1;
    setConfirming(asked.current);
  };

  /**
   * Gives the text the focus with the cursor and the scroll where they were.
   * Closing the confirmation gives the focus back to the text, but Chromium 156
   * then puts the cursor at the start and ignores typing until the text is
   * focused again, so it is blurred and focused (checked in Chromium and
   * Electron, AIF-23).
   */
  const backToText = () => {
    const field = textarea.current;
    if (!field) return;
    const { start, end, scrollTop } = place.current;
    field.blur();
    field.focus();
    field.setSelectionRange(start, end);
    field.scrollTop = scrollTop;
  };

  const onConfirmed = (key: number, choice: string) => {
    setConfirming((current) => (current === key ? null : current));
    if (choice === 'save') void save(true);
    else if (choice === 'discard') close();
    // 취소 and Esc go back to the text, with the edits and the cursor as they were.
    else backToText();
  };

  const onSubmit = (event: SubmitEvent<HTMLFormElement>) => {
    // The editor closes only after a save has finished or the user has chosen.
    event.preventDefault();
    const { submitter } = event.nativeEvent;
    if (!(submitter instanceof HTMLButtonElement)) return;
    if (submitter.value === 'save') void save();
    else requestClose();
  };

  /**
   * The browser closed the editor without `close`: a close request the page
   * could not cancel. The edits must not be lost and the window must not stay
   * closed while `openedDocument` still names it, so an editor with changes
   * opens again with the text as it was, and one without finishes closing.
   */
  const onClosedByBrowser = () => {
    if (closing.current) return;
    const node = dialog.current;
    if (!dirty || !node) {
      close();
      return;
    }
    rememberPlace();
    node.showModal();
    backToText();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDialogElement>) => {
    if (event.key === 'Escape') {
      // Esc is handled here rather than in the dialog's cancel event. A key
      // press is not a user activation, so after an Esc or two in a row
      // Chromium makes the cancel event impossible to cancel, and the editor
      // would close with the edits. Preventing the keydown keeps Esc from
      // becoming a close request at all (checked in an Electron 45 window, AIF-23).
      event.preventDefault();
      if (!event.nativeEvent.isComposing) requestClose();
      return;
    }
    // ⌘S and Ctrl+S save wherever the focus is in the editor.
    if (isSaveKey(event, platform)) {
      event.preventDefault();
      void save();
    }
  };

  const info = `글자 ${Array.from(text).length.toLocaleString('ko-KR')}개 · ${shortcutLabel('S', platform)}로 저장`;

  return (
    <>
      <dialog
        id="editor"
        ref={dialog}
        className="doc-window"
        aria-labelledby="editor-title"
        onKeyDown={onKeyDown}
        onClose={onClosedByBrowser}
        onCancel={(event) => {
          // Other close requests ask first as Esc does.
          event.preventDefault();
          requestClose();
        }}
      >
        <form method="dialog" onSubmit={onSubmit}>
          <header className="doc-bar">
            <span id="editor-icon" className="doc-bar-icon">
              <FileIcon name={entry.name} kind={entry.kind} size={18} />
            </span>
            <strong id="editor-title">{entry.name}</strong>
            <span id="editor-state" className="doc-state">
              {dirty ? '— 편집됨' : ''}
            </span>
          </header>
          <textarea
            id="editor-text"
            ref={textarea}
            aria-label="파일 내용"
            spellCheck={false}
            defaultValue={file.text}
            onChange={(event) => {
              setText(event.currentTarget.value);
              setFailure(null);
            }}
          />
          <footer className="doc-footer">
            {failure ? (
              <small id="editor-info" className="doc-failure" role="alert">
                <Icon name="warn" />
                {failure.text}
                {failure.settings && <SettingsButton />}
              </small>
            ) : (
              <small id="editor-info">{info}</small>
            )}
            <button value="cancel" formNoValidate>
              취소
            </button>
            <button value="save" className="primary">
              저장
            </button>
          </footer>
        </form>
      </dialog>
      {confirming !== null && (
        <CloseConfirm
          key={confirming}
          name={entry.name}
          onChoice={(choice) => {
            onConfirmed(confirming, choice);
          }}
        />
      )}
    </>
  );
}

/**
 * Asks before closing an editor with changes: 저장 안 함 on the left, 취소 and a
 * blue 저장 on the right. 저장 has the focus, so Enter saves. Esc is 취소.
 */
function CloseConfirm({ name, onChoice }: { name: string; onChoice: (choice: string) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const saveButton = useRef<HTMLButtonElement>(null);
  const chosen = useRef(false);

  /**
   * Closes the confirmation and hands over the choice in the same task. The
   * close event comes in a later task, and until then the editor already takes
   * typing: a choice handed over there put the cursor back over a selection
   * made in between, so the next typing went into the middle of the text (AIF-76).
   */
  const choose = (choice: string) => {
    if (chosen.current) return;
    chosen.current = true;
    if (dialog.current?.open) dialog.current.close(choice);
    onChoice(choice);
  };

  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    if (!node.open) {
      node.returnValue = '';
      node.showModal();
    }
    saveButton.current?.focus();
  }, []);

  return (
    <dialog
      id="close-confirm"
      ref={dialog}
      role="alertdialog"
      aria-labelledby="close-confirm-title"
      aria-describedby="close-confirm-text"
      onKeyDown={(event) => {
        // Esc is 취소, handled here for the same reason as in the editor. Left
        // to the browser, Esc pressed again and again ends in a close request
        // that cannot be cancelled, and as this dialog opened without a user
        // activation it also closes the editor under it (AIF-23).
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        choose('cancel');
      }}
      // A close this dialog did not make itself counts as 취소.
      onClose={() => {
        choose('cancel');
      }}
    >
      <form
        method="dialog"
        onSubmit={(event) => {
          // The buttons choose with their value, closing the dialog in `choose`.
          event.preventDefault();
          const { submitter } = event.nativeEvent;
          choose(submitter instanceof HTMLButtonElement ? submitter.value : 'cancel');
        }}
      >
        <h2 id="close-confirm-title">{`‘${name}’의 변경 내용을 저장할까요?`}</h2>
        <p id="close-confirm-text">저장하지 않으면 고친 내용이 사라져요.</p>
        <div className="end">
          <button value="discard" className="discard">
            저장 안 함
          </button>
          <button value="cancel" formNoValidate>
            취소
          </button>
          <button ref={saveButton} value="save" className="primary">
            저장
          </button>
        </div>
      </form>
    </dialog>
  );
}

/**
 * Quick look: the start of a text file or a thumbnail, and for anything else a
 * large icon with the kind, size, and modified date. A failed preview shows
 * the same details without a message (MVP spec "미리보기 데이터").
 */
function QuickLook({ entry }: { entry: FileEntry }) {
  // Undefined while the preview loads, null when there is only the details to show.
  const [body, setBody] = useState<PreviewBody | null | undefined>(
    entry.kind === 'folder' ? null : undefined,
  );

  useEffect(() => {
    if (entry.kind === 'folder') return;
    let live = true;
    void settle(() => aiFinder().files.preview(entry.path)).then((result) => {
      if (!live) return;
      // An empty text file has nothing to show either, as in the prototype.
      const shown = result.ok ? result.value : null;
      const empty = !shown || shown.kind === 'none' || (shown.kind === 'text' && !shown.text);
      setBody(empty ? null : shown);
    });
    return () => {
      live = false;
    };
  }, [entry.kind, entry.path]);

  return (
    <div id="quicklook" className="quicklook" role="dialog" aria-labelledby="ql-title">
      <header className="doc-bar">
        <button
          id="ql-close"
          type="button"
          className="icon-button"
          aria-label="미리보기 닫기"
          title="닫기 (Space)"
          onClick={() => {
            useUiStore.getState().closeDocument();
          }}
        >
          <Icon name="close" />
        </button>
        <span id="ql-icon" className="doc-bar-icon">
          <FileIcon name={entry.name} kind={entry.kind} size={18} />
        </span>
        <strong id="ql-title">{entry.name}</strong>
      </header>
      <div id="ql-body" className="doc-body">
        {body?.kind === 'text' && <pre className="doc-text">{body.text}</pre>}
        {body?.kind === 'image' && (
          <div className="doc-image">
            <img src={body.dataUrl} alt="" />
          </div>
        )}
        {body === null && <FileDetails entry={entry} />}
      </div>
    </div>
  );
}

/** A large icon, the name, and the kind, size, and modified date. */
function FileDetails({ entry }: { entry: FileEntry }) {
  return (
    <div className="doc-empty">
      <FileIcon name={entry.name} kind={entry.kind} size={128} />
      <p className="preview-name">{entry.name}</p>
      <dl className="preview-meta">
        <dt>종류</dt>
        <dd>{kindLabel(entry)}</dd>
        <dt>크기</dt>
        <dd>{sizeLabel(entry)}</dd>
        <dt>수정일</dt>
        <dd>{dateLabel(entry)}</dd>
      </dl>
    </div>
  );
}
