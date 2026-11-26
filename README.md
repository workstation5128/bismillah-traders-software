# Bismillah Traders POS 1.0.3

Offline Windows desktop POS and accounting for Bismillah Traders (Cold Drinks & Juices).
**Version 1.0.3 - offline POS, accounting and background tray sync, with partial sales returns and the Windows screen-loading fix.** Products and stock, customers and suppliers, billing and printing, purchases, expenses, bank and cash, vouchers, daily sheet, monthly closing, 16 reports (Excel, PDF), backup, restore, JSON export/import, automatic backups, Google Sheets copy. Empty crate tracking has been removed; empty-bottle tracking remains available. Existing crate history is retained only for old records. See `docs/USER-MANUAL.md`.

## Run it on your Windows 10 PC

1. Install **Node.js 22 LTS** from https://nodejs.org (accept the defaults). Restart the PC if asked.
2. Unzip this folder, e.g. to `C:\BismillahPOS`.
3. Open that folder, click the address bar, type `cmd`, press Enter.
4. Run (internet needed this one time only):
   ```
   npm install
   npm start
   ```
5. First launch shows **Create the owner account**. Choose your own username and password - there is no default login.

If `npm install` fails while building `better-sqlite3`, install "Visual Studio Build Tools" (workload: *Desktop development with C++*) and run `npm install` again.

### Build the Windows EXE automatically on GitHub

This project includes a GitHub Actions workflow. See [`BUILD_WITH_GITHUB.md`](BUILD_WITH_GITHUB.md) for the one-time upload and the steps to download the installer from **Actions → Artifacts**. Upload the extracted project contents (including `.github/workflows/build-windows.yml`) to the repository root; uploading only the ZIP does not activate an internal workflow.

