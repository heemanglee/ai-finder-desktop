import { create } from 'zustand';
import type { MenuGroup } from '../menu/menu-model';

/** An open right-click menu: where the pointer was and the groups to draw. */
export interface OpenMenu {
  x: number;
  y: number;
  groups: MenuGroup[];
}

/**
 * What a dialog's confirm button does. It resolves to null when the dialog may
 * close. Otherwise the dialog stays open, showing the message on the field, or
 * nothing for an empty message.
 */
type Submit<T> = (value: T) => Promise<string | null>;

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
  | { kind: 'confirm'; title: string; text: string; submit: Submit<null> }
  /** A failure notice with one button, 닫기. `closed` runs once it closes. */
  | { kind: 'notice'; title: string; text: string; closed?: (() => void) | undefined };

interface MenuState {
  menu: OpenMenu | null;
  /** The open dialog, with a number that changes for every new one. */
  dialog: (DialogRequest & { id: number }) | null;
  showMenu: (menu: OpenMenu) => void;
  closeMenu: () => void;
  showDialog: (dialog: DialogRequest) => void;
  closeDialog: () => void;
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
}));
