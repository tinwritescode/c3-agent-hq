import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * Matches destructive DROP TABLE or DROP COLUMN statements in forward SQL migrations.
 */
const DESTRUCTIVE_DROP_PATTERN = /\bDROP\s+(TABLE|COLUMN)\b/i;

/**
 * Matches PostgreSQL's optional-COLUMN syntax in single- or multi-action ALTER TABLE statements:
 *   ALTER TABLE <tbl> DROP [IF EXISTS] <ident>
 *   ALTER TABLE <tbl> ADD COLUMN ..., DROP [IF EXISTS] <ident>
 */
const ALTER_TABLE_STMT_PATTERN = /\bALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?[\w."]+[^;]*/gis;
const ALTER_DROP_SHORTHAND_PATTERN =
  /(?:\bALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?[\w."]+\s+|,\s*)DROP\s+(?:IF\s+EXISTS\s+)?("?[\w.]+"?)/gi;

/**
 * Rejects Goose rollback directives (`-- +goose Down`) in Prisma forward-only migrations,
 * because both `migrator.ts` and `prisma migrate deploy` execute the ENTIRE SQL file
 * (PostgreSQL treats Goose markers as comments and would execute any Down statements).
 */
const GOOSE_DOWN_DIRECTIVE_PATTERN = /^--\s*\+goose\s+Down\b/im;

/**
 * Required confirmation marker proving two-phase Deprecate-before-Drop was followed:
 *   -- safe-drop: deprecated-in=00002 confirmed-unused-in-all-envs
 */
const SAFE_DROP_MARKER_PATTERN =
  /^--\s*safe-drop:\s*deprecated-in=(\d+)\s+confirmed-unused-in-all-envs\s*$/m;

const MIGRATION_VERSION_REGEX = /^(\d+)_/;

const NON_COLUMN_DROP_KEYWORDS = new Set([
  'CONSTRAINT',
  'DEFAULT',
  'NOT',
  'IDENTITY',
  'EXPRESSION',
]);

export interface MigrationFileEntry {
  readonly name: string;
  readonly sql: string;
}

/**
 * Loads all Prisma migrations (`<dir>/<version>_<name>/migration.sql`) or flat `*.sql` files
 * and validates them against C3's two-phase Expand–Contract (Deprecate-before-Drop) policy.
 */
export async function validateMigrationsDir(migrationsDir: string): Promise<void> {
  const entries = await readdir(migrationsDir, { withFileTypes: true });
  const migrations: MigrationFileEntry[] = [];

  for (const entry of entries) {
    if (entry.isDirectory()) {
      const sqlPath = join(migrationsDir, entry.name, 'migration.sql');
      try {
        const sql = await readFile(sqlPath, 'utf8');
        migrations.push({ name: entry.name, sql });
      } catch {
        // Ignore directories without migration.sql
      }
    } else if (entry.name.endsWith('.sql')) {
      const sql = await readFile(join(migrationsDir, entry.name), 'utf8');
      migrations.push({ name: entry.name, sql });
    }
  }

  validateMigrations(migrations);
}

/**
 * Enforces the Safe Schema Removal (Deprecate-before-Drop) policy across Prisma's
 * forward-only SQL migrations:
 *   - Rejects `-- +goose Down` directives because PostgreSQL executes the entire file.
 *   - Inspects 100% of executable SQL in every migration file.
 *   - Rejects `DROP TABLE`, `DROP COLUMN`, and PostgreSQL shorthand `ALTER TABLE ... DROP <col>`
 *     (including quoted column identifiers matching SQL keywords like `DROP "default"`)
 *     unless annotated with `-- safe-drop: deprecated-in=<ver> confirmed-unused-in-all-envs`
 *     referencing an existing earlier migration version.
 */
export function validateMigrations(entries: readonly MigrationFileEntry[]): void {
  const sorted = [...entries].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const versions = new Map<bigint, string>();

  for (const entry of sorted) {
    const match = MIGRATION_VERSION_REGEX.exec(entry.name);
    if (match?.[1]) {
      versions.set(BigInt(match[1]), entry.name);
    }
  }

  for (const entry of sorted) {
    if (GOOSE_DOWN_DIRECTIVE_PATTERN.test(entry.sql)) {
      throw new Error(
        `migration ${entry.name} contains a "-- +goose Down" directive; Prisma migrations are forward-only and PostgreSQL executes the entire SQL file`,
      );
    }

    const sanitizedSql = stripSqlCommentsAndLiterals(entry.sql);

    if (!hasDestructiveDrop(sanitizedSql)) {
      continue;
    }

    const markerMatch = SAFE_DROP_MARKER_PATTERN.exec(entry.sql);
    if (!markerMatch?.[1]) {
      throw new Error(
        `migration ${entry.name} contains DROP TABLE/COLUMN without safe-drop confirmation; ` +
          'remove application code and deprecate with COMMENT ON first, then drop in a later release with: ' +
          '-- safe-drop: deprecated-in=<version> confirmed-unused-in-all-envs',
      );
    }

    const deprecatedVersion = BigInt(markerMatch[1]);
    const currMatch = MIGRATION_VERSION_REGEX.exec(entry.name);
    if (!currMatch?.[1]) {
      throw new Error(`migration ${entry.name} does not follow <version>_<name> naming`);
    }
    const currVersion = BigInt(currMatch[1]);

    if (!versions.has(deprecatedVersion) || deprecatedVersion >= currVersion) {
      throw new Error(
        `migration ${entry.name} references deprecated-in=${deprecatedVersion.toString()}, ` +
          `which must be an existing earlier migration (< ${currVersion.toString()})`,
      );
    }
  }
}

export function hasDestructiveDrop(sql: string): boolean {
  if (DESTRUCTIVE_DROP_PATTERN.test(sql)) {
    return true;
  }

  for (const stmtMatch of sql.matchAll(ALTER_TABLE_STMT_PATTERN)) {
    const stmt = stmtMatch[0];
    for (const dropMatch of stmt.matchAll(ALTER_DROP_SHORTHAND_PATTERN)) {
      const target = dropMatch[1];
      if (!target) continue;
      // Double-quoted targets (e.g. `DROP "default"`) are ALWAYS SQL identifiers (column names),
      // never non-column keywords like `DROP DEFAULT` or `DROP CONSTRAINT`.
      if (target.startsWith('"') && target.endsWith('"')) {
        return true;
      }
      if (!NON_COLUMN_DROP_KEYWORDS.has(target.toUpperCase())) {
        return true;
      }
    }
  }

  return false;
}

function isIdentifierChar(ch: string): boolean {
  return /[A-Za-z0-9_$]/.test(ch);
}

/**
 * Removes `--` line comments, nested PostgreSQL block comments, and the contents of
 * single-quoted SQL string literals (`'...'` and `E'...'`) in a single lexical pass while
 * preserving double-quoted identifiers (`"default"`) and executable SQL (including `DO $$...$$`).
 *
 * This ensures phrases like `COMMENT ON TABLE notes IS 'DROP TABLE old';` never trigger
 * false positives while `ALTER TABLE notes DROP "default";` and real DDL remain caught.
 */
export function stripSqlCommentsAndLiterals(sql: string): string {
  let out = '';
  const n = sql.length;

  for (let i = 0; i < n; ) {
    const ch = sql[i] ?? '';
    const next = i + 1 < n ? (sql[i + 1] ?? '') : '';
    const prev = i > 0 ? (sql[i - 1] ?? '') : '';

    // PostgreSQL escape string literal: E'...' or e'...' (supports \' and '' escapes)
    if ((ch === 'E' || ch === 'e') && next === "'" && !isIdentifierChar(prev)) {
      out += "''";
      i += 2;
      while (i < n) {
        const cur = sql[i];
        if (cur === '\\') {
          i += 2;
          continue;
        }
        if (cur === "'") {
          i++;
          if (i < n && sql[i] === "'") {
            i++;
            continue;
          }
          break;
        }
        i++;
      }
    } else if (ch === "'") {
      // Standard SQL single-quoted string literal (supports '' escapes)
      out += "''";
      i++;
      while (i < n) {
        const cur = sql[i];
        if (cur === "'") {
          i++;
          if (i < n && sql[i] === "'") {
            i++;
            continue;
          }
          break;
        }
        i++;
      }
    } else if (ch === '"') {
      // Double-quoted SQL identifier (e.g. "default") — preserve verbatim for DROP inspection.
      out += ch;
      i++;
      while (i < n) {
        const cur = sql[i] ?? '';
        out += cur;
        if (cur === '"') {
          i++;
          if (i < n && sql[i] === '"') {
            out += '"';
            i++;
            continue;
          }
          break;
        }
        i++;
      }
    } else if (ch === '-' && next === '-') {
      i += 2;
      while (i < n && sql[i] !== '\n') {
        i++;
      }
    } else if (ch === '/' && next === '*') {
      out += ' ';
      i += 2;
      let depth = 1;
      while (i < n && depth > 0) {
        if (sql[i] === '/' && i + 1 < n && sql[i + 1] === '*') {
          depth++;
          i += 2;
        } else if (sql[i] === '*' && i + 1 < n && sql[i + 1] === '/') {
          depth--;
          i += 2;
        } else {
          i++;
        }
      }
    } else {
      out += ch;
      i++;
    }
  }

  return out;
}
