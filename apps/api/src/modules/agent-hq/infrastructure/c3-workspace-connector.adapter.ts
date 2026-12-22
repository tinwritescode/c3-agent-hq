import { Injectable } from '@nestjs/common';

import { toAttachmentJson } from '../../attachment/domain/attachment.model';
import { AttachmentService } from '../../attachment/domain/attachment.service';
import { type OwnerId, parseNoteId, toNoteJson } from '../../note/domain/note.model';
import { NoteService } from '../../note/domain/note.service';
import type { ConnectorId } from '../domain/agent-hq.model';
import type {
  C3WorkspaceConnectorPort,
  ConnectorTestResult,
  ConnectorToolDescriptor,
  ConnectorToolInvocationResult,
} from '../domain/connector-runtime.port';

const MAX_SEARCH_PAGES = 5;
const SEARCH_PAGE_SIZE = 100;

const C3_WORKSPACE_TOOLS: readonly ConnectorToolDescriptor[] = [
  {
    name: 'notes_list',
    description: 'List Notes belonging to the authenticated Owner (most recent first).',
    mutating: false,
    parametersSchema: {
      type: 'object',
      properties: {
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 50,
          description: 'Maximum number of Notes to return (default 20).',
        },
        cursor: {
          type: 'string',
          description: 'Optional pagination cursor from a previous notes_list call.',
        },
      },
    },
  },
  {
    name: 'notes_search',
    description: 'Search across the authenticated Owner Notes by title or body substring.',
    mutating: false,
    parametersSchema: {
      type: 'object',
      required: ['query'],
      properties: {
        query: {
          type: 'string',
          description: 'Case-insensitive search query.',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 50,
          description: 'Maximum number of matching Notes to return (default 20).',
        },
      },
    },
  },
  {
    name: 'notes_get',
    description: 'Fetch a single Owner Note by its UUID.',
    mutating: false,
    parametersSchema: {
      type: 'object',
      required: ['note_id'],
      properties: {
        note_id: {
          type: 'string',
          description: 'UUID of the Note to read.',
        },
      },
    },
  },
  {
    name: 'notes_create',
    description: 'Create a new persistent Note in the Owner C3 workspace (mutating).',
    mutating: true,
    parametersSchema: {
      type: 'object',
      required: ['title'],
      properties: {
        title: {
          type: 'string',
          description: 'Note title (1–120 characters).',
        },
        body: {
          type: 'string',
          description: 'Optional Markdown body content.',
        },
      },
    },
  },
  {
    name: 'notes_update',
    description: 'Update the title and/or body of an existing Owner Note (mutating).',
    mutating: true,
    parametersSchema: {
      type: 'object',
      required: ['note_id'],
      properties: {
        note_id: {
          type: 'string',
          description: 'UUID of the Note to update.',
        },
        title: {
          type: 'string',
          description: 'Updated Note title.',
        },
        body: {
          type: 'string',
          description: 'Updated Note body.',
        },
      },
    },
  },
  {
    name: 'attachments_list',
    description: 'List ready Attachments belonging to an Owner Note.',
    mutating: false,
    parametersSchema: {
      type: 'object',
      required: ['note_id'],
      properties: {
        note_id: {
          type: 'string',
          description: 'UUID of the Note whose Attachments should be listed.',
        },
      },
    },
  },
];

function readStringArg(args: Readonly<Record<string, unknown>>, key: string): string | undefined {
  const value = args[key];
  return typeof value === 'string' ? value : undefined;
}

function readIntArg(
  args: Readonly<Record<string, unknown>>,
  key: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const value = args[key];
  if (typeof value === 'number' && Number.isInteger(value)) {
    return Math.min(max, Math.max(min, value));
  }
  return fallback;
}

/**
 * Tier 1 — Built-in C3 Workspace Connector delegating directly through C3's existing
 * `NoteService` and `AttachmentService` with strict `ownerId` enforcement and live `NoteEvent`s.
 */
@Injectable()
export class C3WorkspaceConnectorAdapter implements C3WorkspaceConnectorPort {
  constructor(
    private readonly noteService: NoteService,
    private readonly attachmentService: AttachmentService,
  ) {}

  listTools(): readonly ConnectorToolDescriptor[] {
    return C3_WORKSPACE_TOOLS;
  }

