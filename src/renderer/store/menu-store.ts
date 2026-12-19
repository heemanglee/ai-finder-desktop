import { create } from 'zustand';
import type { MenuGroup } from '../menu/menu-model';

/** An open right-click menu: where the pointer was and the groups to draw. */
export interface OpenMenu {
  x: number;
  y: number;
  groups: MenuGroup[];
}

/**
 * A failure shown as a line inside the dialog with "설정 열기" right after it,
 * instead of on the field: a permission failure on macOS (MVP spec "접근 권한이
 * 없을 때", 대화상자 안 문구).
 */
export interface SettingsLine {
  text: string;
  settings: true;
}

/**
 * What a dialog's confirm button does. It resolves to null when the dialog may
 * close. Otherwise the dialog stays open, showing the message on the field, or
 * nothing for an empty message, or a line with "설정 열기".
 */
type Submit<T> = (value: T) => Promise<string | SettingsLine | null>;

/**
 * A dialog over the window (screen contract "Dialog"): a name to type for
 * rename and new folder, a folder to choose for copy and move, or a question
 * to confirm. Its buttons are 취소 and 확인. A notice of a failed operation has
 * only 닫기.
 */
export type DialogRequest =
  | { kind: 'name'; title: string; value: string; submit: Submit<string> }
  | {
      kind: 'folder';
      title: string;
      options: { path: string; label: string }[];
      submit: Submit<string>;
    }
  | {
      kind: 'confirm';
      title: string;
      text: string;
      submit: Submit<null>;
      /** The confirm button's label. Defaults to 확인. */
      okLabel?: string;
      /** Names the dialog by its title (`aria-labelledby`), as the large folder confirmation does. */
      labelled?: boolean;
      /** Runs when the dialog closes without confirming: 취소 or Esc. */
      cancelled?: () => void;
      /** Tells the dialog apart, so it can be closed when what it asks about is gone. */
      tag?: string;
    }
  /**
   * A failure notice with one button, 닫기, and one paragraph or more. `closed`
   * runs once it closes. An `action` adds a blue button to the right of 닫기
   * (renamed from 취소), which closes the notice and then runs it: "설정 열기",
   * "모델 내려받기".
   */
  | {
      kind: 'notice';
      title: string;
      text: string | string[];
      closed?: (() => void) | undefined;
      action?: { label: string; run: () => void };
    };

interface MenuState {
  menu: OpenMenu | null;
  /** The open dialog, with a number that changes for every new one. */
  dialog: (DialogRequest & { id: number }) | null;
  showMenu: (menu: OpenMenu) => void;
  closeMenu: () => void;
  showDialog: (dialog: DialogRequest) => void;
  closeDialog: () => void;
  /** Closes the open dialog if it has the tag, without running its `cancelled`. */
  closeDialogTagged: (tag: string) => void;
}

let dialogs = 0;

export const useMenuStore = create<MenuState>()((set) => ({
  menu: null,
  dialog: null,
  showMenu: (menu) => {
    set({ menu });
  },
  closeMenu: () => {
    set({ menu: null });
  },
  showDialog: (dialog) => {
    dialogs += 1;
    set({ dialog: { ...dialog, id: dialogs }, menu: null });
  },
  closeDialog: () => {
    set({ dialog: null });
  },
  closeDialogTagged: (tag) => {
    set((state) =>
      state.dialog?.kind === 'confirm' && state.dialog.tag === tag ? { dialog: null } : {},
    );
  },
}));
