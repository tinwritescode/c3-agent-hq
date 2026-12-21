import { RuleTester } from '../../test/rule-tester.ts';

import { localeAtRender } from './locale-at-render.ts';

const filename = '/repo/apps/web/src/errors/route-error.tsx';
const IMPORT = "import { getLocale, localizeHref, m } from '@c3/web-i18n';\n";

const tester = new RuleTester({ languageOptions: { parserOptions: { lang: 'tsx' } } });

tester.run('locale-at-render', localeAtRender, {
  valid: [
    'function Page() { return <h1>{m.notes_page_heading()}</h1>; }',
    "const Route = createFileRoute('/notes/')({ head: () => ({ meta: [{ title: m.notes_page_title() }] }) });",
    'const LABELS = { save: m.note_editor_save, cancel: m.note_editor_cancel };',
    'function Items() { return items.map((item) => <li key={item}>{m.item()}</li>); }',
    'const format = () => new Intl.DateTimeFormat(getLocale());',
  ]
    .map((code) => ({ filename, code: IMPORT + code }))
    .concat({ filename, code: "import { m } from './math'; const two = m.add(1, 1); m[two];" }),
  invalid: [
    ...[
      'const TITLE = m.route_error_server_title();',
      'const LABELS = { save: m.note_editor_save() };',
      'const format = new Intl.DateTimeFormat(getLocale());',
      "const HOME = localizeHref('/');",
      'const OPTIONS = kinds.map((kind) => ({ kind, label: m.any_kind() }));',
      'class Labels { static save = m.note_editor_save(); }',
    ].map((code) => ({ filename, code: IMPORT + code, errors: [{ messageId: 'module' }] })),
    ...[
      'const text = (key) => m[key]();',
      'const text = (kind) => m[`route_error_${kind}_title`]();',
      'const all = () => Object.keys(m);',
      'const texts = () => ({ ...m });',
    ].map((code) => ({ filename, code: IMPORT + code, errors: [{ messageId: 'dynamic' }] })),
  ],
});
