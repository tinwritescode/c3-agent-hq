import { describe, expect, test } from 'bun:test';

import { type NoteEvent, toNoteEventJson } from './note-event';
import { InMemoryNoteEventBus } from './note-event.bus';
import { NoteConflictError, NoteNotFoundError, parseNoteId, parseOwnerId } from './note.model';
import { MemoryNoteRepository } from './note.repository';
import { NoteService } from './note.service';

describe('InMemoryNoteEventBus', () => {
  test('delivers Note Events only to subscribers of the same Owner and cleans up on unsubscribe', () => {
    const bus = new InMemoryNoteEventBus();
    const ownerA = parseOwnerId('owner-a');
    const ownerB = parseOwnerId('owner-b');

    const receivedA1: NoteEvent[] = [];
    const receivedA2: NoteEvent[] = [];
    const receivedB: NoteEvent[] = [];

    const unsubA1 = bus.subscribe(ownerA, { onEvent: (event) => receivedA1.push(event) });
    const unsubA2 = bus.subscribe(ownerA, { onEvent: (event) => receivedA2.push(event) });
    const unsubB = bus.subscribe(ownerB, { onEvent: (event) => receivedB.push(event) });

    expect(bus.subscriberCount(ownerA)).toBe(2);
    expect(bus.subscriberCount(ownerB)).toBe(1);

    const eventForA: NoteEvent = {
      type: 'note.deleted',
      ownerId: ownerA,
      noteId: parseNoteId('550e8400-e29b-41d4-a716-446655440000'),
    };
    bus.publish(eventForA);

    expect(receivedA1).toEqual([eventForA]);
    expect(receivedA2).toEqual([eventForA]);
    expect(receivedB).toEqual([]);

    unsubA1();
    unsubA1(); // idempotent
    expect(bus.subscriberCount(ownerA)).toBe(1);

    bus.publish(eventForA);
    expect(receivedA1).toHaveLength(1);
    expect(receivedA2).toHaveLength(2);

    unsubA2();
    unsubB();
    expect(bus.subscriberCount()).toBe(0);
  });

  test('isolates failing listeners and invokes onClose on closeAll', () => {
    const bus = new InMemoryNoteEventBus();
    const owner = parseOwnerId('owner-a');
    const received: NoteEvent[] = [];
    let closedCount = 0;

    bus.subscribe(owner, {
      onEvent: () => {
        throw new Error('broken socket');
      },
      onClose: () => {
        closedCount += 1;
      },
    });
    bus.subscribe(owner, {
      onEvent: (event) => received.push(event),
      onClose: () => {
        closedCount += 1;
      },
    });

    const event: NoteEvent = {
      type: 'note.deleted',
      ownerId: owner,
      noteId: parseNoteId('550e8400-e29b-41d4-a716-446655440000'),
    };
    expect(() => bus.publish(event)).not.toThrow();
    expect(received).toEqual([event]);

    bus.closeAll();
    expect(closedCount).toBe(2);
    expect(bus.subscriberCount()).toBe(0);
  });
});

describe('NoteService live Note Event publishing', () => {
  test('publishes note.created, note.updated with new Note Version, and note.deleted', async () => {
    const bus = new InMemoryNoteEventBus();
    const service = new NoteService({
      repo: new MemoryNoteRepository(),
      events: bus,
      now: () => new Date('2026-12-21T12:00:00Z'),
    });
    const owner = parseOwnerId('owner-a');
    const events: NoteEvent[] = [];
    bus.subscribe(owner, { onEvent: (event) => events.push(event) });

    const created = await service.create({ ownerId: owner, title: 'First', body: 'Hello' });
    const updated = await service.update({
      ownerId: owner,
      id: created.id,
      title: 'First (v2)',
      precondition: { kind: 'versions', versions: [1] },
    });
    await service.delete({ ownerId: owner, id: created.id });

    expect(events.map((event) => toNoteEventJson(event))).toEqual([
      {
        type: 'note.created',
        note: {
          id: created.id,
          owner_id: 'owner-a',
          title: 'First',
          body: 'Hello',
          version: 1,
          created_at: '2026-12-21T12:00:00Z',
          updated_at: '2026-12-21T12:00:00Z',
        },
      },
      {
        type: 'note.updated',
        note: {
          id: updated.id,
          owner_id: 'owner-a',
          title: 'First (v2)',
          body: 'Hello',
          version: 2,
          created_at: '2026-12-21T12:00:00Z',
          updated_at: '2026-12-21T12:00:00Z',
        },
      },
      {
        type: 'note.deleted',
        note_id: created.id,
      },
    ]);
  });

  test('does not publish Note Events when an update conflicts or a delete misses', async () => {
    const bus = new InMemoryNoteEventBus();
    const service = new NoteService({ repo: new MemoryNoteRepository(), events: bus });
    const owner = parseOwnerId('owner-a');
    const created = await service.create({ ownerId: owner, title: 'Initial' });

    const events: NoteEvent[] = [];
    bus.subscribe(owner, { onEvent: (event) => events.push(event) });

    await expect(
      service.update({
        ownerId: owner,
        id: created.id,
        title: 'Stale',
        precondition: { kind: 'versions', versions: [99] },
      }),
    ).rejects.toBeInstanceOf(NoteConflictError);

    await expect(
      service.delete({
        ownerId: owner,
        id: parseNoteId('00000000-0000-4000-8000-000000000000'),
      }),
    ).rejects.toBeInstanceOf(NoteNotFoundError);

    expect(events).toEqual([]);
  });
});
