import { m } from '@c3/web-i18n';
import { Skeleton } from '@c3/web-ui/skeleton';

/** Pending skeleton shown only when loading a Note exceeds the router's pending delay. */
export function NoteDetailPending() {
  return (
    <output aria-live="polite" aria-label={m.note_detail_loading()} className="flex flex-col gap-6">
      <span className="text-muted-foreground text-sm">{m.note_detail_loading()}</span>
      <div className="flex flex-col gap-2 border-b pb-4">
        <Skeleton className="h-8 w-2/3" />
        <Skeleton className="h-4 w-48" />
      </div>
      <div className="flex flex-col gap-2">
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-5/6" />
        <Skeleton className="h-4 w-2/3" />
      </div>
    </output>
  );
}
