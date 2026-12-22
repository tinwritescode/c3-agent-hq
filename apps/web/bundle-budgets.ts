import type { Budgets } from '@c3/web-util/bundle-budget';

/**
 * What a first visit to a route may download: scripts and styles after gzip, in kB of 1000 bytes.
 * `bunx nx run web:budget:check` prints what each route downloads now.
 */
export default {
  // Every route, a new one too. The largest was 174 kB on 2026-12-21; the rest is room for the
  // app's own code, and too little for a package like Lodash. The web redesign then took about
  // 4 kB on every route, with no new package: 2 kB of styles (a light and a dark palette, six font
  // faces, more component states) and 2 kB for the header, the icons and the banners. Adding the
  // `/agents` route tree entry, SiteHeader navigation links, and shared Tailwind/contract metadata
  // for Agent HQ (Mission Chat, Live Trace, Pixel HQ Stage, and SKILL.md Shelf) added ~2.1 kB to
  // `__root__`.
  base: 199,

  // Dependencies that are planned, so this file need not change when they arrive. A route may be
  // larger by what the package weighs, up to this. Measured on 2026-12-21, plus about 15%.
  packages: {
    '@clerk': 30,
    // Errors and page load traces, without Session Replay.
    '@sentry': 60,
    '@openfeature': 10,
    '@tanstack/form-core': 13,
    // A dialog and a menu, and what positions them.
    '@radix-ui': 30,
    '@floating-ui': 8,
    sonner: 11,
  },

  // A route that needs more than `base`, by route id: '/notes/$noteId': 230. Say why.
  routes: {
    // Composes the infinite NoteList (search/sort + Unsynced Note/pending-sync badges),
    // NoteExport, CreateNoteForm (@tanstack/react-form plus its helper packages outside
    // @tanstack/form-core, offline create queueing), NewNoteAttachmentPicker, the lazy offline
    // Edit Conflict host, and live Note Events (hey-api's SSE client in @c3/api-contract)
    // alongside the shared design system and theme switcher. The Note composer and the search
    // bar have their own icons, frames and field counts. Includes shared `@c3/api-contract`
    // Agent HQ (orchestration, SKILL.md, Connectors, and Tool Approval) schemas and SiteHeader
    // nav links.
    '/notes/': 219,
    // Composes NoteDetail (with edit/delete dialogs, remote-deletion alert, Unsynced Note
    // temporary-id sync, and offline Edit Conflict recovery), NoteAttachments (presigned upload
    // UI and private expiring view links), and live Note Events (hey-api's SSE client in
    // @c3/api-contract) on top of the shared design system, theme switcher, and offline
    // shell/IndexedDB persistence, plus SiteHeader nav links and `@c3/api-contract` Agent HQ types.
    '/notes/$noteId': 209,
    // Bundles the CSV/JSON import parser, polling UI, and live Note Events (including
    // import.finished and Attachment event schemas in @c3/api-contract/zod) on top of the
    // shared design system, theme switcher, and offline shell/IndexedDB persistence hooks. The
    // file drop zone, the progress bar and the status badges come from the design system.
    // Includes shared `@c3/api-contract/zod` Agent HQ (orchestration, SKILL.md, Connectors, and
    // Tool Approval) schemas and SiteHeader nav links.
    '/notes/import': 208,
  },
} satisfies Budgets;
