import { m } from '@c3/web-i18n';
import { Skeleton } from '@c3/web-ui/skeleton';

/** Pending skeleton shown only when loading a Note exceeds the router's pending delay. */
export function NoteDetailPending() {
  return (
    <output aria-live="polite" aria-label={m.note_detail_loading()} className="flex flex-col gap-6">
      <span className="sr-only">{m.note_detail_loading()}</span>
      <div className="flex flex-col gap-4 border-b pb-6">
        <Skeleton className="h-10 w-2/3" />
        <Skeleton className="h-6 w-64 max-w-full" />
      </div>
      <div className="flex max-w-[68ch] flex-col gap-3">
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-5/6" />
        <Skeleton className="h-4 w-2/3" />
      </div>
    </output>
  );
}
