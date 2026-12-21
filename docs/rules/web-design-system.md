---
title: Web design system
description: Shared UI components, dark mode without flash, Storybook documentation, and WCAG 2.2 AA checks.
---

`libs/web-ui` holds the shared shadcn/ui components, the neutral-and-emerald theme tokens, and the theme switcher. Storybook 11 documents every component and runs its stories as Vitest browser tests in both light and dark modes.

## theme-without-flash

Apply the Owner's theme before the first paint with `<ScriptOnce>` in the root document shell, reading `c3-theme` from `localStorage` with a fallback to `prefers-color-scheme: dark`, and set `suppressHydrationWarning` on `<html>`. Do not wait for `useEffect` to toggle `.dark` on initial load.

**Reason:** Applying `.dark` after hydration flashes the light background on every load for Owners who prefer dark mode. Using `<ScriptOnce>` lets TanStack Router attach the per-response Content Security Policy nonce.

**Enforcer:** `test:apps/web-e2e/src/theme/dark-mode.spec.ts#dark mode follows the system and never flashes on load`, `test:apps/web-e2e/src/theme/dark-mode.spec.ts#a theme override persists across reloads without flashing`

**Bad**

```tsx
useEffect(() => {
  document.documentElement.classList.toggle('dark', localStorage.getItem('c3-theme') === 'dark');
}, []);
```

**Good**

```tsx
<html lang={getLocale()} suppressHydrationWarning>
  <head>
    <HeadContent />
    <ScriptOnce>{THEME_INIT_SCRIPT}</ScriptOnce>
  </head>
  <body>{children}</body>
</html>
```

## every-ui-component-has-a-story

Every component file in `libs/web-ui/src/components/` has a sibling `*.stories.tsx` file documenting its variants and states, and Storybook runs those stories as Vitest browser tests in CI.

**Reason:** An undocumented component is invisible to developers building new screens and bypasses the automated light and dark accessibility checks in CI.

**Enforcer:** `test:libs/web-ui/src/design-system.spec.ts#every UI component has a Storybook story`, `ci:affected#Lint, typecheck, test and build affected projects`

**Bad**

```text
libs/web-ui/src/components/dialog.tsx
```

**Good**

```text
libs/web-ui/src/components/dialog.tsx
libs/web-ui/src/components/dialog.stories.tsx
```

## wcag-22-aa

Every Storybook story, component accessibility test, and E2E page audit runs `axe` against `WCAG_22_AA_TAGS` from `@c3/web-util/a11y`, in both light and dark themes, and fails CI on any violation.

**Reason:** Missing accessible names, broken landmarks, and low contrast in dark mode go unnoticed by sighted mouse users unless automated checks enforce WCAG 2.2 AA on every pull request.

**Enforcer:** `test:libs/web-util/src/a11y.browser.spec.ts#fails when an element violates WCAG 2.2 AA`, `test:apps/web-e2e/src/a11y/a11y.spec.ts#every page meets WCAG 2.2 AA in light and dark mode`, `test:apps/web-e2e/src/a11y/a11y.spec.ts#fails when a page has a WCAG 2.2 AA violation`

**Bad**

```tsx
<Button type="button" variant="ghost" size="icon">
  <TrashIcon />
</Button>
```

**Good**

```tsx
<Button type="button" variant="ghost" size="icon" aria-label={m.note_editor_delete_label()}>
  <TrashIcon aria-hidden="true" />
</Button>
```

## accessible-markup

Use semantic HTML, label every form control and image, and set an explicit `type` on every `<button>`.

**Reason:** Static `jsx-a11y` and React lint rules catch missing `alt` attributes, unassociated labels, and accidental form submissions immediately in the editor before browser tests even start.

**Enforcer:** `oxlint:jsx_a11y/alt-text`, `oxlint:jsx_a11y/label-has-associated-control`, `oxlint:react/button-has-type`

**Bad**

```tsx
<label>Title</label>
<input type="text" />
<button>Cancel</button>
```

**Good**

```tsx
<Label htmlFor={id}>{m.note_editor_title_label()}</Label>
<Input id={id} type="text" />
<Button type="button">{m.note_editor_cancel()}</Button>
```
