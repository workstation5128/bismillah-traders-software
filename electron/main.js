'use strict';
const { app, BrowserWindow, ipcMain, Menu, Tray, nativeImage, dialog, shell, protocol } = require('electron');
const path = require('path');
const fs = require('fs');
const { serve: serveRenderer } = require('./protocol');

const RENDERER_ROOT = path.join(__dirname, '..', 'src', 'renderer');
// Serve the UI from app://bt/ (not file://) so ES modules, fetch and the CSP behave consistently.
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

const VERSION = app.getVersion();
let win = null;
let tray = null;
let backend = null;
let isQuitting = false;
const launchedForBackgroundSync = process.argv.includes('--background');

function logLine(dir, text) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, `app-${new Date().toISOString().slice(0, 10)}.log`), `[${new Date().toISOString()}] ${text}\n`);
  } catch (_) { /* never crash because of logging */ }
}

if (!app.requestSingleInstanceLock()) {
  app.quit(); // two copies writing to one database would be dangerous
} else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } });

  process.on('uncaughtException', (e) => logLine(path.join(app.getPath('userData'), 'logs'), 'uncaughtException ' + (e.stack || e)));
  process.on('unhandledRejection', (e) => logLine(path.join(app.getPath('userData'), 'logs'), 'unhandledRejection ' + (e?.stack || e)));

  app.whenReady().then(() => {
    const dataDir = app.getPath('userData'); // %AppData%\Bismillah Traders POS
    // Keep the background sync agent available after the main window is closed.
    if (app.isPackaged) {
      try { app.setLoginItemSettings({ openAtLogin: true, path: process.execPath, args: ['--background'] }); }
      catch (e) { logLine(path.join(dataDir, 'logs'), 'login startup registration failed ' + e.message); }
    }
    try {
      const { createApp } = require('../src/ipc/registry');
      backend = createApp({ dataDir, version: VERSION });
    } catch (e) {
      logLine(path.join(dataDir, 'logs'), 'startup failed ' + (e.stack || e));
      dialog.showErrorBox('Bismillah Traders POS could not start', `${e.message}\n\nYour data folder:\n${dataDir}\n\nNo data was deleted.`);
      app.exit(1);
      return;
    }

    ipcMain.handle('bt:invoke', (_e, req) => {
      if (!req || typeof req.channel !== 'string') return { ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid request.' } };
      return backend.invoke(req.channel, req.payload, req.token);
    });

    protocol.handle('app', (req) => {
      const r = serveRenderer(RENDERER_ROOT, req.url);
      if (r.status !== 200) logLine(path.join(app.getPath('userData'), 'logs'), `renderer 404 ${req.url}`);
      return new Response(r.body, { status: r.status, headers: { 'content-type': r.mime, 'cache-control': 'no-store' } });
    });

    // ---- printing (needs the main process). Only a signed-in user may print; the HTML is shown in a script-less hidden window. ----
    const signedIn = async (token) => (await backend.invoke('auth.me', {}, token)).ok;
    ipcMain.handle('bt:printers', async (_e, req) => {
      if (!(await signedIn(req?.token))) return { ok: false, error: 'Not signed in' };
      try { const list = await win.webContents.getPrintersAsync(); return { ok: true, printers: list.map((p) => ({ name: p.name, displayName: p.displayName || p.name, isDefault: !!p.isDefault })) }; }
      catch (e) { return { ok: false, error: String(e.message || e) }; }
    });
    ipcMain.handle('bt:print', async (_e, req) => {
      if (!req || typeof req.html !== 'string' || req.html.length > 4000000) return { ok: false, error: 'Nothing to print.' };
      if (!(await signedIn(req.token))) return { ok: false, error: 'Not signed in' };
      const pw = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false } });
      try {
        await pw.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(req.html));
        return await new Promise((resolve) => {
          pw.webContents.print({ silent: !!req.silent, deviceName: req.printerName || undefined, printBackground: true, margins: { marginType: 'none' } },
            (success, reason) => resolve(success ? { ok: true } : { ok: false, error: reason || 'The printer did not accept the job.' }));
        });
      } catch (e) { logLine(path.join(app.getPath('userData'), 'logs'), 'print failed ' + (e.stack || e)); return { ok: false, error: String(e.message || e) }; }
      finally { if (!pw.isDestroyed()) pw.destroy(); }
    });

    // ---- files: choose / save, PDF, restart after a restore ----
    ipcMain.handle('bt:openFile', async (_e, req) => {
      if (!(await signedIn(req?.token))) return { ok: false, error: 'Not signed in' };
      const r = await dialog.showOpenDialog(win, { title: String(req.title || 'Choose a file'), properties: ['openFile'], filters: Array.isArray(req.filters) ? req.filters.slice(0, 4) : [] });
      return r.canceled || !r.filePaths[0] ? { ok: true, canceled: true } : { ok: true, path: r.filePaths[0] };
    });
    const saveWithDialog = async (req, buffer) => {
      const name = String(req.filename || 'file').replace(/[\\/:*?"<>|]+/g, '-').slice(0, 120);
      const r = await dialog.showSaveDialog(win, { title: 'Save', defaultPath: path.join(app.getPath('documents'), name) });
      if (r.canceled || !r.filePath) return { ok: true, canceled: true };
      fs.writeFileSync(r.filePath, buffer); return { ok: true, path: r.filePath };
    };
    ipcMain.handle('bt:saveFile', async (_e, req) => {
      if (!(await signedIn(req?.token))) return { ok: false, error: 'Not signed in' };
      if (typeof req.base64 !== 'string' || req.base64.length > 60000000) return { ok: false, error: 'Nothing to save.' };
      try { return await saveWithDialog(req, Buffer.from(req.base64, 'base64')); } catch (e) { return { ok: false, error: String(e.message || e) }; }
    });
    ipcMain.handle('bt:savePdf', async (_e, req) => {
      if (!req || typeof req.html !== 'string' || req.html.length > 4000000) return { ok: false, error: 'Nothing to save.' };
      if (!(await signedIn(req.token))) return { ok: false, error: 'Not signed in' };
      const pw = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false } });
      try { await pw.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(req.html));
        const pdf = await pw.webContents.printToPDF({ pageSize: 'A4', landscape: !!req.landscape, printBackground: true, margins: { marginType: 'none' } });
        return await saveWithDialog(req, pdf); }
      catch (e) { logLine(path.join(app.getPath('userData'), 'logs'), 'pdf failed ' + (e.stack || e)); return { ok: false, error: String(e.message || e) }; }
      finally { if (!pw.isDestroyed()) pw.destroy(); }
    });
    ipcMain.handle('bt:relaunch', async (_e, req) => {
      if (!(await signedIn(req?.token))) return { ok: false, error: 'Not signed in' };
      setTimeout(() => { try { backend.close(); } catch (_) { /* ignore */ } app.relaunch(); app.exit(0); }, 400); return { ok: true };
    });
    // scheduled backup + Google Sheets sync: shortly after start, then every 30 minutes
    const runTick = () => backend.tick().catch((e) => logLine(path.join(dataDir, 'logs'), 'tick failed ' + (e.stack || e)));
    setTimeout(runTick, 10000); setInterval(runTick, 5 * 60 * 1000);

    Menu.setApplicationMenu(null);
    win = new BrowserWindow({
      width: 1440, height: 900, minWidth: 1100, minHeight: 680,
      backgroundColor: '#0B2A6F', show: false, title: 'Bismillah Traders POS',
      icon: path.join(__dirname, '..', 'build', 'icon.ico'),
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true, nodeIntegration: false, sandbox: true,
        devTools: !app.isPackaged, spellcheck: false,
      },
    });
    win.once('ready-to-show', () => { win.maximize(); if (!launchedForBackgroundSync) win.show(); });
    const iconPath = path.join(__dirname, '..', 'build', 'icon.png');
    try {
      const trayImage = nativeImage.createFromPath(iconPath);
      tray = new Tray(trayImage.isEmpty() ? nativeImage.createEmpty() : trayImage);
      tray.setToolTip('Bismillah Traders POS - background sync active');
      tray.setContextMenu(Menu.buildFromTemplate([
        { label: 'Open Bismillah Traders POS', click: () => { if (win) { win.show(); if (win.isMinimized()) win.restore(); win.focus(); } } },
        { label: 'Sync now', click: () => runTick() },
        { type: 'separator' },
        { label: 'Exit completely', click: () => { isQuitting = true; app.quit(); } },
      ]));
      tray.on('click', () => { if (win) { win.show(); if (win.isMinimized()) win.restore(); win.focus(); } });
    } catch (e) { logLine(path.join(dataDir, 'logs'), 'tray setup failed ' + (e.stack || e)); }
    win.on('close', (event) => {
      if (!isQuitting) { event.preventDefault(); win.hide(); }
    });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('app://')) { e.preventDefault(); if (/^https?:/.test(url)) shell.openExternal(url); } });
    win.loadURL('app://bt/index.html');
  });

  app.on('before-quit', () => {
    isQuitting = true;
    try { backend?.close(); } catch (e) { logLine(path.join(app.getPath('userData'), 'logs'), 'database close failed ' + e.message); }
    backend = null;
    try { tray?.destroy(); } catch (_) { /* ignore */ }
    tray = null;
  });
  app.on('window-all-closed', () => { /* stay alive in the system tray for background sync */ });
}
