import { RuleTester } from '../../test/rule-tester.ts';

import { noHardcodedStrings } from './no-hardcoded-strings.ts';

const filename = '/repo/libs/web-feature-notes/src/note-list/note-list.tsx';

const tester = new RuleTester({ languageOptions: { parserOptions: { lang: 'tsx' } } });

const text = { messageId: 'text' };

tester.run('no-hardcoded-strings', noHardcodedStrings, {
  valid: [
    ...[
      '<h1>{m.notes_page_heading()}</h1>',
      '<h2>{note.title}</h2>',
      '<p>{first} · {second} — {42}…</p>',
      '<Button aria-label={m.note_editor_delete_label()} variant="outline" className="a b" />',
      '<a href="/x" id="top" data-title="Not shown">{children}</a>',
      '<Button>{isSaving ? m.saving() : m.save()}</Button>',
      "<Tab>{status === 'pending' ? m.pending() : null}</Tab>",
      '<Input placeholder="0" title={`${count}`} />',
      'const LABELS = { save: m.save }; <Button>{LABELS.save()}</Button>;',
      // What a developer reads, and values the code compares.
      "throw new Error('The API gave no Note');",
      "const row = { label: 'pending', title: '' };",
      'const { title } = note;',
      "const meta = { name: 'viewport', content: 'width=device-width, initial-scale=1' };",
      "log('Something happened');",
    ].map((code) => ({ filename, code })),
    ...[
      '/repo/apps/docs/src/page.tsx',
      '/repo/apps/web/src/errors/not-found.spec.tsx',
      '/repo/libs/web-ui/src/components/button.stories.tsx',
      '/repo/libs/web-data-access/src/testing/fixtures.tsx',
    ].map((other) => ({ filename: other, code: '<h1>Notes</h1>' })),
  ],
  invalid: [
    ...[
      '<h1>Notes</h1>',
      '<h1>Ghi chú</h1>',
      '<><b>{count}</b> Notes</>',
      "<h1>{'Notes'}</h1>",
      '<p>{`${count} Notes`}</p>',
      "<p>{'Saved at ' + time}</p>",
      "<p>{isEmpty && 'No Notes yet'}</p>",
      "<p>{name ?? 'Untitled'}</p>",
      "const heading = 'Notes'; <h1>{heading}</h1>;",
      "const LABELS = { done: 'Finished' } as const; <p>{LABELS.done}</p>;",
      "const LABELS = { done: 'Finished' }; <p>{LABELS[status]}</p>;",
      '<Button aria-label="Delete" />',
      "<img alt={'A cat'} />",
      '<Input placeholder="Search" />',
      '<ErrorPage title="Page not found" />',
      '<Dialog closeLabel="Close" />',
      "<Dialog confirmText={isNew ? 'Create' : m.save()} />",
      "const head = () => ({ meta: [{ title: 'Notes · C3' }] });",
      "const meta = { name: 'description', content: 'Private Notes' };",
      "const schema = z.string().min(1, { error: 'Give it a title' });",
      "function Close({ label = 'Close' }) { return <Button aria-label={label} />; }",
      "toast('Saved');",
      "toast.error('Could not save');",
      "window.confirm('Delete this Note?');",
    ].map((code) => ({ filename, code, errors: [text] })),
    {
      filename: '/repo/apps/web/src/routes/notes/index.tsx',
      code: "<p title='Notes'>{isNew ? 'Create' : 'Save'}</p>",
      errors: [text, text, text],
    },
  ],
});
