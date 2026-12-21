import { z } from 'zod';

/** What `bundleReport()` writes: every script and stylesheet the browser build emitted. */
export const bundleReportSchema = z.record(
  z.string(),
  z.object({
    /** Bytes after gzip. */
    gzip: z.number(),
    /** Stylesheets this script links by URL (`import css from './app.css?url'`). */
    stylesheets: z.array(z.string()),
    /** The same bytes, divided over the packages in the file. An estimate: they compress together. */
    packages: z.record(z.string(), z.number()),
  }),
);

const assetSchema = z.union([z.string(), z.object({ href: z.string() })]);

/** The part of TanStack Start's route manifest that says which files each route loads. */
export const routeManifestSchema = z.record(
  z.string(),
  z.object({
    children: z.array(z.string()).optional(),
    preloads: z.array(assetSchema).optional(),
    css: z.array(assetSchema).optional(),
  }),
);

export type BundleReport = z.infer<typeof bundleReportSchema>;
export type RouteManifest = z.input<typeof routeManifestSchema>;

/** Sizes in kB (1000 bytes) after gzip. */
export interface Budgets {
  /** For every route, with the shared entry and stylesheet. A new route starts with it. */
  readonly base: number;
  /**
   * By package or `@scope`: a route that downloads it may be larger by what it weighs, up to this.
   * What it does not use is not left for other packages.
   */
  readonly packages: Readonly<Record<string, number>>;
  /** Replaces `base` for a route that needs more, by route id. */
  readonly routes: Readonly<Record<string, number>>;
}

interface Check {
  readonly manifest: RouteManifest;
  readonly report: BundleReport;
  readonly budgets: Budgets;
}

interface BudgetResult {
  /** Bytes per route id. */
  readonly sizes: Readonly<Record<string, number>>;
  /** One message per problem; empty when every route fits. */
  readonly failures: readonly string[];
}

const KB = 1000;
const MAX_CONTRIBUTORS = 8;

const ROOT_ROUTE = '__root__';

/** Compares what a first visit to each route downloads with its budget. */
export function checkBudgets({ manifest, report, budgets }: Check): BudgetResult {
  const routes = routeIds(manifest);
  const sizes: Record<string, number> = {};
  const failures = Object.keys(budgets.routes)
    .filter((route) => !routes.includes(route))
    .map((route) => `There is no route ${route}. Routes: ${routes.join(', ')}`);
  for (const route of routes) {
    const files = filesOf(route, manifest, report);
    const size = sum(files.map(({ gzip }) => gzip));
    const packages = sumPerPackage(files);
    const budget = budgetOf(route, packages, budgets);
    sizes[route] = size;
    if (size > budget.bytes) {
      failures.push(
        [
          `${route} downloads ${kb(size)}; its budget is ${budget.text}. Largest contributors:`,
          ...largest(packages).map(([name, bytes]) => `${kb(bytes).padStart(11)}  ${name}`),
        ].join('\n'),
      );
    }
  }
  return { sizes, failures };
}

export function kb(bytes: number, unit = ' kB'): string {
  return `${(bytes / KB).toFixed(1)}${unit}`;
}

function budgetOf(route: string, packages: Record<string, number>, budgets: Budgets) {
  const own = budgets.routes[route] ?? budgets.base;
  const planned = Object.entries(budgets.packages).flatMap(([owner, allowance]) => {
    const weight = sum(
      Object.entries(packages)
        .filter(([name]) => name === owner || name.startsWith(`${owner}/`))
        .map(([, bytes]) => bytes),
    );
    return weight > 0 ? [{ owner, bytes: Math.min(weight, allowance * KB) }] : [];
  });
  const bytes = own * KB + sum(planned.map((allowed) => allowed.bytes));
  const parts = planned.map((allowed) => ` + ${kb(allowed.bytes, '')} for ${allowed.owner}`);
  return {
    bytes,
    text: planned.length > 0 ? `${kb(bytes)} (${own}${parts.join('')})` : `${own} kB`,
  };
}

function sumPerPackage(files: readonly BundleReport[string][]): Record<string, number> {
  const totals: Record<string, number> = {};
  for (const [name, bytes] of files.flatMap(({ packages }) => Object.entries(packages))) {
    totals[name] = (totals[name] ?? 0) + bytes;
  }
  return totals;
}

function largest(packages: Record<string, number>): [string, number][] {
  return Object.entries(packages)
    .toSorted(([, left], [, right]) => right - left)
    .slice(0, MAX_CONTRIBUTORS);
}

/** Start leaves out a route that adds no file of its own, but still names it as a child. */
function routeIds(manifest: RouteManifest): string[] {
  const children = Object.values(manifest).flatMap((route) => route.children ?? []);
  return [...new Set([...Object.keys(manifest), ...children])].toSorted();
}

/** The files of a route and of the layouts around it, whose ids are prefixes of its own. */
function filesOf(route: string, manifest: RouteManifest, report: BundleReport) {
  const names = new Set<string>();
  for (const [id, { preloads = [], css = [] }] of Object.entries(manifest)) {
    if (id === ROOT_ROUTE || id === route || route.startsWith(`${id}/`)) {
      for (const asset of [...preloads, ...css]) {
        names.add(fileNameOf(typeof asset === 'string' ? asset : asset.href, report));
      }
    }
  }
  // Added while looping, which a Set also visits.
  for (const name of names) {
    report[name]?.stylesheets.forEach((stylesheet) => names.add(stylesheet));
  }
  return [...names].map((name) => reportOf(name, report));
}

/** The URL also holds the base path or a CDN's address, which the report does not know. */
function fileNameOf(url: string, report: BundleReport): string {
  return Object.keys(report).find((name) => url.endsWith(`/${name}`)) ?? url;
}

function reportOf(name: string, report: BundleReport): BundleReport[string] {
  const file = report[name];
  if (file === undefined) {
    throw new Error(`The bundle report has no ${name}. Build the web app again.`);
  }
  return file;
}

function sum(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0);
}
