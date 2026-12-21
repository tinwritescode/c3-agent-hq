import type { NoteResponseDto } from '@c3/api-contract';
import { listNotesInfiniteOptions } from '@c3/api-contract/react-query';
import { useApiClient } from '@c3/web-data-access/api-client';
import { isTemporaryNoteId, usePendingOfflineUpdateIds } from '@c3/web-data-access/offline-sync';
import { getLocale, m } from '@c3/web-i18n';
import { Badge } from '@c3/web-ui/badge';
import { Button } from '@c3/web-ui/button';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from '@c3/web-ui/empty';
import { Input } from '@c3/web-ui/input';
import { Item, ItemContent, ItemDescription, ItemGroup } from '@c3/web-ui/item';
import { Skeleton } from '@c3/web-ui/skeleton';
import { useSuspenseInfiniteQuery } from '@tanstack/react-query';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';

import {
  DEFAULT_NOTES_SEARCH,
  filterAndSortNotes,
  NOTE_SORTS,
  type NoteSort,
  type NotesSearch,
  notesSearchSchema,
} from './notes-search';

const SORT_LABELS: Readonly<Record<NoteSort, () => string>> = {
  newest: m.note_list_sort_newest,
  oldest: m.note_list_sort_oldest,
  title: m.note_list_sort_title,
};

export interface NoteListProps {
  /** Current search and sort state, owned by the route URL when rendered in the app. */
  readonly search?: NotesSearch;
  /** Called when the Owner changes search or sort. */
  readonly onSearchChange?: (next: NotesSearch) => void;
  /** Wraps each Note card in a router link so the feature stays decoupled from the router. */
  readonly renderNoteLink?: (note: NoteResponseDto, children: ReactNode) => ReactNode;
}

/**
 * The Owner's Notes: newest first by default, infinitely paginated via the API's cursor and
 * `Link` header, with URL-driven search and sort.
 */