### Build the installer (.exe)
```
npm run dist
```
Creates the versioned Windows installer and portable executable in `dist\`. Uninstalling never deletes your data.

### Run the checks
```
npm test            # 136 back-end tests (needs Node 22.5 or newer)
node tools/ui-check.js   # browser-driven UI check (needs: npm i -D playwright, then npx playwright install chromium)
```

## Where your data is
`%AppData%\Bismillah Traders POS\`
- `data\bt-pos.db` - the database (all records)
- `backups\` - manual, automatic and safety backups
- `logs\` - error logs

Updating or reinstalling the program never touches this folder. Before any database upgrade the program first saves a full **safety copy** in `backups\safety\`. If the data was made by a newer program version, an older one refuses to open it rather than risk damage.

## What works in Stages 3 and 4 (new)
- **Customers and suppliers:** name, phone, address, opening balance (udhaar or advance); full ledger with running balance (Debit / Payment received / Other credit / Balance), summary (opening, total purchases, total payments, balance), date filter, printable statement
- **Payments:** receive customer payments (cash / bank / other), pay suppliers, partial payments, extra kept as advance, numbered vouchers (RV-, PV-), cancel a voucher with a reason (the balance goes back; the voucher stays on record), balance adjustment vouchers (AV-) that need a reason
- **Billing (F1):** retail and wholesale; bottle / pack; up to 100 lines; prices come from the product (pack price = bottle price x bottles per pack); customer search by name or phone with the balance shown immediately; **+ New customer** inside the bill; View ledger and Receive payment from the bill; discount (Rs. or %); cash / udhaar / bank / other / partial payment; remaining and new balance shown live; Walk-in customers must pay in full; only users with the right can change a price
- **Safe saving:** a bill = one transaction: invoice number, lines, stock, accounts and customer balance all save together or not at all. Pressing Save twice makes ONE bill. If the printer fails the bill is already saved and you just press Print again. Stock can never go below zero. A saved bill is never edited: cancel it (stock returns, accounts and debt reverse) and make a new one
- **Printing:** 58 mm, 80 mm and A4, with preview and reprint of any old bill (receipt shows logo, business, invoice, date and time, customer, items, discount, paid, remaining, previous and new balance)
- **Bills screen:** search by bill number, customer or phone; date and status filters; reprint; cancel (administrators)
- **Accounts stay connected:** every sale, cancellation, payment, adjustment, opening stock and stock loss posts a balanced journal entry; Inventory account always equals stock value
- Dashboard shows real sales, bills, cash received, udhaar, customers owe you, you owe suppliers, recent bills

## What works in Stage 2
- **Products:** name, brand, category, size; bottles per pack; retailer, wholesaler and cost price **per single bottle** (pack price is calculated from the per-bottle price); low-stock alert; opening stock in packs
- **Stock:** kept in single bottles, shown as packs / bottles; every change is an append-only movement; stock can never go below zero (checked by the app *and* by the database); add / remove / damaged / stock-count adjustments with a required reason; full movement history and price history per product
- Editing a product never loses its history; products are made *inactive*, not deleted
- Cashiers can see products and selling prices but **never cost prices** and cannot change stock
- Dashboard: live low-stock list and stock value
- Integrity check now also verifies that every product's stock equals the sum of its movements

## What works from Stage 1
- Sign-in with lockout after 5 wrong passwords (5 minutes), auto sign-out when idle, no default passwords
- Admin and Cashier roles; admin can add users, change roles, disable users, reset passwords (forced change at next sign-in); the last administrator can't be removed
- Business profile, receipt size, date format, auto sign-out settings
- Append-only activity log (sign-ins, changes, backups)
- Manual full backup, database integrity check, backup status in the top bar
- Dashboard layout with day/month selector (figures stay empty until their modules exist)
- Double-entry accounting core (immutable journal, reversals, duplicate protection) - used by later stages
- Keyboard: F1 to F5 shortcuts, Ctrl+K screen search
- Logo assets: emblem (cut-out PNGs), BT monogram SVG/PNG, Windows icon, 1-bit receipt logos for 58 mm and 80 mm

## Not built
Direct Google Drive login (use Google Sheets copy / extra backup folder), import of old Phase 3.1 data (needs those files). Earlier lines below describe each stage as it was added.

## (old note) Not built yet
Purchases, expenses, bank, vouchers, daily sheet, monthly closing, reports, restore, JSON export/import, automatic and Google Drive backup, logo upload. See `CHANGELOG.md` for the schedule.

## Verification status
See `docs/TEST-REPORT.md`. Short version: all 136 back-end automated tests pass; the Electron tray behaviour still needs a Windows runtime check; **printing to a real printer has NOT been tested** (preview, receipt layout and "Microsoft Print to PDF" are the way to check it without one). The Windows installer built successfully on GitHub; see the test report for what each run covered.

## Version 1.0.2 notes

The product and billing screens offer **single bottle** and **pack** units. Stock remains stored internally as individual bottles. Old invoice snapshots remain unchanged. The v8 database migration is automatic and the migration engine creates a safety backup before upgrading an existing database.


## Version 1.0.3 changes

- Empty-crate balances and new empty-crate movements are disabled. Empty-bottle tracking remains. Legacy crate movements stay in the database so old bills and audit history are not destroyed.
- Closing the main window now hides POS to the Windows system tray; background backups and Google Sheets queue sync continue. Use the tray menu to reopen POS, sync now, or exit completely. Packaged Windows installs register to start at Windows sign-in.
- Background sync checks the queue every five minutes while the tray process is running. The computer must be on and connected to the internet for delivery.

## v1.0.4 Assistant preview
The System menu includes **POS Assistant**. It supports Roman English software guidance and read-only product, customer and daily dashboard lookups. Optional voice input/output depends on Web Speech support in the target Windows/Electron build. The helper is rule-based, not an online generative AI service, and cannot create or modify business records.

**Google integration limitation:** v1.0.4 retains the previous Apps Script Web App URL + secret code sync. Google OAuth account connection/switching and the section-wise 28-tab export are not included in this preview. Do not treat the normal Google Sheet URL or OAuth Client ID as connected until a later build explicitly supports and tests them.
