import type { ItemSearchState } from '../../shared/search-scope';
import { aiFinder } from '../api';
import { useAssistantStore } from '../store/assistant-store';
import { useBrowserStore } from '../store/browser-store';
import { useViewStore, type SubfolderListing } from '../store/view-store';

// The marks next to names follow the search scope jobs (screen contract "반영
// 상태 표시"). Each progress event reads the marks of every name on screen again
// and changes only the marks: the lists keep their entries, so rows are not
// drawn again and selection and double-click keep working during a job.

type Marks = Record<string, ItemSearchState>;

/** Every path that shows a mark now: the open folder, expanded rows, columns, and source cards. */
function shownPaths(): string[] {
  const paths = new Set<string>();
  const add = (list: readonly { path: string }[]) => {
    for (const item of list) paths.add(item.path);
  };
  const view = useBrowserStore.getState().view;
  if (view) add(view.entries);
  const { expanded, columns } = useViewStore.getState();
  for (const listing of [...Object.values(expanded), ...Object.values(columns)]) {
    add(listing.entries);
  }
  for (const turn of useAssistantStore.getState().turns) {
    for (const path of Object.keys(turn.marks)) paths.add(path);
  }
  return [...paths];
}

/** The marks of `keys` from `fresh`, keeping the old mark of a path `fresh` does not have. */
function merged(keys: readonly string[], old: Marks, fresh: Marks): Marks {
  return Object.fromEntries(
    keys.map((path) => [path, (path in fresh ? fresh[path] : old[path]) ?? null]),
  );
}

function withMarks(listings: Record<string, SubfolderListing>, fresh: Marks) {
  return Object.fromEntries(
    Object.entries(listings).map(([path, listing]) => [
      path,
      {
        ...listing,
        marks: merged(
          listing.entries.map((entry) => entry.path),
          listing.marks,
          fresh,
        ),
      },
    ]),
  );
}

async function readMarks(): Promise<void> {
  const paths = shownPaths();
  if (!paths.length) return;
  let fresh: Marks;
  try {
    const result = await aiFinder().searchScope.itemStates(paths);
    if (!result.ok) return;
    fresh = result.value;
  } catch {
    // The names keep the marks they had.
    return;
  }
  const view = useBrowserStore.getState().view;
  if (view) {
    const keys = view.entries.map((entry) => entry.path);
    useBrowserStore.setState({ view: { ...view, marks: merged(keys, view.marks, fresh) } });
  }
  const { expanded, columns } = useViewStore.getState();
  useViewStore.setState({
    expanded: withMarks(expanded, fresh),
    columns: withMarks(columns, fresh),
  });
  useAssistantStore.setState((state) => ({
    turns: state.turns.map((turn) => ({
      ...turn,
      marks: merged(Object.keys(turn.marks), turn.marks, fresh),
    })),
  }));
}

let reading: Promise<void> | null = null;
/** Calls so far, and the calls the last read started after. A read covers every call before it. */
let calls = 0;
let covered = 0;

/**
 * Reads the marks of the names on screen again. Calls that come while a read
 * is running are folded into one more read after it, so a burst of events
 * makes at most two reads.
 */
export function refreshMarks(): Promise<void> {
  calls += 1;
  if (reading) return reading;
  reading = (async () => {
    while (covered < calls) {
      covered = calls;
      await readMarks();
    }
    reading = null;
  })();
  return reading;
}
