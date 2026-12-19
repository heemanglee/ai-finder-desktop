import { useEffect } from 'react';
import type { FileEntry, FilePreview } from '../../shared/files';
import type { ItemSearchState } from '../../shared/search-scope';
import { FileIcon } from '../FileIcon';
import { dateLabel, kindLabel, locationLabel, sizeLabel } from '../format';
import { SearchMark } from '../SearchMark';
import { useViewStore } from '../store/view-store';

/** What a preview shows besides the details: the start of a text file or a thumbnail. */
export type PreviewBody = Exclude<FilePreview, { kind: 'none' }>;

/**
 * Reads the preview of the shown file (`files.preview`). Null shows only the
 * file's details: while it loads, for files with nothing to show, and when the
 * call fails (MVP spec "미리보기 데이터").
 */
export function usePreview(entry: FileEntry | null): PreviewBody | null {
  const loadPreview = useViewStore((state) => state.loadPreview);
  const preview = useViewStore((state) => state.preview);
  useEffect(() => {
    void loadPreview(entry);
  }, [loadPreview, entry]);
  return entry && preview?.path === entry.path ? preview.body : null;
}

/**
 * The file's icon, or its thumbnail when the preview has one. The thumbnail
 * fits in a square of `imageSize`, by default the icon's size.
 */
export function PreviewArt({
  entry,
  preview,
  size,
  imageSize = size,
}: {
  entry: FileEntry;
  preview: PreviewBody | null;
  size: number;
  imageSize?: number;
}) {
  if (preview?.kind === 'image') {
    return (
      <img
        className="preview-image"
        src={preview.dataUrl}
        alt=""
        style={{ maxWidth: imageSize, maxHeight: imageSize }}
      />
    );
  }
  return <FileIcon name={entry.name} kind={entry.kind} size={size} />;
}

interface PreviewProps {
  entry: FileEntry;
  mark: ItemSearchState;
  /** The icon size. 0 leaves the icon out, as the gallery draws it on the stage. */
  artSize: number;
  preview: PreviewBody | null;
  className?: string;
}

/**
 * The details the column view and the gallery show for an item: icon or
 * thumbnail, name, kind and size, modified date, location, and the start of a
 * text file.
 */
export function PreviewDetails({ entry, mark, artSize, preview, className }: PreviewProps) {
  const folder = entry.kind === 'folder';
  return (
    <div className={className}>
      {artSize > 0 && (
        <div className="stage-art" style={{ width: 'auto', height: 'auto' }}>
          <PreviewArt entry={entry} preview={preview} size={artSize} />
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
      {preview?.kind === 'text' && preview.text && <p className="preview-body">{preview.text}</p>}
    </div>
  );
}
