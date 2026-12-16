import { useEffect } from 'react';
import type { FileEntry } from '../../shared/files';
import type { ItemSearchState } from '../../shared/search-scope';
import { FileIcon } from '../FileIcon';
import { dateLabel, kindLabel, locationLabel, sizeLabel } from '../format';
import { SearchMark } from '../SearchMark';
import { useViewStore } from '../store/view-store';

/** Reads the start of the previewed file while it is shown. */
export function usePreviewText(entry: FileEntry | null): string {
  const loadPreview = useViewStore((state) => state.loadPreview);
  const preview = useViewStore((state) => state.preview);
  useEffect(() => {
    void loadPreview(entry);
  }, [loadPreview, entry]);
  return entry && preview?.path === entry.path ? preview.text : '';
}

interface PreviewProps {
  entry: FileEntry;
  mark: ItemSearchState;
  /** The icon size. 0 leaves the icon out, as the gallery draws it on the stage. */
  artSize: number;
  text: string;
  className?: string;
}

/**
 * The details the column view and the gallery show for an item: icon, name,
 * kind and size, modified date, location, and the start of a text file.
 */
export function PreviewDetails({ entry, mark, artSize, text, className }: PreviewProps) {
  const folder = entry.kind === 'folder';
  return (
    <div className={className}>
      {artSize > 0 && (
        <div className="stage-art" style={{ width: 'auto', height: 'auto' }}>
          <FileIcon name={entry.name} kind={entry.kind} size={artSize} />
        </div>
      )}
      <p className="preview-name">
        {entry.name}
        <SearchMark state={mark} kind={entry.kind} />
      </p>
      <p className="preview-kind">
        {folder ? kindLabel(entry) : `${kindLabel(entry)} · ${sizeLabel(entry)}`}
      </p>
      <dl className="preview-meta">
        <dt>수정일</dt>
        <dd>{dateLabel(entry)}</dd>
        <dt>위치</dt>
        <dd>{locationLabel(entry.path)}</dd>
      </dl>
      {text && <p className="preview-body">{text}</p>}
    </div>
  );
}
