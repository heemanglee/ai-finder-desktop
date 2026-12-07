import { beforeEach, describe, expect, it } from 'vitest';
import { useUiStore } from '../../src/renderer/store/ui-store';

describe('ui store', () => {
  beforeEach(() => {
    useUiStore.setState(useUiStore.getInitialState(), true);
  });

  it('starts with the panel closed, as the prototype does on launch', () => {
    expect(useUiStore.getInitialState().panelOpen).toBe(false);
  });

  it('toggles the panel', () => {
    useUiStore.getState().togglePanel();
    expect(useUiStore.getState().panelOpen).toBe(true);
    useUiStore.getState().togglePanel();
    expect(useUiStore.getState().panelOpen).toBe(false);
  });

  it('starts in the list view and switches to the view a toolbar button picks', () => {
    expect(useUiStore.getState().viewMode).toBe('list');
    useUiStore.getState().setViewMode('columns');
    expect(useUiStore.getState().viewMode).toBe('columns');
  });
});
