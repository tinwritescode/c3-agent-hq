import { describe, expect, test } from 'bun:test';

import { createSilentLogger } from '../../../platform/logger/logger';

import {
  EmptyNoteUpdateError,
  InvalidNoteBodyError,
  InvalidNoteOwnerError,
  InvalidNoteTitleError,
  InvalidNoteVersionError,
  MAX_NOTE_BODY_RUNES,
  MAX_NOTE_VERSION,
  NoteConflictError,
  NoteNotFoundError,
  parseOwnerId,
} from './note.model';
import { MemoryNoteRepository } from './note.repository';
import { NoteService } from './note.service';

describe('NoteService domain lifecycle (zero HTTP / Prisma setup)', () => {
  test('enforces validation, Unicode rune counting, BOLA/IDOR isolation, partial PATCH, and optimistic locking', async () => {
    const svc = new NoteService({
      repo: new MemoryNoteRepository(),
      log: createSilentLogger(),
    });

    const alice = parseOwnerId('alice');
    const bob = parseOwnerId('bob');

    expect(() => parseOwnerId('')).toThrow(InvalidNoteOwnerError);
    await expect(svc.create({ ownerId: alice, title: '   ' })).rejects.toBeInstanceOf(
      InvalidNoteTitleError,
    );
    await expect(svc.create({ ownerId: alice, title: 'a'.repeat(121) })).rejects.toBeInstanceOf(
      InvalidNoteTitleError,
    );

    // Unicode titles count runes (100 Vietnamese chars > 120 UTF-8 bytes must pass; 121 runes must fail).
    const unicodeOk = await svc.create({ ownerId: alice, title: 'ệ'.repeat(100) });
    await svc.delete({ ownerId: alice, id: unicodeOk.id });

    await expect(svc.create({ ownerId: alice, title: 'ệ'.repeat(121) })).rejects.toBeInstanceOf(
      InvalidNoteTitleError,
    );

    // Body length invariant is enforced directly inside NoteService (defense-in-depth, Unicode runes).
    const maxBodyNote = await svc.create({
      ownerId: alice,
      title: 'Max Body Ok',
      body: '🚀'.repeat(MAX_NOTE_BODY_RUNES),
    });
    await svc.delete({ ownerId: alice, id: maxBodyNote.id });

    await expect(
      svc.create({
        ownerId: alice,
        title: 'Body Too Long',
        body: 'a'.repeat(MAX_NOTE_BODY_RUNES + 1),
      }),
    ).rejects.toBeInstanceOf(InvalidNoteBodyError);

    const created = await svc.create({
      ownerId: alice,
      title: '  Use Battle-Tested Libraries  ',
      body: 'Keep this body intact on title-only PATCH',
    });
    expect(created.ownerId).toBe(alice);
    expect(created.title).toBe('Use Battle-Tested Libraries');
    expect(created.version).toBe(1);

    // BOLA/IDOR isolation: bob cannot read, update, or delete alice's note.
    await expect(svc.get({ ownerId: bob, id: created.id })).rejects.toBeInstanceOf(
      NoteNotFoundError,
    );
    await expect(
      svc.update({
        id: created.id,
        ownerId: bob,
        title: 'Updated Title',
        precondition: { kind: 'versions', versions: [1] },
      }),
    ).rejects.toBeInstanceOf(NoteNotFoundError);

    // Partial PATCH with only title preserves existing body.
    const updated = await svc.update({
      id: created.id,
      ownerId: alice,
      title: 'Updated Title',
      precondition: { kind: 'versions', versions: [1] },
    });
    expect(updated.version).toBe(2);
    expect(updated.title).toBe('Updated Title');
    expect(updated.body).toBe('Keep this body intact on title-only PATCH');

    // Empty PATCH -> EmptyNoteUpdateError.
    await expect(
      svc.update({
        id: created.id,
        ownerId: alice,
        precondition: { kind: 'versions', versions: [2] },
      }),
    ).rejects.toBeInstanceOf(EmptyNoteUpdateError);

    // Body length > MAX_NOTE_BODY_RUNES on update -> InvalidNoteBodyError.
    await expect(
      svc.update({
        id: created.id,
        ownerId: alice,
        body: 'x'.repeat(MAX_NOTE_BODY_RUNES + 1),
        precondition: { kind: 'versions', versions: [2] },
      }),
    ).rejects.toBeInstanceOf(InvalidNoteBodyError);

    // Version exceeding PostgreSQL int32 max -> InvalidNoteVersionError.
    await expect(
      svc.update({
        id: created.id,
        ownerId: alice,
        title: 'Overflow Version',
        precondition: { kind: 'versions', versions: [MAX_NOTE_VERSION + 1] },
      }),
    ).rejects.toBeInstanceOf(InvalidNoteVersionError);

    // Stale version fails with NoteConflictError (optimistic locking).
    await expect(
      svc.update({
        id: created.id,
        ownerId: alice,
        title: 'Stale Write',
        precondition: { kind: 'versions', versions: [1] },
      }),
    ).rejects.toBeInstanceOf(NoteConflictError);

    const alicePage = await svc.list({ ownerId: alice, limit: 20 });
    expect(alicePage.items).toHaveLength(1);
    expect(alicePage.has_more).toBe(false);
    expect(alicePage.next_cursor).toBeUndefined();

    const bobPage = await svc.list({ ownerId: bob, limit: 20 });
    expect(bobPage.items).toHaveLength(0);

    await expect(svc.delete({ ownerId: bob, id: created.id })).rejects.toBeInstanceOf(
      NoteNotFoundError,
    );
    await svc.delete({ ownerId: alice, id: created.id });
    await expect(svc.get({ ownerId: alice, id: created.id })).rejects.toBeInstanceOf(
      NoteNotFoundError,
    );
  });
});
