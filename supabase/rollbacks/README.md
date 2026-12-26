# Rollbacks: do not run these to apply a migration

Each file here undoes the migration of the same name in `../migrations`.
Run one only to reverse a migration that has already been applied.

To apply a migration, run the file in `../migrations` (no `.down` in its name).

`20261226200000_bank_reconciliation.down.sql` deletes the imported bank statement
lines, rules and completed reconciliations. Read its header first.
