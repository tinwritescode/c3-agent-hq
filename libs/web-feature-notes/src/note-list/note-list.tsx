import type { NoteResponseDto } from '@c3/api-contract';
import { listNotesInfiniteOptions } from '@c3/api-contract/react-query';
import { useApiClient } from '@c3/web-data-access/api-client';
import { isTemporaryNoteId, usePendingOfflineUpdateIds } from '@c3/web-data-access/offline-sync';
import { getLocale, m } from '@c3/web-i18n';
import { Badge } from '@c3/web-ui/badge';
import { Button } from '@c3/web-ui/button';
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@c3/web-ui/empty';
import { NoteIcon, SearchIcon } from '@c3/web-ui/icon';
import { Input } from '@c3/web-ui/input';
import { Item, ItemContent, ItemDescription, ItemGroup } from '@c3/web-ui/item';
import { Select } from '@c3/web-ui/select';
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
          <EmptyMedia variant="icon">
            <NoteIcon />
          </EmptyMedia>
          <EmptyTitle>{m.note_list_empty_title()}</EmptyTitle>
          <EmptyDescription>{m.note_list_empty_description()}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  const dayFormatter = new Intl.DateTimeFormat(locale, { dateStyle: 'medium' });
  const timeFormatter = new Intl.DateTimeFormat(locale, { timeStyle: 'short' });

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-2">
        <div className="relative min-w-0 flex-1">
          <label htmlFor={searchId} className="sr-only">
            {m.note_list_search_label()}
          </label>
          <SearchIcon className="text-muted-foreground pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2" />
          <Input
            id={searchId}
            type="search"
            className="rounded-full pl-10"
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
        <div className="shrink-0">
          <label htmlFor={sortId} className="sr-only">
            {m.note_list_sort_label()}
          </label>
          <Select
            id={sortId}
            value={activeSearch.sort}
            onChange={(event) => {
              updateSearch({ sort: notesSearchSchema.parse({ sort: event.target.value }).sort });
            }}
          >
            {NOTE_SORTS.map((sortOption) => (
              <option key={sortOption} value={sortOption}>
                {SORT_LABELS[sortOption]()}
              </option>
            ))}
          </Select>
        </div>
      </div>

      {visibleNotes.length === 0 && !hasNextPage ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <SearchIcon />
            </EmptyMedia>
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
            const created = parseTimestamp(note.created_at);
            const isUnsynced = isTemporaryNoteId(note.id);
            const hasPendingUpdate = !isUnsynced && pendingUpdateIds.has(note.id);
            const content = (
              <ItemContent className="min-w-0 gap-x-6 gap-y-3 p-4 sm:grid sm:grid-cols-[7rem_minmax(0,1fr)] sm:p-5">
                <div className="flex min-w-0 flex-col gap-1.5 sm:col-start-2 sm:row-start-1">
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
                    <h2 className="text-base leading-snug font-semibold wrap-anywhere">
                      {note.title}
                    </h2>
                    {isUnsynced ? (
                      <Badge variant="warning" dot>
                        {m.note_list_unsynced_label()}
                      </Badge>
                    ) : hasPendingUpdate ? (
                      <Badge variant="warning" dot>
                        {m.note_list_pending_sync_label()}
                      </Badge>
                    ) : null}
                  </div>
                  {note.body ? <ItemDescription>{note.body}</ItemDescription> : null}
                </div>
                <div className="text-muted-foreground flex flex-wrap gap-x-3 gap-y-1 font-mono text-xs/5 sm:col-start-1 sm:row-start-1 sm:flex-col sm:pt-0.5">
                  {created ? (
                    <time dateTime={note.created_at} className="flex gap-x-2 sm:flex-col">
                      <span suppressHydrationWarning>{dayFormatter.format(created)}</span>
                      <span suppressHydrationWarning>{timeFormatter.format(created)}</span>
                    </time>
                  ) : null}
                  {note.version > 1 ? (
                    <span>{m.note_list_version({ version: note.version })}</span>
                  ) : null}
                </div>
              </ItemContent>
            );

            return (
              <Item
                key={note.id}
                variant="outline"
                size="flush"
                className="has-[a:hover]:border-border-strong has-[a:hover]:shadow-raised"
                asChild
              >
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
      <span className="sr-only">{m.note_list_loading()}</span>
      <div className="mb-1 flex gap-2">
        <Skeleton className="h-10 flex-1 rounded-full" />
        <Skeleton className="h-10 w-36 rounded-full" />
      </div>
      <Skeleton className="h-28 w-full rounded-2xl" />
      <Skeleton className="h-28 w-full rounded-2xl" />
      <Skeleton className="h-28 w-full rounded-2xl" />
    </output>
  );
}

function parseTimestamp(iso: string): Date | undefined {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? undefined : date;
}
