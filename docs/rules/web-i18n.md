---
title: Web languages
description: Where texts live, how the locale stays in the URL, and the Vietnamese terms.
---

The web app speaks English and Vietnamese. `libs/web-i18n` holds every text and compiles it with Paraglide JS to one typed function per text. English has no prefix (`/notes`); Vietnamese starts with `/vi` (`/vi/notes`).

## texts-in-messages

Put every text a person can see or hear in `libs/web-i18n/messages/`, and show it with `m.<key>()`. That includes `aria-label`, `alt`, `placeholder`, toasts and page titles. What the Owner or the API wrote is data, not a text.

**Reason:** A text in a component exists in one language only, and nobody notices until a Vietnamese reader meets it.

**Enforcer:** `oxlint:c3/no-hardcoded-strings`

**Bad**

```tsx
<Button aria-label="Delete Note">Delete</Button>
```

**Good**

```tsx
import { m } from '@c3/web-i18n';

<Button aria-label={m.note_editor_delete_label()}>{m.note_editor_delete()}</Button>;
```

## one-folder-per-component

Give each component or page its own folder of texts, named after it: `messages/note-list/en.json` and `vi.json`. Start every key with that name in snake_case. Do not use another component's texts, even when the words are the same.

**Reason:** Two features then never edit the same file, and a folder is deleted together with its component. Two buttons that say "Save" in English often differ in Vietnamese.

**Enforcer:** `test:libs/web-i18n/src/messages.spec.ts#every text has its area as prefix`, `test:libs/web-i18n/src/messages.spec.ts#no text is defined twice`

**Bad**

```json
{ "save": "Save" }
```

**Good**

```json
{ "note_editor_save": "Save" }
```

## both-languages

Add the English and the Vietnamese text in the same change, with the same `{values}` in both. A text with cases, such as a plural, needs one for `other` or `*`.

**Reason:** Paraglide shows the English text when a translation is missing, and says nothing.

**Enforcer:** `test:libs/web-i18n/src/messages.spec.ts#every text exists in "%s"`, `test:libs/web-i18n/src/messages.spec.ts#every text in "%s" uses the same values`

**Bad**

```json
{ "note_editor_saved_at": "Đã lưu" }
```

**Good**

```json
{ "note_editor_saved_at": "Đã lưu lúc {time}" }
```

## vietnamese-terms

Use these words for the terms of `GLOSSARY.md`. A new term gets a row here with the first text that uses it. Write them in lower case unless they start the text, call the reader "bạn", and ask with "vui lòng".

| English       | Vietnamese           |
| ------------- | -------------------- |
| Note          | ghi chú              |
| Version       | phiên bản            |
| Draft         | bản nháp             |
| Unsynced Note | ghi chú chưa đồng bộ |
| Attachment    | tệp đính kèm         |
| Edit Conflict | xung đột chỉnh sửa   |
| Overwrite     | ghi đè               |
| Import Job    | lượt nhập            |
| Note Export   | bản xuất ghi chú     |

**Reason:** One thing with two names reads like two things, in any language.

**Enforcer:** `test:libs/web-i18n/src/messages.spec.ts#Vietnamese uses the terms of the glossary`

**Bad**

```json
{ "note_list_empty_title": "Chưa có Note nào" }
```

**Good**

```json
{ "note_list_empty_title": "Chưa có ghi chú nào" }
```

## call-at-render

Call `m.<key>()`, `getLocale()` and `localizeHref()` inside a function that runs for the page: a component, a loader or `head`. Never call them at the top of a module, and never pick a text with `m[key]`. A server function has no locale in its address, so return data from it and let the component word it.

**Reason:** The server loads a module once and answers everybody with it. A text read at that moment is English for all of them. `m[key]` puts every text of the app in the browser's bundle.

**Enforcer:** `oxlint:c3/locale-at-render`

**Bad**

```tsx
const LABELS = { save: m.note_editor_save() };
```

**Good**

```tsx
const LABELS = { save: m.note_editor_save };

<Button>{LABELS.save()}</Button>;
```

## routes-without-locale

Write routes, links and redirects without a locale: `<Link to="/notes">`, `redirect({ to: '/notes' })`. The router adds the prefix. Do not name a top-level route like a locale: two letters, or two letters and a dash.

**Reason:** A link written by hand as `/vi/notes` or as a plain `<a href="/notes">` changes the reader's language. An address that starts with a locale we do not have, such as `/fr/notes`, falls back to `/notes`, so a route with such a name could not be reached.

**Enforcer:** `oxlint:c3/no-unlocalized-link`, `test:apps/web/src/i18n/locale-routing.spec.tsx#no route looks like a locale`, `test:apps/web-e2e/src/i18n/locale.spec.ts#a shared Vietnamese link opens in Vietnamese, and its links stay so`

**Bad**

```tsx
<a href="/notes">{m.not_found_back()}</a>
```

**Good**

```tsx
<Link to="/notes">{m.not_found_back()}</Link>
```
