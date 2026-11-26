# Test report (version 1.0.3)

Run on: Linux sandbox, Node 22. Date: 26 Nov 2026.

## Actually run and passing

| Area | Result |
|---|---|
| Back-end automated tests (`npm test`) | 136 / 136 pass |
| JavaScript syntax checks (`electron/main.js`, changed core modules and renderer modules) | pass |
| Crate-tracking regression tests | pass |

The 136 back-end tests cover authentication and permissions, accounting journal integrity, customer and supplier ledgers, sales, partial returns, purchases, stock movements, reports, expenses, cash/bank, vouchers, backups, restore, JSON import/export, sync queue behaviour, and legacy empty-crate history. New empty-crate movements are rejected and empty-bottle tracking continues to work.

## Version 1.0.3 changes not runtime-verified here

- The Windows system-tray lifecycle, close-to-tray behaviour, login startup registration and five-minute sync timer were code-reviewed and syntax-checked, but Electron cannot be launched in this sandbox. Test these on the target Windows 10 PC before relying on them.
- The existing Google Sheets integration still uses an Apps Script Web App URL and secret. The real Google service has not been tested. A normal Google Sheet URL plus OAuth sign-in has **not** been implemented; that requires a configured Google Cloud OAuth client and consent setup.
- The tray sync runs while the POS process is alive in the system tray. Choosing **Exit completely** stops background sync until the next launch. Sync cannot run while the PC is powered off.
- Real printer output, Windows installer/portable build, Windows file dialogs, and the target PC's printer drivers have not been tested in this environment.

## Previous-version coverage

Earlier versions had broader manual/browser checks, but those were not re-run against the 1.0.3 renderer and Electron lifecycle. Do not treat older UI check counts as current verification.
