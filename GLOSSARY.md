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
