# Offline thread archive

Stop the server and desktop app, and keep their supervisor stopped throughout maintenance.
The command refuses a live PID in `userdata/server-runtime.json`, a listener on port 5490
or the recorded port, and a SQLite connection that prevents an exclusive lock.

```sh
t3 doctor archive --base-dir /path/to/t3-home --older-than 14d
t3 doctor archive --base-dir /path/to/t3-home --older-than 14d --apply
```

The first command only reports eligible threads, per-table row counts, logical row bytes
(excluding indexes), and a free-space budget. Only archived or deleted threads whose
thread and child-row timestamps are older than the cutoff qualify. An invalid activity
timestamp keeps the thread hot. `--older-than` accepts positive whole days, such as `30d`.

Apply creates a compacted working database with `VACUUM INTO`, enables incremental
auto-vacuum, and moves thread-owned rows from that copy to
`userdata/statev2-archive.sqlite`. Each batch uses a transaction spanning both files
with rollback journals and FULL synchronization. Counts and row contents must match
before removal. Incremental vacuum reclaims the working copy's freed pages; integrity
and foreign-key checks must pass before it replaces the hot database.

The complete original is retained as `statev2.sqlite.pre-archive-<timestamp>-<id>`.
**Total disk usage increases while this backup remains on the same filesystem.**
Move it to approved archive storage separately if disk space must be reclaimed.
Never restore a backup while a server is running. A failed run retains the original,
archive, and any candidate files; retrying accepts identical rows already archived.
Opening a moved thread returns the server's existing thread-not-found error.

Free space must exceed the database size plus 1 GiB. Apply also budgets twice the
selected logical row bytes for archive/index/journal growth. This is an estimate;
concurrent disk usage and unusual indexes can still exhaust disk, in which case the
original remains authoritative. Existing archive schemas must match; schema changes
require a coordinated offline migration of the archive before it can be reused.

When using an unreleased checkout, with its dependencies installed and Node 24.13.1+
selected, run `node apps/server/src/bin.ts doctor archive ...` from the repository root.
This does not install a release. A 7.5 GB input may take roughly 15–35 minutes depending
on storage, index sizes and selected history; this is a planning estimate, not a benchmark.
