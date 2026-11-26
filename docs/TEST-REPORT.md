# Test report (version 1.0.0, all stages)

Run on: Linux sandbox, Node 22, headless Chromium. Date: 17 Nov 2026.

## Actually run and passing
| Area | Result |
|---|---|
| Back-end automated tests (`npm test`) | 131 / 131 pass |
| Browser UI check (`tools/ui-check.js`, real renderer + real back-end) | 146 / 146 pass |

Covered: money maths (no float drift); schema creation; re-run is no-op; upgrade takes a safety backup and keeps data; failed migration rolls back fully; newer-data refusal; password hashing; first-run setup (once only, no default login); lockout and recovery; idle expiry; roles/permissions; forced password change; last-admin protection; session kill on disable; append-only activity log; journal balance/validation/idempotency/immutability triggers/reversal/trial balance; settings validation; persistence after close and reopen; backup is a complete openable copy; integrity check; error logging without leaking internals; unknown-channel rejection; UI flows (setup, sign-in, sign-out, dashboard period selector, shortcuts, palette, settings, users, backup, activity log, cashier restrictions); no console errors.

Stage 2 covered: unit maths incl. your Cola example (50 packs x 12 = 600 bottles, Rs.40/45/43); UI and core unit code kept identical; opening stock as a movement; validation; duplicates; edit keeps history; price history; add/remove/damage/count; no negative stock (app and database); append-only movements; stock-vs-movements integrity; filters; dashboard low stock and stock value; cashier cannot see cost or change stock; UI flows for add product, live preview, duplicate, low-stock flag, adjust, history, search, cashier view.

Not yet verified on Windows: the upgrade from schema 1 to 2 on a real installed copy (tested here on a throwaway database with a safety backup).

Stages 3 and 4 covered: customers/suppliers (validation, duplicates, opening balances, advance), payments (partial, overpayment, double-click safety, bank/cash accounts), voucher cancel, adjustments, ledger classification and totals (opening + bills - payments + adjustments = balance, agrees with the accounts); billing (retail/wholesale, packs and crates, udhaar, partial, walk-in rules, discount, manual price permission, 100 lines and 101 refused, not enough stock rolls everything back, duplicate Save makes one bill, cancel reverses stock/accounts/debt once, cancel after payment gives advance, bills are immutable in the database, old bills keep names and prices); dashboard figures per day/month; 60 random bills with cancels and damage keep the books balanced and Inventory == stock value; upgrade of Stage 2 data with back-fill and date conversion; receipts for 58/80/A4, XSS-safe printing; UI flows including Ctrl+Enter, double press, printer offline then Print again, + New customer inside a bill, reprint preview, cancel, stock and dashboard updated.

Stages 5 to 8 covered: purchases (credit, partial, bank, returns, cancel, cost change and revaluation keep Inventory == stock x cost, 100 lines); expenses and categories; cash/bank (opening, deposit, withdrawal, transfer, charges, statements, negative-balance warning); general vouchers and the register; daily sheet (closing cash equals the cash account); profit and loss formulas; month closing, lock, duplicate protection, reopen with password; 16 reports; Excel files read back with openpyxl; restore (applied at restart, safety copy, refusal of damaged/newer/unbalanced/no-admin files); JSON round trip and tamper refusal; automatic backup, rotation, extra-folder copy and its failure being reported; Google Sheets sync (real script run in a sandbox against a mock sheet, offline queue, back-off, in-flight edits); logo upload; cashier permission editing; browser flows for every screen.

NOT verified: the real Google Sheets/Apps Script service (the script was tested in a sandbox with a fake Sheet), Windows save/open/PDF/relaunch dialogs, real printers.

Date/time covered: 12-hour clock at midnight/noon/end of day; Settings date formats; UTC-to-Pakistan conversion across midnight and new year; "today" uses local time; live clock ticks in the UI and follows the Settings date format.

Known limit: the software uses the Windows date/time. If the PC clock or time zone is wrong, so is the software.

## Bugs found by testing and fixed during Stage 1
1. A channel named `constructor` resolved through the JavaScript prototype chain (now own-property lookup).
2. User menu rendered underneath page content (stacking order).
3. A user with a temporary password was bounced back to login (shell's read-only calls were blocked).
4. (Stage 2) Test-script slips only; no product bugs found.

## NOT tested (needs a Windows PC)
- **Real printing** (the print button, silent printing, 58 mm and 80 mm thermal paper size and cutting, printer list) - the app hands the receipt to Electron's print function, which could not be run here. Tested here: the receipt layout, the preview, and that a failed print never creates or changes a bill.
- The upgrade from schema 2 to 3 on a real installed copy (tested on a throwaway database)
- Electron main process, `app://` protocol loading, preload bridge, window behaviour
- `better-sqlite3` installing and running on Windows 10 (tests used Node's built-in SQLite, same engine)
- `npm run dist` installer and portable build, installer icon, uninstall keeping data
- Fonts on Windows (Bahnschrift/Segoe UI are expected; screenshots here used a fallback font)
- Printing (not built yet), Google Drive (not built yet)

## Version 1.0.1
- Fixed: Windows screen loading. Checked here with tests of the file loader (every screen file exists, correct type, no escape outside the app folder). Not reproduced inside Electron itself, because Electron cannot run in this environment. Confirm by opening Bills and New sale on the Windows PC.
- Partial sales returns: 4 tests (stock, balance, accounts, net reports, over-return, duplicate, cancel refused, walk-in cash refund with discount, wholesale account, cashier refused). Browser check of the Bills screen still passes (146/146).
