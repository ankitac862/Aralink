# Archive: old notes (outdated)

These are AI-written notes from November 2025 to March 2026: fix logs, summaries,
checklists and setup guides. They were moved here unchanged on 2026-12-15 and are kept
only for history.

**Don't rely on them.** Many describe code, tables or flows that have since changed. The
current documentation is one level up, in [`docs/`](../README.md).

| Folder | Came from |
|---|---|
| `root/` | The project root (including the old `README.md`) |
| `docs/` | The old `docs/` folder |
| `lease-pdf-function/` | `supabase/functions/generate-lease-pdf/` |
| `sql/` | One-off SQL scripts from the old `docs/` folder |

**Never run the scripts in `sql/`.** They are not migrations. Some of them, such as
`EMERGENCY_DISABLE_RLS.sql` and `RUN_ALL_RLS_FIXES.sql`, would replace or switch off the
database's current access rules. Database changes go in `supabase/migrations/` (see
[setup-and-deploy.md](../setup-and-deploy.md#database-changes)).
