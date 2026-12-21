import { afterAll, beforeAll, describe, expect, test } from 'bun:test';

import { InfiniteQueryObserver, QueryClient, useInfiniteQuery } from '@tanstack/react-query';

import {
  client,
  createClient,
  createConfig,
  createNote,
  deleteNote,
  exportNotesCsv,
  getNote,
  issueToken,
  listNotes,
  nextCursorFromLink,
  type NoteResponseDto,
  responseHeader,
  updateNote,
} from '../src';
import { getNoteOptions, listNotesInfiniteOptions, listNotesQueryKey } from '../src/react-query';
import { zApiProblem, zCreateNoteBody, zNoteResponseDto } from '../src/zod';

import { type ApiServer, startApi } from './api-server';

let api: ApiServer;

beforeAll(async () => {
  api = await startApi();
  client.setConfig({ baseUrl: api.baseUrl });
  const { data } = await issueToken({
    body: { username: 'demo', password: 'demo1234' },
    throwOnError: true,
  });
  client.setConfig({ auth: data.access_token });
});

afterAll(() => api.close());

async function newNote(title: string): Promise<{ note: NoteResponseDto; etag: string }> {
  const { data, response } = await createNote({
    body: { title },
    headers: { 'Idempotency-Key': crypto.randomUUID() },
    throwOnError: true,
  });
  const etag = responseHeader(response, 'ETag');
  if (etag === null) {
    throw new Error('a created note must carry an ETag');
  }
  return { note: data, etag };
}

describe('generated SDK against the real API', () => {
  test('creates, reads, updates and deletes a note with its ETag', async () => {
    const { note, etag } = await newNote('first');
    const path = { id: note.id };

    const read = await getNote({ path, throwOnError: true });
    expect(zNoteResponseDto.parse(read.data)).toEqual(note);

    const updated = await updateNote({
      path,
      headers: { 'If-Match': etag },
      body: { title: 'second' },
      throwOnError: true,
    });
    expect(updated.data.title).toBe('second');

    const newEtag = responseHeader(updated.response, 'ETag');
    expect(newEtag).not.toBe(etag);
    const deleted = await deleteNote({ path, headers: { 'If-Match': newEtag ?? '' } });
    expect(deleted.response?.status).toBe(204);
  });

  test('a stale ETag answers a 412 problem, narrowed by status', async () => {
    const { note } = await newNote('stale');
    const { error, response } = await updateNote({
      path: { id: note.id },
      headers: { 'If-Match': '"999"' },
      body: { title: 'lost update' },
    });

    expect(response?.status).toBe(412);
    expect(error?.status).toBe(412);
    expect(zApiProblem.parse(error).status).toBe(412);
  });

  test('a validation problem names the invalid field', async () => {
    const { error } = await createNote({
      body: { title: '' },
      headers: { 'Idempotency-Key': crypto.randomUUID() },
    });
    if (error?.status !== 422) {
      throw new Error(`expected a 422 problem, got ${JSON.stringify(error)}`);
    }
    expect(error.errors?.map((detail) => detail.location)).toEqual(['body.title']);
  });

  test('the notes CSV comes back as text', async () => {
    await newNote('exported');
    const { data } = await exportNotesCsv({ throwOnError: true });
    expect(data).toContain('exported');
  });
});

describe('generated Zod schemas', () => {
  const emoji = '🙂';

  test.each([
    ['120 emoji', emoji.repeat(120), true],
    ['121 emoji', emoji.repeat(121), false],
  ])(
    'a title of %s gets the same answer from the form schema and the API',
    async (_, title, ok) => {
      expect(zCreateNoteBody.safeParse({ title }).success).toBe(ok);

      const { response } = await createNote({
        body: { title },
        headers: { 'Idempotency-Key': crypto.randomUUID() },
      });
      expect(response?.status).toBe(ok ? 201 : 422);
    },
  );
});

describe('generated TanStack Query options', () => {
  test('query options fetch, and throw the typed problem on error', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { note } = await newNote('queried');

    expect(await queryClient.query(getNoteOptions({ path: { id: note.id } }))).toEqual(note);

    const missing = queryClient.query(getNoteOptions({ path: { id: crypto.randomUUID() } }));
    const error = await missing.then(
      () => undefined,
      (reason: unknown) => zApiProblem.parse(reason),
    );
    expect(error?.status).toBe(404);
  });

  test('infinite options follow the cursor, and listNotesQueryKey() invalidates every list', async () => {
    const queryClient = new QueryClient();
    await newNote('page 1');
    await newNote('page 2');

    const observer = new InfiniteQueryObserver(
      queryClient,
      listNotesInfiniteOptions({ query: { limit: 1 } }),
    );
    await observer.refetch();
    const { data } = await observer.fetchNextPage();
    const ids = data?.pages.flatMap((page) => page.items.map((note) => note.id));
    expect(new Set(ids).size).toBe(2);

    const { data: list } = await listNotes({ query: { limit: 5 }, throwOnError: true });
    queryClient.setQueryData(listNotesQueryKey({ query: { limit: 5 } }), list);
    await queryClient.invalidateQueries({ queryKey: listNotesQueryKey(), refetchType: 'none' });
    const invalidated = queryClient.getQueryCache().getAll();
    expect(invalidated.map((query) => query.state.isInvalidated)).toEqual([true, true]);
  });
  test('infinite options follow the Link header cursor when next_cursor is absent from the body', async () => {
    const requestedCursors: Array<string | null> = [];
    const server = Bun.serve({
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        const cursor = url.searchParams.get('cursor');
        requestedCursors.push(cursor);
        if (cursor === null) {
          return Response.json(
            { items: [], has_more: true, limit: 1 },
            {
              headers: {
                Link: '</api/v1/notes?limit=1&cursor=from-link-header>; rel="next"',
              },
            },
          );
        }
        return Response.json({ items: [], has_more: false, limit: 1 });
      },
    });
    try {
      const customClient = createClient(
        createConfig({ baseUrl: `http://127.0.0.1:${server.port}` }),
      );
      const queryClient = new QueryClient();
      const observer = new InfiniteQueryObserver(
        queryClient,
        listNotesInfiniteOptions({ client: customClient, query: { limit: 1 } }),
      );
      await observer.refetch();
      expect(observer.getCurrentResult().hasNextPage).toBe(true);
      await observer.fetchNextPage();
      expect(requestedCursors).toEqual([null, 'from-link-header']);
      expect(observer.getCurrentResult().hasNextPage).toBe(false);
    } finally {
      await server.stop(true);
    }
  });
});

describe('nextCursorFromLink', () => {
  test.each([
    ['</api/v1/notes?limit=20&cursor=abc123>; rel="next"', 'abc123'],
    ['</api/v1/notes?limit=20>; rel="first", </api/v1/notes?cursor=page2>; rel=next', 'page2'],
    ['</api/v1/notes?cursor=p2>; rel="prefetch next"', 'p2'],
    ['</api/v1/notes?cursor=prev1>; rel="prev"', undefined],
    ['</api/v1/notes?limit=20>; rel="next"', undefined],
    ['', undefined],
    [null, undefined],
    [undefined, undefined],
  ])('reads %j as %j', (header, expected) => {
    expect(nextCursorFromLink(header)).toBe(expected);
  });
});

/** Typecheck only: the hooks infer the page and problem types from the generated options. */
export function useFirstTitle(): string | undefined {
  const { data, error } = useInfiniteQuery(listNotesInfiniteOptions());
  return error?.status === 422 ? error.detail : data?.pages[0]?.items[0]?.title;
}