  async testConnection(params: {
    readonly ownerId: OwnerId;
    readonly connectorId: ConnectorId;
    readonly signal?: AbortSignal | undefined;
  }): Promise<ConnectorTestResult> {
    const startMs = Date.now();
    try {
      const page = await this.noteService.list({
        ownerId: params.ownerId,
        limit: 1,
        signal: params.signal,
      });
      return {
        ok: true,
        connectorId: params.connectorId,
        statusCode: 200,
        latencyMs: Math.max(1, Date.now() - startMs),
        message: `Connected to C3 Workspace (${page.items.length > 0 ? 'Notes available' : 'workspace ready'}; ${C3_WORKSPACE_TOOLS.length} tools).`,
        tools: C3_WORKSPACE_TOOLS,
      };
    } catch (err) {
      return {
        ok: false,
        connectorId: params.connectorId,
        statusCode: null,
        latencyMs: Math.max(1, Date.now() - startMs),
        message: err instanceof Error ? err.message : 'Failed to probe C3 Workspace',
        tools: C3_WORKSPACE_TOOLS,
      };
    }
  }

  async invokeTool(params: {
    readonly ownerId: OwnerId;
    readonly toolName: string;
    readonly args: Readonly<Record<string, unknown>>;
    readonly signal?: AbortSignal | undefined;
  }): Promise<ConnectorToolInvocationResult> {
    const { ownerId, toolName, args, signal } = params;

    try {
      switch (toolName) {
        case 'notes_list': {
          const limit = readIntArg(args, 'limit', 20, 1, 50);
          const rawCursor = readStringArg(args, 'cursor');
          const page = await this.noteService.list({
            ownerId,
            limit,
            rawCursor,
            signal,
          });
          const notes = page.items.map(toNoteJson);
          return {
            ok: true,
            output: {
              count: notes.length,
              notes,
              ...(page.next_cursor !== undefined ? { next_cursor: page.next_cursor } : {}),
            },
            summary: `Listed ${notes.length} Owner Note(s)`,
          };
        }

        case 'notes_search': {
          const query = (readStringArg(args, 'query') ?? '').trim();
          const limit = readIntArg(args, 'limit', 20, 1, 50);
          const lowerQuery = query.toLowerCase();

          const matches = [];
          let cursor: string | undefined;
          for (let pageIndex = 0; pageIndex < MAX_SEARCH_PAGES; pageIndex += 1) {
            const page = await this.noteService.list({
              ownerId,
              limit: SEARCH_PAGE_SIZE,
              rawCursor: cursor,
              signal,
            });
            for (const note of page.items) {
              if (
                lowerQuery === '' ||
                note.title.toLowerCase().includes(lowerQuery) ||
                note.body.toLowerCase().includes(lowerQuery)
              ) {
                matches.push(toNoteJson(note));
                if (matches.length >= limit) {
                  break;
                }
              }
            }
            if (matches.length >= limit || page.next_cursor === undefined) {
              break;
            }
            cursor = page.next_cursor;
          }

          return {
            ok: true,
            output: {
              query,
              count: matches.length,
              matches,
            },
            summary: `Found ${matches.length} Note(s) matching "${query}"`,
          };
        }

        case 'notes_get': {
          const rawId = readStringArg(args, 'note_id') ?? '';
          const note = await this.noteService.get({
            ownerId,
            id: parseNoteId(rawId),
            signal,
          });
          return {
            ok: true,
            output: { note: toNoteJson(note) },
            summary: `Retrieved Note "${note.title}"`,
          };
        }

        case 'notes_create': {
          const title = readStringArg(args, 'title') ?? '';
          const body = readStringArg(args, 'body') ?? '';
          const created = await this.noteService.create({
            ownerId,
            title,
            body,
            signal,
          });
          return {
            ok: true,
            output: { note: toNoteJson(created) },
            summary: `Created Note "${created.title}" (${created.id})`,
          };
        }

        case 'notes_update': {
          const rawId = readStringArg(args, 'note_id') ?? '';
          const title = readStringArg(args, 'title');
          const body = readStringArg(args, 'body');
          const updated = await this.noteService.update({
            ownerId,
            id: parseNoteId(rawId),
            title,
            body,
            precondition: { kind: 'any' },
            signal,
          });
          return {
            ok: true,
            output: { note: toNoteJson(updated) },
            summary: `Updated Note "${updated.title}" to version ${updated.version}`,
          };
        }

        case 'attachments_list': {
          const rawId = readStringArg(args, 'note_id') ?? '';
          const attachments = await this.attachmentService.listReady({
            ownerId,
            noteId: parseNoteId(rawId),
            signal,
          });
          return {
            ok: true,
            output: {
              note_id: rawId,
              count: attachments.length,
              attachments: attachments.map(toAttachmentJson),
            },
            summary: `Listed ${attachments.length} ready Attachment(s) for Note ${rawId}`,
          };
        }

        default:
          return {
            ok: false,
            output: { error: `Unknown C3 Workspace tool "${toolName}"` },
            summary: `Unknown tool "${toolName}"`,
            errorMessage: `Unknown C3 Workspace tool "${toolName}"`,
          };
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'C3 Workspace tool execution failed';
      return {
        ok: false,
        output: { error: message },
        summary: `${toolName} failed: ${message}`,
        errorMessage: message,
      };
    }
  }
}
