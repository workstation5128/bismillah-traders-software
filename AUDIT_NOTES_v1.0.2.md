# Bismillah Traders POS v1.0.2 - change and verification notes

## Implemented in this update

- Customer-wise empty bottle and crate balances, separate from filled beverage stock.
- Record empty containers given to a customer, returned by a customer, or entered as an opening pending balance.
- Append-only movement history; corrections are additional movements, not edits/deletes.
- Optional empty bottle/crate quantities on a regular customer's sale. Quantities are included on 58mm, 80mm and A4 receipts.
- Cancelling a bill automatically adds opposite movements to reverse its empty-container effects.
- Simplified product setup, billing and stock adjustment choices to single bottles and packs. Existing historical bill rows remain as saved.
- Added schema migration 008. The existing migration engine makes a safety backup before upgrading an existing database.

## Automated checks

- `npm test`: PASS, 136 tests.
- Renderer JavaScript syntax checks: PASS for all files under `src/renderer/js`.
- `node tools/ui-check.js`: NOT RUN. Playwright is not installed in this environment. The script now reports the exact installation commands instead of relying on a developer-specific absolute path.

## Still needs user data or the target Windows environment

- Google Drive OAuth: requires the owner's Google Cloud OAuth client configuration and consent setup; no credentials were supplied.
- Phase 3.1 data import: requires the actual Phase 3.1 database/export to map and validate; it was not included in the uploaded archive.
- Printer test: must be run with the actual 58mm/80mm printer and driver on the shop PC.
- Windows file/PDF dialogs and packaged Electron installer: must be verified on Windows. This update is a source project ZIP, not a tested Windows installer.

No existing customer/product/sales/accounting records were intentionally modified by this source update. The database schema upgrade is automatic on the next app start and the migration engine takes a safety backup first.
