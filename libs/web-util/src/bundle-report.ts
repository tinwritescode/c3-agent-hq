import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import { gzipSync } from 'node:zlib';

import { minifySync, type Plugin, type Rolldown, searchForWorkspaceRoot } from 'vite';

import type { BundleReport } from './bundle-budget';

// Node loads this file itself, by stripping its types: import only types from other files here.

/**
 * Writes the gzip size of every script and stylesheet of the browser build, and the packages inside
 * them, to `file` (relative to the project). `checkBudgets()` reads it.
 */
export function bundleReport(file: string): Plugin {
  return {
    name: 'c3:bundle-report',
    apply: 'build',
    enforce: 'post',
    applyToEnvironment: ({ name }) => name === 'client',
    generateBundle: {
      // After Vite has minified the CSS and settled the file names.
      order: 'post',
      handler(_options, bundle) {
        const { root } = this.environment.config;
        const workspace = searchForWorkspaceRoot(root);
        const report: BundleReport = {};
        for (const output of Object.values(bundle)) {
          if (output.type === 'chunk') {
            report[output.fileName] = reportScript(output, workspace);
          } else if (output.fileName.endsWith('.css')) {
            const gzip = gzipSize(output.source);
            report[output.fileName] = {
              gzip,
              stylesheets: [],
              packages: { [output.fileName]: gzip },
            };
          }
        }
        const target = resolve(root, file);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, JSON.stringify(report, null, 2));
      },
    },
  };
}

function reportScript(chunk: Rolldown.OutputChunk, workspace: string): BundleReport[string] {
  const gzip = gzipSize(chunk.code);
  const assets = chunk.viteMetadata?.importedAssets ?? new Set<string>();
  return {
    gzip,
    stylesheets: [...assets].filter((asset) => asset.endsWith('.css')),
    packages: divide(gzip, chunk, workspace),
  };
}

/** Minifies and compresses each package on its own, then scales the results to add up to `gzip`. */
function divide(gzip: number, chunk: Rolldown.OutputChunk, workspace: string) {
  const code = new Map<string, string>();
  for (const [id, module] of Object.entries(chunk.modules)) {
    if (module.code !== null) {
      const name = packageOf(id, workspace);
      code.set(name, `${code.get(name) ?? ''}\n${module.code}`);
    }
  }
  // Without `compress`, which would drop the declarations only other packages use.
  const sizes = [...code].map(([name, source]): [string, number] => [
    name,
    gzipSize(minifySync('package.js', source, { compress: false, mangle: true }).code),
  ]);
  const total = sizes.reduce((sum, [, size]) => sum + size, 0);
  return Object.fromEntries(sizes.map(([name, size]) => [name, (size / total) * gzip]));
}

/** `@scope/name` or `name` of an npm package, `apps/web` of a workspace project. */
function packageOf(id: string, workspace: string): string {
  const [, installed] = /.*node_modules\/((?:@[^/]+\/)?[^/?]+)/u.exec(id) ?? [];
  if (installed !== undefined) {
    return installed;
  }
  return id.startsWith('\0')
    ? 'bundler runtime'
    : relative(workspace, id).split(sep).slice(0, 2).join('/');
}

function gzipSize(content: string | Uint8Array): number {
  return gzipSync(content).length;
}
