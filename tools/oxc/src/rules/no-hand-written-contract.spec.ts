import { RuleTester } from '../../test/rule-tester.ts';

import { noHandWrittenContract } from './no-hand-written-contract.ts';

const tester = new RuleTester({ languageOptions: { parserOptions: { lang: 'tsx' } } });

tester.run('no-hand-written-contract: query keys', noHandWrittenContract, {
  valid: [
    `import { listNotesQueryKey } from '@c3/api-contract/react-query';
     client.invalidateQueries({ queryKey: listNotesQueryKey() });`,
    `import * as queries from '@c3/api-contract/react-query';
     client.setQueryData(queries.getNoteQueryKey({ path: { id } }), note);`,
    `import { getNoteOptions } from '@c3/api-contract/react-query';
     const options = getNoteOptions({ path: { id } });
     client.getQueryData(options.queryKey);`,
    `import { listNotesQueryKey } from '@c3/api-contract/react-query';
     const queryKey = listNotesQueryKey();
     client.cancelQueries({ queryKey });`,
    `import { getNoteOptions } from '@c3/api-contract/react-query';
     const { queryKey } = getNoteOptions({ path: { id } });
     client.cancelQueries({ queryKey });`,
    // The caller's key was checked where it was built.
    'function refresh(queryKey: QueryKey) { return client.invalidateQueries({ queryKey }); }',
    'const queryFn = ({ queryKey }: Context) => read(queryKey);',
    "new Map([['notes', 1]]).get('notes');",
  ],
  invalid: [
    { code: "useQuery({ queryKey: ['notes'], queryFn });", errors: [{ messageId: 'queryKey' }] },
    {
      code: "useQuery({ queryKey: ['notes'] as const, queryFn });",
      errors: [{ messageId: 'queryKey' }],
    },
    { code: "client.setQueryData(['notes', id], note);", errors: [{ messageId: 'queryKey' }] },
    {
      code: "const queryKey = ['notes']; client.invalidateQueries({ queryKey });",
      errors: [{ messageId: 'queryKey' }],
    },
    {
      code: `const noteKeys = { all: ['notes'], one: (id: string) => ['notes', id] };
             client.invalidateQueries({ queryKey: noteKeys.all });
             client.getQueryData(noteKeys.one(id));`,
      errors: [{ messageId: 'queryKey' }, { messageId: 'queryKey' }],
    },
    {
      code: "import { noteKeys } from './keys'; client.invalidateQueries({ queryKey: noteKeys.all });",
      errors: [{ messageId: 'queryKey' }],
    },
    {
      code: `import { listNotesQueryKey } from '@c3/api-contract/react-query';
             client.setQueryData([...listNotesQueryKey(), 'pinned'], notes);`,
      errors: [{ messageId: 'queryKey' }],
    },
    {
      code: `import { listNotesQueryKey } from '@c3/api-contract/react-query';
             client.removeQueries({ queryKey: pinned ? listNotesQueryKey() : ['pinned'] });`,
      errors: [{ messageId: 'queryKey' }],
    },
  ],
});

tester.run('no-hand-written-contract: types and schemas', noHandWrittenContract, {
  valid: [
    `import type { NoteResponseDto } from '@c3/api-contract';
     type NoteTitle = Pick<NoteResponseDto, 'id' | 'title'>;`,
    'interface NoteCardProps { title: string; onOpen: () => void }',
    'type Theme = { name: string; dark: boolean };',
    "const search = z.object({ q: z.string(), view: z.enum(['grid', 'list']) });",
    `import { zCreateNoteBody } from '@c3/api-contract/zod';
     const form = zCreateNoteBody.extend({ confirmed: z.boolean() });`,
  ],
  invalid: [
    { code: 'interface NoteResponseDto { id: string }', errors: [{ messageId: 'schemaName' }] },
    { code: 'type CreateNoteDto = { label: string };', errors: [{ messageId: 'schemaName' }] },
    {
      code: 'interface Note { id: string; created_at: string }',
      errors: [{ messageId: 'wireField', data: { field: 'created_at' } }],
    },
    {
      code: 'const note = z.object({ id: z.string(), owner_id: z.string() });',
      errors: [{ messageId: 'wireField', data: { field: 'owner_id' } }],
    },
    {
      code: 'type NewNote = { title: string; body?: string };',
      errors: [{ messageId: 'schemaCopy', data: { schema: 'CreateNoteDto' } }],
    },
    {
      code: 'const form = z.strictObject({ body: z.string(), title: z.string() });',
      errors: [{ messageId: 'schemaCopy', data: { schema: 'CreateNoteDto' } }],
    },
  ],
});

tester.run('no-hand-written-contract: requests', noHandWrittenContract, {
  valid: ["fetch('https://status.example.com/ping');", "router.push('/notes');"],
  invalid: [
    { code: "fetch('/api/v1/notes');", errors: [{ messageId: 'request' }] },
    { code: 'window.fetch(`${origin}/api/v1/notes/${id}`);', errors: [{ messageId: 'request' }] },
    { code: "fetch(origin + '/api/v1/notes');", errors: [{ messageId: 'request' }] },
    { code: "fetch(new URL('/api/v1/notes', origin));", errors: [{ messageId: 'request' }] },
    {
      code: "const url = '/api/v1/notes'; new Request(url);",
      errors: [{ messageId: 'request' }],
    },
  ],
});
