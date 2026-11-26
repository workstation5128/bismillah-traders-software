# Bismillah Traders POS 1.0.4 - Assistant preview

## Included
- Added POS Assistant screen with Roman English software guidance.
- Added read-only product/stock, customer balance and daily dashboard lookups, subject to the signed-in user's existing permissions.
- Added optional browser speech input/output where the Windows/Electron runtime supports Web Speech APIs.
- Assistant cannot create bills, collect payments, change stock, delete records, or alter settings.
- Existing local SQLite database, backups, tray process and current Apps Script sync behaviour are retained.

## Important limitations (must read)
- This build does **not** implement Google OAuth sign-in, Google account switching, permission revocation, or normal Google Sheets URL syncing. The existing v1.0.3 Apps Script URL + secret method remains unchanged.
- This Assistant is a built-in local rule-based helper, not a generative AI agent. It does not need an AI API key or paid AI subscription, but its answers are limited to the included help topics and read-only lookups.
- Voice input/output depends on Windows/Electron speech support and microphone permission. If unavailable, text chat still works.
- The section-wise workbook tabs are not all populated by the current sync engine; the existing sync engine still exports its original nine tabs.
- Windows installer, real Google services, microphone and printer hardware were not tested in this Linux environment.

## Verification
- Existing automated suite: 136 / 136 tests passed before packaging this preview.
- JavaScript syntax checks passed for the new Assistant view and navigation modules.
