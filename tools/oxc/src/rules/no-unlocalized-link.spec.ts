import { RuleTester } from '../../test/rule-tester.ts';

import { noUnlocalizedLink } from './no-unlocalized-link.ts';

const filename = '/repo/libs/web-feature-notes/src/note-list/note-list.tsx';

const tester = new RuleTester({ languageOptions: { parserOptions: { lang: 'tsx' } } });

tester.run('no-unlocalized-link', noUnlocalizedLink, {
  valid: [
    ...[
      '<Link to="/notes">{children}</Link>',
      "<a href={localizeHref('/notes', { locale })}>{children}</a>",
      '<a href="https://example.com/notes">{children}</a>',
      '<a href="//example.com/notes">{children}</a>',
      '<a href={note.url}>{children}</a>',
      '<a href="#top">{children}</a>',
      '<link rel="icon" href="/favicon.svg" />',
    ].map((code) => ({ filename, code })),
    { filename: '/repo/apps/docs/src/page.tsx', code: '<a href="/notes">{children}</a>' },
  ],
  invalid: [
    '<a href="/notes">{children}</a>',
    '<a href="/vi/notes">{children}</a>',
    "<a href={'/notes'}>{children}</a>",
    '<a href={`/notes/${id}`}>{children}</a>',
  ].map((code) => ({ filename, code, errors: [{ messageId: 'link' }] })),
});
