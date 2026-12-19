import { useEffect, useRef, useState, type SubmitEvent } from 'react';
import { useMenuStore, type DialogRequest } from './store/menu-store';

/**
 * The dialog of the menus (`#dialog` in the prototype): a native modal
 * `<dialog>` with a title, one field or a sentence, and 취소 / 확인, or only
 * 닫기 for a failure notice (prototype `modal(title, paragraph, null)`). The name
 * field opens with its text selected. A rejected input keeps the dialog open
 * and shows the message under the field. 확인 or Enter again retries with the same
 * value, and changing the value clears the message. Esc and 취소 close it.
 */
export function Dialog() {
  const dialog = useMenuStore((state) => state.dialog);
  // A new key for each request draws a fresh dialog, so a field never keeps the last one's text.
  return dialog ? <DialogWindow key={dialog.id} request={dialog} /> : null;
}

function DialogWindow({ request }: { request: DialogRequest & { id: number } }) {
  const closeDialog = useMenuStore((state) => state.closeDialog);
  const ref = useRef<HTMLDialogElement>(null);
  const finished = useRef(false);

  /**
   * Closes the dialog and runs what follows in the same task: `closed` of a
   * notice, `cancelled` of a confirmation left without confirming. The close
   * event comes in a later task, and a dialog opened in between replaces this
   * one, which then never sees its close event, so 닫기 or 취소 lost what
   * should follow (AIF-77). Only the store entry of this dialog is cleared, so
   * a dialog its operation opened stays.
   */
  const finish = (confirmed: boolean) => {
    if (finished.current) return;
    finished.current = true;
    if (ref.current?.open) ref.current.close(confirmed ? 'ok' : 'cancel');
    closeDialog(request.id);
    if (request.kind === 'notice') request.closed?.();
    if (request.kind === 'confirm' && !confirmed) request.cancelled?.();
  };
  const field = useRef<HTMLInputElement & HTMLSelectElement>(null);
  const okButton = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  // A confirm dialog has no field: its failure shows under the text.
  const [failure, setFailure] = useState('');

  // The last failure stays on the field as its validity message, and a field with one
  // fails the browser's form check, which would stop the submit before onSubmit runs.
  // Confirming again with the same value retries the operation, so the message is
  // dropped right before the form is checked. A new failure puts it back.
  const clearFailure = () => {
    field.current?.setCustomValidity('');
  };

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    node.returnValue = '';
    node.showModal();
    if (request.kind === 'name') {
      field.current?.focus();
      field.current?.select();
    }
  }, [request.kind]);

  const onSubmit = (event: SubmitEvent<HTMLFormElement>) => {
    // The dialog closes itself in `finish`, not by the form's dialog method.
    event.preventDefault();
    const { submitter } = event.nativeEvent;
    if (!(submitter instanceof HTMLButtonElement) || submitter.value !== 'ok') {
      finish(false);
      return;
    }
    // The dialog closes only once the operation has finished, so wait here.
    if (busy) return;
    setBusy(true);
    void submit(request, field.current?.value ?? '').then((message) => {
      setBusy(false);
      if (message === null) {
        finish(true);
        return;
      }
      if (request.kind === 'confirm') setFailure(message);
      const input = field.current;
      if (input && message) {
        input.setCustomValidity(message);
        input.reportValidity();
      }
    });
  };

  return (
    <dialog
      id="dialog"
      ref={ref}
      onKeyDown={(event) => {
        // Esc is 취소, closed here rather than by the browser so that what
        // follows runs at once. A key that ends a composition stays the field's.
        // The key stops here: `finish` has already cleared the dialog from the
        // store, so the document's listeners, which run after React's root
        // listener, would take it for an Esc with no dialog open and close the
        // search scope popover under it too (MVP spec "Esc").
        if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        finish(false);
      }}
      // A close this dialog did not make counts as 취소.
      onClose={() => {
        finish(false);
      }}
      aria-labelledby={request.kind === 'confirm' && request.labelled ? 'dialogTitle' : undefined}
    >
      <form
        method="dialog"
        onSubmit={onSubmit}
        onKeyDown={(event) => {
          // Enter in the name field confirms. The browser would press the first button, 취소.
          if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
          if (!(event.target instanceof HTMLInputElement)) return;
          event.preventDefault();
          clearFailure();
          event.currentTarget.requestSubmit(okButton.current);
        }}
      >
        <h2 id="dialogTitle">{request.title}</h2>
        <div id="fields">
          {request.kind === 'name' && (
            <input
              ref={field}
              required
              aria-label="이름"
              defaultValue={request.value}
              onInput={(event) => {
                event.currentTarget.setCustomValidity('');
              }}
            />
          )}
          {request.kind === 'folder' && (
            <select
              ref={field}
              aria-label="대상 폴더"
              onChange={(event) => {
                event.currentTarget.setCustomValidity('');
              }}
            >
              {request.options.map((option) => (
                <option key={option.path} value={option.path}>
                  {option.label}
                </option>
              ))}
            </select>
          )}
          {(request.kind === 'confirm' || request.kind === 'notice') && <p>{request.text}</p>}
          {failure && (
            <p className="dialog-error" role="alert">
              {failure}
            </p>
          )}
        </div>
        <div className="end">
          <button value="cancel" formNoValidate>
            {request.kind === 'notice' ? '닫기' : '취소'}
          </button>
          {request.kind !== 'notice' && (
            <button id="ok" ref={okButton} value="ok" className="primary" onClick={clearFailure}>
              {(request.kind === 'confirm' && request.okLabel) || '확인'}
            </button>
          )}
        </div>
      </form>
    </dialog>
  );
}

/** Runs the request's operation with the field's value. Names are sent without surrounding spaces. */
function submit(request: DialogRequest, value: string): Promise<string | null> {
  if (request.kind === 'name') return request.submit(value.trim());
  if (request.kind === 'folder') return request.submit(value);
  if (request.kind === 'notice') return Promise.resolve(null);
  return request.submit(null);
}
