import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';

import { validateMigrations, validateMigrationsDir } from './migration-guard';

describe('database migration safe-drop guard', () => {
  test('repo prisma/migrations follow Safe-Drop Deprecate-before-Drop policy', async () => {
    const migrationsDir = resolve(process.cwd(), 'prisma', 'migrations');
    await expect(validateMigrationsDir(migrationsDir)).resolves.toBeUndefined();
  });

  test('rejects direct DROP TABLE in forward migration', () => {
    expect(() =>
      validateMigrations([
        { name: '00001_create_legacy', sql: 'CREATE TABLE legacy (id INT);\n' },
        { name: '00002_drop_legacy', sql: 'DROP TABLE IF EXISTS legacy;\n' },
      ]),
    ).toThrow('safe-drop');
  });

  test('rejects direct ALTER TABLE DROP COLUMN', () => {
    expect(() =>
      validateMigrations([
        { name: '00001_create_notes', sql: 'CREATE TABLE notes (id INT, legacy_col TEXT);\n' },
        { name: '00002_drop_col', sql: 'ALTER TABLE notes DROP COLUMN legacy_col;\n' },
      ]),
    ).toThrow('safe-drop');
  });

  test('rejects PostgreSQL shorthand ALTER TABLE DROP col without COLUMN keyword', () => {
    expect(() =>
      validateMigrations([
        { name: '00001_create_notes', sql: 'CREATE TABLE notes (id INT, legacy_col TEXT);\n' },
        { name: '00002_drop_col_short', sql: 'ALTER TABLE notes DROP legacy_col;\n' },
      ]),
    ).toThrow('safe-drop');
  });

  test('rejects multi-action ALTER TABLE shorthand DROP without COLUMN keyword', () => {
    expect(() =>
      validateMigrations([
        { name: '00001_create_notes', sql: 'CREATE TABLE notes (id INT, legacy_col TEXT);\n' },
        {
          name: '00002_multi_drop',
          sql: 'ALTER TABLE notes ADD COLUMN tag TEXT, DROP legacy_col;\n',
        },
      ]),
    ).toThrow('safe-drop');
  });

  test('allows non-column ALTER TABLE DROP CONSTRAINT / DROP DEFAULT', () => {
    expect(() =>
      validateMigrations([
        {
          name: '00001_create_notes',
          sql: "CREATE TABLE notes (id INT, title TEXT DEFAULT '');\n",
        },
        {
          name: '00002_drop_default',
          sql: 'ALTER TABLE notes ALTER COLUMN title DROP DEFAULT;\nALTER TABLE notes DROP CONSTRAINT IF EXISTS pk_old;\n',
        },
      ]),
    ).not.toThrow();
  });

  test('does not let block-comment delimiters inside line comments mask DROP TABLE', () => {
    expect(() =>
      validateMigrations([
        { name: '00001_create_notes', sql: 'CREATE TABLE notes (id INT);\n' },
        {
          name: '00002_tricky_comments',
          sql: '-- note /*\nDROP TABLE notes;\n-- end */\n',
        },
      ]),
    ).toThrow('safe-drop');
  });

  test('ignores DROP TABLE inside SQL block comments', () => {
    expect(() =>
      validateMigrations([
        {
          name: '00001_create_notes',
          sql: '/* Never run DROP TABLE directly */\nCREATE TABLE notes (id INT);\n',
        },
      ]),
    ).not.toThrow();
  });

  test('allows two-phase Deprecate-before-Drop with valid earlier deprecation version', () => {
    expect(() =>
      validateMigrations([
        { name: '00001_create_legacy', sql: 'CREATE TABLE legacy (id INT);\n' },
        {
          name: '00002_deprecate_legacy',
          sql: "COMMENT ON TABLE legacy IS 'DEPRECATED: unused since v1.2.0';\n",
        },
        {
          name: '00003_drop_legacy',
          sql: '-- safe-drop: deprecated-in=00002 confirmed-unused-in-all-envs\nDROP TABLE IF EXISTS legacy;\n',
        },
      ]),
    ).not.toThrow();
  });

  test('ignores destructive SQL phrases inside single-quoted and E-escaped string literals while catching real DDL', () => {
    expect(() =>
      validateMigrations([
        {
          name: '00001_comments_and_literals',
          sql: [
            "COMMENT ON TABLE notes IS 'DROP TABLE old';",
            "INSERT INTO audit_log (msg) VALUES ('do not DROP COLUMN foo or ''DROP TABLE bar''');",
            "INSERT INTO audit_log (msg) VALUES (E'escaped quote \\' DROP TABLE notes');",
          ].join('\n'),
        },
      ]),
    ).not.toThrow();

    expect(() =>
      validateMigrations([
        { name: '00001_create_notes', sql: 'CREATE TABLE notes (id INT);\n' },
        {
          name: '00002_literal_then_real_drop',
          sql: "COMMENT ON TABLE notes IS 'safe';\nDROP TABLE notes;\n",
        },
      ]),
    ).toThrow('safe-drop');

    expect(() =>
      validateMigrations([
        { name: '00001_create_notes', sql: 'CREATE TABLE notes (id INT);\n' },
        {
          name: '00002_do_block_drop',
          sql: 'DO $$ BEGIN DROP TABLE notes; END $$;\n',
        },
      ]),
    ).toThrow('safe-drop');
  });

  test('rejects quoted column identifier matching a SQL keyword (ALTER TABLE ... DROP "default")', () => {
    expect(() =>
      validateMigrations([
        { name: '00001_create_notes', sql: 'CREATE TABLE notes (id INT, "default" TEXT);\n' },
        { name: '00002_drop_quoted_default', sql: 'ALTER TABLE notes DROP "default";\n' },
      ]),
    ).toThrow('safe-drop');
  });

  test('rejects -- +goose Down directives so destructive Down SQL can never run under Prisma', () => {
    expect(() =>
      validateMigrations([
        {
          name: '00001_goose_style',
          sql: '-- +goose Up\nCREATE TABLE notes (id INT);\n-- +goose Down\nDROP TABLE notes;\n',
        },
      ]),
    ).toThrow('+goose Down');
  });

  test('rejects safe-drop referencing non-existent or future version', () => {
    expect(() =>
      validateMigrations([
        { name: '00001_create_legacy', sql: 'CREATE TABLE legacy (id INT);\n' },
        {
          name: '00002_drop_legacy',
          sql: '-- safe-drop: deprecated-in=00099 confirmed-unused-in-all-envs\nDROP TABLE IF EXISTS legacy;\n',
        },
      ]),
    ).toThrow('deprecated-in=99');
  });
});
