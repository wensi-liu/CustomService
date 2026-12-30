# 1. Encrypted JSON files are the source of truth for case state

Date: 2026-12-29

## Status

Accepted for the pilot. Revisit when cross-case search is the bottleneck.

## Context

PLAN.md originally specified SQLite as the source of truth for case state,
with encrypted summary and follow-up files regenerated from committed records.
The implementation stores everything as AES-256-GCM encrypted JSON under
`cases/<case-id>/`: `case.json.enc` is authoritative and each attempt also
writes `status.json.enc`, `transcript.json.enc`, `context.json.enc` and
`summary.md.enc`.

Two problems made the choice worth settling rather than documenting away:
every turn re-encrypted the whole case record, and the dashboard reloaded
every case once a second during a call. Both looked like arguments for a
database.

Neither was caused by the file format. The write amplification came from
using the case aggregate as the live checkpoint, and the read volume came
from the polling design. Live checkpoints now write only the attempt's own
files, the aggregate is written at creation, connection and exit, and
`/status` serves the live attempt from memory.

## Decision

Keep encrypted JSON files as the source of truth for the pilot.

A case is one directory. The case record holds case state and the attempt
list. Each attempt owns its files and is the write target while a call runs.
An attempt left in progress is rebuilt from its own files on startup before
it is marked interrupted.

## Consequences

Backup, inspection and deletion stay simple: a case is a directory, and
deleting it removes every derived record with it. There is no schema or
migration step, and encryption stays at the file boundary with the case id
and file name bound in as additional authenticated data.

Every read decrypts and parses whole cases. `list()` therefore costs
`O(cases x attempts)` and search is a linear scan in the browser. That is
acceptable for a single-owner pilot with tens of cases, and it is the cost to
watch: when search across many cases becomes slow, or when a second owner
exists (PRD V2), move case state into SQLite and keep the encrypted
transcripts as files.

No case record is pruned, so a long-running case grows without bound. Local
history budgets for the model are capped separately at 8,000 characters and
are not a limit on what is stored.
