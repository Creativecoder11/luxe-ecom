# Restore drill

A backup counts only after it was restored. Run this before launch and then every quarter, and write the result down.
Restore **only into a separate, empty database**. Never restore over staging or production: to recover, restore next to it, check it, then point `DATABASE_URL` at the restored database.

Needs the PostgreSQL client tools (`pg_dump`, `pg_restore`, `psql`), at least as new as the server's major version.

## 1. Back up
```powershell
$env:DATABASE_URL = "<session or direct connection URL>"   # not the transaction pooler (port 6543)
.\scripts\backup-db.ps1 -OutDir D:\backups
```
The dump holds customer data and password hashes. Keep it encrypted and off the application host. Uploaded files are not in it: back up the storage bucket separately.

## 2. Create an empty target
Its name must end in `_restore`.
```powershell
createdb luxe_restore
$env:RESTORE_DATABASE_URL = "postgresql://USER:PASSWORD@localhost:5432/luxe_restore"
```

## 3. Restore
```powershell
.\scripts\backup-db.ps1 -Action Restore -File D:\backups\luxe-YYYYMMDD-HHMMSS.dump
```
The script refuses when the target is the database in `DATABASE_URL`, when its name does not end in `_restore`, when it already has tables, or when the checksum differs. The restore is one transaction and drops nothing.

## 4. Check the restored copy
Run these on the source at backup time and on the copy, and compare.
```sql
SELECT count(*) FROM orders;
SELECT count(*), max("createdAt") FROM audit_logs;
SELECT status, count(*), sum("amountMinor") FROM payments GROUP BY status ORDER BY status;
SELECT sum("onHand"), sum(reserved) FROM stock_balances;
SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL ORDER BY started_at DESC LIMIT 3;
-- Append-only and guard triggers must have survived.
SELECT tgrelid::regclass, tgname FROM pg_trigger WHERE NOT tgisinternal ORDER BY 1, 2;
```
Then start the app against the copy on a machine without provider credentials and **without the worker**, sign in, and open an order, an invoice and the inventory page.

## 5. Record and clean up
| Date | Backup file | Dump size | Restore time | Counts match | Checked by |
|---|---|---|---|---|---|
|  |  |  |  |  |  |

Drop the `_restore` database when finished; it holds real customer data.
