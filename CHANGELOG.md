# Changelog

## 1.0.3 - Background tray operation and empty-crate removal
Added: closing the main window hides the app to the Windows system tray; tray menu can reopen POS, run sync now, or exit completely. Packaged installs register a background launch at Windows sign-in. Background backup/sync tick checks every five minutes.
Changed: empty-crate tracking is removed from new bills and customer movement entry. Empty-bottle tracking remains. Legacy crate records are retained for old bills and audit history, but are excluded from current customer balances.
Known limitation: Google Sheets still uses the Apps Script Web App URL + secret flow. Normal Sheet URL + Google OAuth is not implemented and needs a configured Google Cloud OAuth client.

## 1.0.1 - Fixes and partial sales returns
Fixed: the Windows app could not load the Bills and New sale screens ("Failed to fetch dynamically imported module"). The app's file loader now reads each screen file directly, sets its file type, and logs any missing file to logs\renderer 404 lines. Tests check that every screen file exists and is served as JavaScript.
Added: partial sales returns. Bills > Return items: choose how many units of each item came back and why. Stock goes back at the cost it left at; the customer's balance goes down (walk-in customers are refunded in cash); the discount is shared in proportion; reports and the dashboard show the net figures. A bill with returned items cannot be cancelled as a whole. Database upgrade 007.

## 1.0.0 - Stages 5 to 9: Purchases, Money, Reports, Data safety
Added: purchases and purchase returns (cost price follows the latest purchase; any difference on stock in hand is an explicit Inventory Revaluation entry); expenses with custom categories; cash and bank accounts, deposits, withdrawals, transfers, bank charges; payment, receipt and journal vouchers and a register of every voucher with print; daily sheet from real transactions; profit and loss; monthly closing with locked months and password-protected reopening; 16 reports with Excel (.xlsx), PDF and print; restore from a backup (safety copy first, applied at restart); JSON export and import; automatic backups with rotation and an extra-folder copy; Google Sheets copy (queued offline, one-way); own logo upload; editable cashier permissions; user manual.
Removed by request: empty bottle / crate tracking.
Database upgrades 004, 005, 006 (a safety backup is taken automatically before they run).

## 0.3.0 - Stages 3 and 4: Customers, Suppliers, Billing and Printing
Added: customers and suppliers with ledgers, payments, adjustments and statements; billing screen; bills list with reprint and cancel; receipts for 58 mm, 80 mm and A4; print preview; printer settings; live dashboard sales, cash, udhaar, outstanding and recent bills; accounting entries for stock changes (Stage 2 stock is back-filled automatically on upgrade, with a safety backup first).
Fixed: browser showed the word "null" for empty parts of a screen (now ignored everywhere).
Database upgrade 003.
Removed by request: empty bottle / crate tracking (screen and dashboard card). It can be added later.

## 0.2.1 - Product form and clock
Changed: product form now asks in plain order: how many packs, how many bottles in one pack, price of ONE bottle; carton/crate moved into an optional section; live summary cards (total bottles, price per pack, stock worth) update as you type.
Added: live clock (12-hour with seconds) and date in the top bar; follows the date format chosen in Settings; all times shown in the PC's local (Pakistan) time; timestamp conversion tested across midnight and new year.

## 0.2.0 - Stage 2: Products and inventory
Added: products with pack/carton/crate conversions; per-bottle pricing with live pack/carton/crate prices; append-only stock movements; stock adjustments (add, remove, damage, count); price history; low-stock alerts; live dashboard low-stock and stock value; cashier cost-price protection; stock-vs-movements integrity check. Database upgrade 002 (a safety backup is taken automatically before it runs).
Fixed: chip labels wrapping.

## 0.1.0 - Stage 1: Foundation
Added: project skeleton; SQLite schema + safe migrations (safety backup, rollback, downgrade protection); sign-in, roles, users, activity log; double-entry journal core; settings; manual backup and integrity check; premium UI shell and dashboard layout; logo assets and Windows icon; Electron main/preload (sandboxed, single-instance); installer configuration.

## Not built (honest list)
- Real-printer test, Google Drive direct login (use the Google Sheets copy or the extra backup folder instead), import of the old Phase 3.1 data (needs those files).

## Old plan
- Stage 2: products, pack/carton/crate conversions, stock movements
- Stage 3: customers, suppliers, ledgers
- Stage 4: billing and printing (58 mm, 80 mm, A4)
- Stage 5: purchases and purchase returns (empty bottle/crate tracking dropped by the owner's decision)
- Stage 6: expenses, bank and cash, vouchers, daily sheet, monthly closing
- Stage 7: live dashboard figures, reports, PDF and Excel export
- Stage 8: restore, JSON export/import, scheduled backups, Google Drive sync, migration of the Phase 3.1 data
- Stage 9: user manual, final test report

## 1.0.2 - 2026-11-26

- Added customer-wise empty bottle and crate tracking, with separate balances and immutable movement history.
- Added optional empty bottle/crate quantities to sales; they appear on 58mm, 80mm and A4 receipts.
- Cancelling a bill automatically posts opposite empty-container movements, preserving the customer balance history.
- Simplified product entry, stock adjustment and billing unit choices to single bottles and packs. Existing historic bills and database packaging columns remain compatible.
- Added migration 008; existing data is protected by the application's automatic pre-migration safety backup.

## 1.0.3
- Removed empty-crate tracking from new customer movements and billing; retained legacy records for old bills.
- Added Windows system-tray background mode, startup-at-login registration for packaged installs, and five-minute background sync checks.
