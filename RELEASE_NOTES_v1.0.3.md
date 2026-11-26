# Bismillah Traders POS 1.0.3 - Release notes

## Included
- Empty-crate accounting is removed from new sale bills and customer movement entry.
- Empty-bottle tracking remains available.
- Historical crate movements are retained in the SQLite database and old bill snapshots, but are excluded from current customer balance summaries.
- Closing the POS window hides the main window to the Windows system tray. The tray menu provides Open POS, Sync now and Exit completely.
- Packaged Windows installs register a background launch at Windows sign-in. The background-launched instance remains hidden in the tray.
- Existing backup and Google Sheets queue processing is checked every five minutes while the tray process is running.

## Important limitations
- Google Sheets still uses the existing Apps Script Web App URL and secret code. Pasting a normal Google Sheet URL and signing in once with Google OAuth is not implemented. That requires a Google Cloud project and OAuth client credentials.
- Background sync works only while the PC is powered on and the app process remains in the tray. Choosing Exit completely stops it until the next launch.
- The Windows tray/startup behaviour and installer have not been runtime-tested in this Linux environment. Run the Windows build and test on the target Windows 10 PC.

## Verification
- `npm test`: 136 / 136 pass.
- Syntax checks pass for the changed Electron main process, core logic and renderer modules.
- Real Google Apps Script service, printer hardware and Windows installer are not verified here.
