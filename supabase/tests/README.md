# Database tests

These run the migrations of 26 Dec 2026 against an in-memory Postgres (PGlite) and check what they do.
Nothing here touches the live database.

    npm run test:db

`harness.mjs` builds a small schema: minimal versions of the tables the migrations touch, plus the real
ledger functions (`fn_post_entry`, `fn_reverse_entry`, `fn_post_sale` and the rest) read out of the
earlier migration files. It is not a copy of production: the earliest tables were created outside the
migration files, so the whole history cannot be replayed. A test passing here shows the SQL runs and
behaves as intended on that schema. It does not show the migration fits production, which can differ.

Each `t_*.mjs` file applies its migration twice (they must be safe to re-run), checks behaviour, and
applies the matching `.down.sql`. `auth.uid()` reads `set_config('test.uid', '<uuid>', false)`.