export function NoteList({ search, onSearchChange, renderNoteLink }: NoteListProps = {}) {
  const client = useApiClient();
  const locale = getLocale();
  const searchId = useId();
  const sortId = useId();

  const [localSearch, setLocalSearch] = useState<NotesSearch>(DEFAULT_NOTES_SEARCH);
  const [draftQuery, setDraftQuery] = useState<string | null>(null);

  const activeSearch = search ?? localSearch;
  const queryValue = draftQuery ?? activeSearch.q;

  const { data, fetchNextPage, hasNextPage, isFetchingNextPage } = useSuspenseInfiniteQuery(
    listNotesInfiniteOptions({ client }),
  );
  const pendingUpdateIds = usePendingOfflineUpdateIds();

  const sentinelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (
      !sentinel ||
      !hasNextPage ||
      isFetchingNextPage ||
      typeof IntersectionObserver === 'undefined'
    ) {
      return undefined;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          void fetchNextPage();
        }
      },
      { rootMargin: '200px' },
    );
    observer.observe(sentinel);
    return () => {
      observer.disconnect();
    };
  }, [fetchNextPage, hasNextPage, isFetchingNextPage]);

  const updateSearch = (patch: Partial<NotesSearch>): void => {
    const next = notesSearchSchema.parse({ ...activeSearch, ...patch });
    if (onSearchChange) {
      onSearchChange(next);
    } else {
      setLocalSearch(next);
    }
  };

  const totalLoaded = data.pages.reduce((sum, page) => sum + page.items.length, 0);
  const visibleNotes = filterAndSortNotes(data.pages, activeSearch, locale);
  const hasActiveQuery = activeSearch.q !== '';

  if (totalLoaded === 0 && !hasNextPage) {
    return (
      <Empty className="border">
        <EmptyHeader>
          <EmptyTitle>{m.note_list_empty_title()}</EmptyTitle>
          <EmptyDescription>{m.note_list_empty_description()}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  const dateFormatter = new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <div className="relative flex-1">
          <label htmlFor={searchId} className="sr-only">
            {m.note_list_search_label()}
          </label>
          <Input
            id={searchId}
            type="search"
            value={queryValue}
            placeholder={m.note_list_search_placeholder()}
            onChange={(event) => {
              const raw = event.target.value;
              setDraftQuery(raw);
              updateSearch({ q: raw });
            }}
            onBlur={() => {
              setDraftQuery(null);
            }}
          />
        </div>
        <div className="flex items-center gap-2">
          <label htmlFor={sortId} className="sr-only">
            {m.note_list_sort_label()}
          </label>
          <select
            id={sortId}
            value={activeSearch.sort}
            onChange={(event) => {
              updateSearch({ sort: notesSearchSchema.parse({ sort: event.target.value }).sort });
            }}
            className="border-input bg-background focus-visible:border-ring focus-visible:ring-ring/50 h-9 rounded-md border px-3 text-sm shadow-xs outline-none focus-visible:ring-[3px]"
          >
            {NOTE_SORTS.map((sortOption) => (
              <option key={sortOption} value={sortOption}>
                {SORT_LABELS[sortOption]()}
              </option>
            ))}
          </select>
        </div>
      </div>

      {visibleNotes.length === 0 && !hasNextPage ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyTitle>{m.note_list_no_matches_title()}</EmptyTitle>
            <EmptyDescription>
              {m.note_list_no_matches_description({ query: activeSearch.q })}
            </EmptyDescription>
          </EmptyHeader>
          {hasActiveQuery ? (
            <EmptyContent>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setDraftQuery(null);
                  updateSearch({ q: '' });
                }}
              >
                {m.note_list_clear_search()}
              </Button>
            </EmptyContent>
          ) : null}
        </Empty>
      ) : (
        <ItemGroup className="gap-3">
          {visibleNotes.map((note) => {
            const formattedDate = formatTimestamp(note.created_at, dateFormatter);
            const isUnsynced = isTemporaryNoteId(note.id);
            const hasPendingUpdate = !isUnsynced && pendingUpdateIds.has(note.id);
            const content = (
              <ItemContent>
                <div className="flex items-baseline justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-sm font-medium">{note.title}</h2>
                    {isUnsynced ? (
                      <Badge variant="secondary">{m.note_list_unsynced_label()}</Badge>
                    ) : hasPendingUpdate ? (
                      <Badge variant="outline">{m.note_list_pending_sync_label()}</Badge>
                    ) : null}
                  </div>
                  {formattedDate ? (
                    <time
                      dateTime={note.created_at}
                      suppressHydrationWarning
                      className="text-muted-foreground shrink-0 text-xs"
                    >
                      {formattedDate}
                    </time>
                  ) : null}
                </div>
                {note.body ? <ItemDescription>{note.body}</ItemDescription> : null}
              </ItemContent>
            );

            return (
              <Item key={note.id} variant="outline" asChild>
                <li>{renderNoteLink ? renderNoteLink(note, content) : content}</li>
              </Item>
            );
          })}
        </ItemGroup>
      )}

      {hasNextPage ? (
        <div ref={sentinelRef} className="flex flex-col items-center gap-3 py-2">
          {isFetchingNextPage ? (
            <output aria-live="polite" className="text-muted-foreground text-sm">
              {m.note_list_loading_more()}
            </output>
          ) : (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                void fetchNextPage();
              }}
            >
              {m.note_list_load_more()}
            </Button>
          )}
        </div>
      ) : visibleNotes.length > 0 ? (
        <p className="text-muted-foreground py-2 text-center text-sm">
          {m.note_list_end_of_list()}
        </p>
      ) : null}
    </div>
  );
}

/** Pending skeleton shown only when loading the Notes list exceeds the router's pending delay. */
export function NoteListPending() {
  return (
    <output aria-live="polite" aria-label={m.note_list_loading()} className="flex flex-col gap-3">
      <span className="text-muted-foreground text-sm">{m.note_list_loading()}</span>
      <div className="flex gap-3">
        <Skeleton className="h-9 flex-1" />
        <Skeleton className="h-9 w-36" />
      </div>
      <Skeleton className="h-20 w-full" />
      <Skeleton className="h-20 w-full" />
      <Skeleton className="h-20 w-full" />
    </output>
  );
}

function formatTimestamp(iso: string, formatter: Intl.DateTimeFormat): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '' : formatter.format(date);
}
