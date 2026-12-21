import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { compile, type CompilerOptions, paraglideVitePlugin } from '@inlang/paraglide-js';
import type { PluginOption } from 'vite';

// Node loads this file itself, by stripping its types: keep it to one file with erasable syntax.

const LIBRARY = join(import.meta.dirname, '..');

const OPTIONS = {
  project: join(LIBRARY, 'project.inlang'),
  outdir: join(LIBRARY, 'src/generated'),
  // Only the URL decides, so a shared link opens in the language it was shared in.
  strategy: ['url', 'baseLocale'],
  // One module per message, so each page downloads only the messages it shows.
  outputStructure: 'message-modules',
  emitTsDeclarations: true,
  // Fixed expressions: the app's build then writes the files that `generate:messages` wrote, and
  // does not change them under a typecheck that runs at the same time.
  isServer: 'import.meta.env.SSR',
  isDevelopment: 'import.meta.env.DEV',
} satisfies CompilerOptions;

/** The folders of `messages/`: one per component. */
export function messageAreas(): string[] {
  return readdirSync(join(LIBRARY, 'messages'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map(({ name }) => name)
    .toSorted();
}

/** Compiles `messages/` into `src/generated`. */
export async function compileMessages(): Promise<void> {
  writeProjectSettings();
  await compile(OPTIONS);
}

/** Compiles the messages with the app, and again when one changes while `vite dev` runs. */
export function messagesPlugin(): PluginOption {
  writeProjectSettings();
  return paraglideVitePlugin(OPTIONS);
}

/**
 * The inlang project that Paraglide and editor extensions read. It is generated, because it names
 * every folder of messages: a new folder needs no registration, and two branches that each add one
 * do not conflict.
 */
function writeProjectSettings(): void {
  const areas = messageAreas();
  const plugin = fileURLToPath(import.meta.resolve('@inlang/plugin-message-format'));
  const settings = {
    $schema: 'https://inlang.com/schema/project-settings',
    baseLocale: 'en',
    locales: ['en', 'vi'],
    modules: [relative(LIBRARY, plugin)],
    'plugin.inlang.messageFormat': {
      pathPattern: areas.map((area) => `./messages/${area}/{locale}.json`),
    },
  };
  const file = join(OPTIONS.project, 'settings.json');
  const content = `${JSON.stringify(settings, undefined, 2)}\n`;
  // The app's build reads the same project that `generate:messages` wrote before it.
  if (existsSync(file) && readFileSync(file, 'utf8') === content) {
    return;
  }
  mkdirSync(OPTIONS.project, { recursive: true });
  writeFileSync(file, content);
}
