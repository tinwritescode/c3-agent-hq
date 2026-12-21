# C3

C3 is a reference notes service: an Owner keeps private Notes, edits them safely from several devices, and moves them in and out in bulk.

## People

**Owner**:
The signed-in person a Note belongs to; only they can read or change it.
_Avoid_: User, Account, Member

## Notes

**Note**:
A titled piece of text written by one Owner.
_Avoid_: Memo, Post, Document

**Note Version**:
The count of saved edits to a Note; every edit states which Version it started from.
_Avoid_: Revision, ETag

**Draft**:
An Owner's unsaved changes to a Note, kept on the device where they were made.
_Avoid_: Local copy, Pending edit

**Unsynced Note**:
A Note created while offline that the API has not stored yet.
_Avoid_: Local note, Temp note

**Attachment**:
A file belonging to exactly one saved Note; only a ready Attachment is shown to the Owner.
_Avoid_: Upload, File, Asset

**Pending Attachment**:
An Attachment whose upload has started but not been confirmed; it is discarded after a day.
_Avoid_: Draft attachment, Orphan

## Editing from several devices

**Edit Conflict**:
An edit that started from a Note Version that is no longer the current one.
_Avoid_: Collision, Merge conflict

**Overwrite**:
Saving an edit despite an Edit Conflict, which discards the newer changes.
_Avoid_: Force save

**Note Event**:
A notice sent to the same Owner's other devices that a Note, its Attachments or a Note Import Job changed.
_Avoid_: Notification, Message, Push

## Bulk

**Note Import Job**:
A request to create many Notes at once, carried out in the background; it is pending, processing, completed or failed.
_Avoid_: Bulk upload, Batch

**Note Export**:
A CSV file holding all of an Owner's Notes.
_Avoid_: Backup, Dump

## API surface

**C3 Core API**:
The part of the API that behaves exactly like Go C3 on the wire.
_Avoid_: Base API, v1

**C3 TS Extension**:
An API capability that only C3 TS offers, outside the C3 Core API.
_Avoid_: Plugin, Add-on

## Agent HQ

**Agent**:
An Owner-scoped AI specialist persona with a unique `@handle`, role, system instructions, pixel avatar, equipped Skills, and allowed Connectors.
_Avoid_: Bot, Assistant, Persona

**Sub-Agent**:
An ephemeral worker spawned by an Agent during an Agent Run with an isolated context window that returns a structured result to its parent Agent.
_Avoid_: Child bot, Helper thread, Background task

**Skill**:
A `SKILL.md`-style reusable bundle of Markdown instructions and allowed tool/connector bindings that can be equipped onto an Agent or invoked on demand with `/skill-handle`.
_Avoid_: Prompt template, Macro, Snippet

**Connector**:
An Owner-scoped tool integration — built-in C3 Workspace (Notes and Attachments), Streamable HTTP MCP Server, or SSRF-safe HTTP Webhook — governed by an execution approval policy.
_Avoid_: Integration, Plugin, Extension

**Agent Thread**:
A persistent multi-agent conversation owned by one Owner.
_Avoid_: Chat room, Session, Channel

**Agent Run**:
One orchestrated execution triggered inside an Agent Thread, bounded by depth, step, and cycle guardrails and streamed in real time over SSE.
_Avoid_: Turn, Execution, Job

**Agent Handoff**:
Routing a turn from an Owner or an Agent to another Agent via `@handle` mention or a structured handoff tool call.
_Avoid_: Transfer, Escalation, Ping

**Tool Approval**:
A Human-in-the-Loop gate that pauses a mutating or external Connector tool call during an Agent Run until the Owner approves or rejects it with an `Idempotency-Key`.
_Avoid_: Confirmation, Sign-off, Gate

**Agent HQ**:
The interactive top-down 2D pixel office simulating Agents, Sub-Agents, Skills, and Connector Stations in real time alongside Mission Chat and the Live Trace Inspector.
_Avoid_: Map, Game board, Canvas view
