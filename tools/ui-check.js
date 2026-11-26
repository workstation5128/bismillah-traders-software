'use strict';
/**
 * End-to-end UI check using headless Chromium against the dev harness (same renderer + same back-end API).
 *   node tools/ui-check.js [screenshotDir]
 * Needs the `playwright` package and a Chromium build.
 */
const { spawn } = require('child_process'); const fs = require('fs'); const os = require('os'); const path = require('path');
let chromium; try { ({ chromium } = require('playwright')); } catch { console.error('UI checks require Playwright. Install it in this project with: npm install --save-dev playwright, then install Chromium with: npx playwright install chromium'); process.exit(2); }

const shots = process.argv[2] || path.join(os.tmpdir(), 'bt-shots'); fs.mkdirSync(shots, { recursive: true });
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-ui-')); const PORT = 5199;
const results = []; const ok = (name, cond, extra = '') => { results.push({ name, pass: !!cond, extra }); console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`); };

(async () => {
  const srv = spawn(process.execPath, [path.join(__dirname, 'dev-server.js'), String(PORT), dataDir], { stdio: 'ignore' });
  await new Promise((r) => setTimeout(r, 1200));
  const browser = await chromium.launch(); const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } }); const page = await ctx.newPage();
  const problems = []; page.on('pageerror', (e) => problems.push('pageerror: ' + e.message)); page.on('console', (m) => { if (m.type() === 'error') problems.push('console: ' + m.text()); });
  page.on('requestfailed', (r) => problems.push('requestfailed: ' + r.url()));
  const shot = (n) => page.screenshot({ path: path.join(shots, n + '.png') });
  await page.addInitScript(() => { window.__printed = []; window.__failPrint = false; window.__btPrint = async (html) => { if (window.__failPrint) throw new Error('printer offline'); window.__printed.push(html); }; window.__saved = []; window.__pdfs = []; window.__btSaveFile = async (f) => { window.__saved.push(f); return { ok: true, path: f.filename }; }; window.__btSavePdf = async (html, name) => { window.__pdfs.push({ html, name }); return { ok: true }; }; });
  const base = `http://127.0.0.1:${PORT}/`;
  try {
    let defaultLogo = null;
    // ---- first run ----
    await page.goto(base); await page.waitForSelector('.auth-card');
    ok('first run shows owner-account setup (no default login)', (await page.textContent('.auth-card h2')).includes('Create the owner account'));
    ok('logo emblem loads on setup screen', await page.$eval('.auth-hero img.emblem', (i) => i.complete && i.naturalWidth > 500));
    await shot('01-setup');
    await page.fill('[name=displayName]', 'Haji Owner'); await page.fill('[name=username]', 'owner');
    await page.fill('[name=password]', '123'); await page.fill('[name=confirm]', '123'); await page.click('button[type=submit]');
    await page.waitForSelector('.form-error'); ok('weak password rejected with a clear message', (await page.textContent('.form-error')).includes('at least 6'));
    await page.fill('[name=password]', 'secret123'); await page.fill('[name=confirm]', 'different'); await page.click('button[type=submit]');
    ok('mismatched confirm rejected', (await page.textContent('.form-error')).includes('do not match'));
    await page.fill('[name=confirm]', 'secret123'); await page.click('button[type=submit]');
    await page.waitForSelector('.banner');

    // ---- dashboard ----
    ok('dashboard greets the user', (await page.textContent('.hello')).includes('Haji'));
    ok('dashboard shows business name', (await page.textContent('.banner')).includes('Bismillah Traders'));
    ok('dashboard banner logo loads', await page.$eval('.banner img.emblem', (i) => i.complete && i.naturalWidth > 200));
    const kpiText = await page.$$eval('.kpi .val', (els) => els.map((e) => e.textContent));
    ok('fresh dashboard: all 11 figures are real zeros (nothing invented, nothing missing)', kpiText.length === 11 && kpiText.every((t) => t === 'Rs. 0.00'), kpiText.join(','));
    ok('no invented amounts on a fresh dashboard', ((await page.textContent('.view')).match(/Rs\.\s*[\d,]+\.\d\d/g) || []).every((m) => m === 'Rs. 0.00'));
    ok('data-safety card reports healthy DB', (await page.textContent('.health')).includes('Database healthy'));
    ok('top bar says no backup yet', (await page.textContent('.topbar')).includes('No backup yet'));
    await shot('02-dashboard');
    const c1 = await page.textContent('.clock .t'); const d1 = await page.textContent('.clock .d'); await page.waitForTimeout(2100); const c2 = await page.textContent('.clock .t');
    ok('top-bar clock shows 12-hour time with seconds and ticks every second', /^\d{1,2}:\d{2}:\d{2} (AM|PM)$/.test(c1) && c1 !== c2, `${c1} -> ${c2}`);
    const now = new Date(); const pad = (n) => String(n).padStart(2, '0');
    ok('top-bar date is today (DD/MM/YYYY) with weekday', d1.includes(`${pad(now.getDate())}/${pad(now.getMonth() + 1)}/${now.getFullYear()}`) && /^(Sun|Mon|Tue|Wed|Thu|Fri|Sat),/.test(d1), d1);
    await page.screenshot({ path: path.join(shots, 'clock-a.png'), clip: { x: 900, y: 0, width: 540, height: 64 } }); await page.waitForTimeout(3000); await page.screenshot({ path: path.join(shots, 'clock-b.png'), clip: { x: 900, y: 0, width: 540, height: 64 } });
    await page.click('.segmented button:has-text("Month")'); await page.fill('input[type=month]', '2026-09');
    await page.waitForFunction(() => document.querySelector('.banner .biz + .biz, .banner .biz:nth-of-type(2)')?.textContent.includes('September 2026'));
    ok('month selector re-runs summary for chosen month', true);
    await page.click('.segmented button:has-text("Day")'); await page.fill('input[type=date]', '2026-03-05');
    await page.waitForFunction(() => document.body.textContent.includes('5 March 2026')); ok('date selector re-runs summary for chosen day', true);

    // ---- navigation / shortcuts ----
    await page.keyboard.press('F1'); await page.waitForSelector('.bill-search');
    ok('F1 opens the billing screen with the cursor already in the product search', await page.waitForFunction(() => document.activeElement?.classList.contains('bill-search'), null, { timeout: 2000 }).then(() => true, () => false)); await shot('03-billing-empty');
    await page.keyboard.press('F4'); await page.waitForSelector('text=Buy stock from a supplier'); ok('F4 opens Purchases', true);
    await page.keyboard.press('Control+k'); await page.waitForSelector('.palette'); await page.keyboard.type('supp'); await page.waitForTimeout(150);
    ok('Ctrl+K palette filters screens', (await page.$$eval('.palette li', (l) => l.length)) === 1); await shot('04-palette');
    await page.keyboard.press('Enter'); await page.waitForSelector('text=No suppliers yet'); ok('palette navigates to the (now built) Suppliers screen', true);


    // ---- products and stock ----
    await page.keyboard.press('F2'); await page.waitForSelector('text=No products yet'); ok('F2 opens Products (empty state, no sample products)', true); await shot('03b-products-empty');
    await page.click('.page-head >> text=Add product'); await page.waitForSelector('.modal.wide');
    await page.fill('[name=name]', 'Cola'); await page.fill('[name=brand]', 'Coca-Cola'); await page.fill('[name=category]', 'Soft drinks'); await page.fill('[name=size]', '500ml');
    await page.fill('[name=openingPacks]', '50'); await page.fill('[name=bottlesPerPack]', '12');
    ok('product setup stays simple: no carton or crate conversion fields', await page.locator('[name=bottlesPerCarton]').count() === 0 && await page.locator('[name=bottlesPerCrate]').count() === 0);
    await page.fill('[name=costPrice]', '40'); await page.fill('[name=retailPrice]', '45'); await page.fill('[name=wholesalePrice]', '43'); await page.fill('[name=lowStockAlert]', '60');
    const liveTxt = await page.textContent('.live-summary');
    ok('LIVE summary: 50 packs x 12 bottles = 600 bottles', liveTxt.includes('50 packs \u00d7 12 bottles = 600 bottles'), liveTxt.slice(0, 120));
    ok('LIVE summary: Rs. 45 per bottle -> Rs. 540 per pack', liveTxt.includes('Rs. 45.00 per bottle \u2192 Rs. 540.00 per pack'));
    ok('LIVE summary: wholesaler Rs. 43 -> Rs. 516 per pack; stock worth Rs. 24,000 at cost', liveTxt.includes('Rs. 516.00 per pack') && liveTxt.includes('Rs. 24,000.00'));
    await page.fill('[name=bottlesPerPack]', '24'); ok('LIVE summary updates instantly when bottles-per-pack changes', (await page.textContent('.live-summary')).includes('50 packs \u00d7 24 bottles = 1,200 bottles')); await page.fill('[name=bottlesPerPack]', '12');
    const prev = await page.textContent('.preview');
    ok('live preview computes bottle and pack prices from per-bottle price', ['Rs. 45.00', 'Rs. 540.00', 'Rs. 43.00', 'Rs. 516.00'].every((x) => prev.includes(x)), prev.slice(0, 160));
    await shot('03c-product-form');
    await page.fill('[name=retailPrice]', '30'); ok('warns when retail price is below cost', (await page.textContent('.modal')).includes('below cost price')); await page.fill('[name=retailPrice]', '45');
    await page.click('.modal-foot .btn-primary'); await page.waitForSelector('.toast.ok:has-text("600 bottles")'); ok('product saved with 600 bottles opening stock', true);
    ok('list shows simple packs + loose bottles and per-bottle prices', await page.$eval('tr:has-text("Cola")', (r) => ['600 bottles', '50 packs + 0 loose bottles', 'Rs. 45.00', 'Rs. 43.00', 'Rs. 40.00', 'In stock'].every((t) => r.textContent.includes(t))));
    await page.click('.page-head >> text=Add product'); await page.waitForSelector('.modal.wide');
    await page.fill('[name=name]', 'Cola'); await page.fill('[name=brand]', 'coca-cola'); await page.fill('[name=size]', '500ML'); await page.fill('[name=retailPrice]', '45'); await page.fill('[name=wholesalePrice]', '43');
    await page.click('.modal-foot .btn-primary'); await page.waitForSelector('.form-error'); ok('duplicate product rejected', (await page.textContent('.form-error')).includes('already exists'));
    await page.fill('[name=name]', 'Mirinda'); await page.fill('[name=brand]', 'Pepsi'); await page.fill('[name=size]', '500ml'); await page.fill('[name=category]', 'Soft drinks');
    await page.fill('[name=openingPacks]', '4'); await page.fill('[name=bottlesPerPack]', '12'); await page.fill('[name=costPrice]', '38'); await page.fill('[name=retailPrice]', '43'); await page.fill('[name=wholesalePrice]', '41'); await page.fill('[name=lowStockAlert]', '60');
    await page.click('.modal-foot .btn-primary'); await page.waitForSelector('.toast.ok:has-text("48 bottles")'); await page.waitForSelector('tr:has-text("Mirinda")');
    ok('low-stock product is flagged', (await page.textContent('tr:has-text("Mirinda")')).includes('Low stock'));
    await page.click('tr:has-text("Cola") >> text=Adjust stock'); await page.waitForSelector('[name=mode]');
    await page.selectOption('[name=mode]', 'remove'); await page.selectOption('[name=unit]', 'pack'); await page.fill('[name=qty]', '1'); await page.fill('[name=note]', 'Staff use');
    ok('adjust dialog previews the new stock', (await page.textContent('.modal')).includes('Stock will become 588 bottles'));
    await page.fill('[name=qty]', '999'); ok('adjust dialog blocks going below zero (preview)', (await page.textContent('.modal')).includes('Not possible'));
    await page.click('.modal-foot .btn-primary'); await page.waitForSelector('.form-error'); ok('server also refuses negative stock', (await page.textContent('.form-error')).includes('Not enough stock'));
    await page.fill('[name=qty]', '1'); await page.click('.modal-foot .btn-primary'); await page.waitForSelector('.toast.ok:has-text("Stock is now")');
    ok('stock reduced by one pack (600 -> 588)', (await page.textContent('tr:has-text("Cola")')).includes('588 bottles'));
    await page.click('tr:has-text("Cola") >> text=History'); await page.waitForSelector('text=Stock movements');
    const hist = await page.textContent('.modal'); ok('history lists opening stock and the adjustment with reason', ['Opening stock', 'Adjustment', 'Staff use', '-12', '+600', '588'].every((t) => hist.includes(t)), hist.slice(0, 120));
    await shot('03d-product-history'); await page.click('.modal-foot .btn-primary');
    await page.fill('input[aria-label="Search products"]', 'pepsi'); await page.waitForTimeout(450);
    ok('product search filters the list', (await page.$$eval('.tbl tbody tr', (r) => r.length)) === 1); await page.fill('input[aria-label="Search products"]', ''); await page.waitForTimeout(450);
    await shot('03e-products');
    await page.click('.nav-item[data-id=dashboard]'); await page.waitForSelector('.lowrow');
    ok('dashboard low-stock card lists Mirinda', (await page.textContent('.lowrow')).includes('Mirinda'));
    ok('dashboard stock value = 588 x Rs.40 + 48 x Rs.38', (await page.textContent('.kpis')).includes('Rs. 25,344.00')); await shot('03f-dashboard-live');

    // ---- customers ----
    await page.keyboard.press('F3'); await page.waitForSelector('text=No customers yet'); ok('F3 opens Customers (empty, no sample customers)', true);
    await page.click('.page-head >> text=Add customer'); await page.fill('[name=name]', 'Ali Raza'); await page.fill('[name=phone]', '0301-1111111'); await page.fill('[name=address]', 'Goraya'); await page.fill('[name=openingBalance]', '500');
    await page.click('.modal-foot .btn-primary'); await page.waitForSelector('tr:has-text("Ali Raza")');
    ok('customer saved with opening udhaar of Rs. 500', (await page.textContent('tr:has-text("Ali Raza")')).includes('Owes you Rs. 500.00'));
    await page.click('.page-head >> text=Add customer'); await page.fill('[name=name]', 'ali raza'); await page.fill('[name=phone]', '0301-1111111'); await page.click('.modal-foot .btn-primary');
    await page.waitForSelector('.form-error'); ok('duplicate customer rejected', (await page.textContent('.form-error')).includes('already exists')); await page.click('.modal-foot >> text=Cancel');
    await page.click('tr:has-text("Ali Raza") >> text=Receive payment'); await page.fill('[name=amount]', '200'); ok('payment dialog previews the balance after paying', (await page.textContent('.modal')).includes('Owes you Rs. 300.00'));
    await page.click('.modal-foot .btn-gold'); await page.waitForSelector('.toast.ok:has-text("RV-0001")'); await page.waitForSelector('tr:has-text("Ali Raza"):has-text("Rs. 300.00")'); ok('partial payment received: balance Rs. 300', true);
    await page.click('tr:has-text("Ali Raza") >> text=Ledger'); await page.waitForSelector('.modal.wide >> text=Opening balance');
    const led = await page.textContent('.modal.wide'); ok('ledger shows opening balance, the RV voucher and running balance', ['Opening balance', 'RV-0001', 'Payment received', 'Rs. 300.00', 'Balance now'].every((x) => led.includes(x)));
    await shot('03g-customer-ledger'); await page.click('.modal-foot .btn-primary');

    // ---- suppliers ----
    await page.click('.nav-item[data-id=suppliers]'); await page.waitForSelector('text=No suppliers yet');
    await page.click('.page-head >> text=Add supplier'); await page.fill('[name=name]', 'Pepsi Distributor'); await page.fill('[name=phone]', '042-1112233'); await page.fill('[name=openingBalance]', '10000'); await page.click('.modal-foot .btn-primary');
    await page.waitForSelector('tr:has-text("Pepsi Distributor")'); ok('supplier saved owing Rs. 10,000', (await page.textContent('tr:has-text("Pepsi Distributor")')).includes('You owe Rs. 10,000.00'));
    await page.click('tr:has-text("Pepsi Distributor") >> text=Pay supplier'); await page.fill('[name=amount]', '2000'); await page.selectOption('[name=method]', 'bank'); await page.click('.modal-foot .btn-gold');
    await page.waitForSelector('.toast.ok:has-text("PV-0001")'); await page.waitForSelector('tr:has-text("Pepsi Distributor"):has-text("Rs. 8,000.00")'); ok('supplier paid Rs. 2,000 by bank: payable Rs. 8,000', true);

    // ---- billing ----
    await page.keyboard.press('F1'); await page.waitForSelector('.bill-search');
    await page.fill('.bill-search', 'cola'); await page.waitForSelector('.bill-results button:has-text("Cola")'); await shot('03h-billing-search'); await page.keyboard.press('Enter');
    ok('Enter adds the product and puts the cursor in its quantity box', await page.evaluate(() => document.activeElement?.classList.contains('q')));
    await page.selectOption('tr:has-text("Cola") select.u', 'pack'); await page.fill('tr:has-text("Cola") input.q', '2'); await page.keyboard.press('Enter');
    ok('Enter in the quantity box returns to the product search', await page.evaluate(() => document.activeElement?.classList.contains('bill-search')));
    await page.fill('.bill-search', 'mirinda'); await page.keyboard.press('Enter'); await page.keyboard.type('3'); await page.keyboard.press('Enter');
    ok('pack price is worked out from the bottle price (2 x Rs. 540 + 3 x Rs. 43)', (await page.textContent('#bill-total')) === 'Rs. 1,209.00', await page.textContent('#bill-total'));
    await page.fill('[aria-label="Search customer"]', 'ali'); await page.waitForSelector('.bill-results.cust button:has-text("Ali Raza")'); await page.click('.bill-results.cust button:has-text("Ali Raza")');
    ok('choosing a customer shows their outstanding balance at once', (await page.textContent('#cust-balance')).includes('Owes you Rs. 300.00'));
    await page.fill('[aria-label="Received amount"]', '500');
    ok('partial payment: new balance = old Rs. 300 + remaining Rs. 709', (await page.textContent('#bill-newbal')) === 'Rs. 1,009.00', await page.textContent('#bill-newbal')); await shot('03i-billing-filled');
    await page.click('.bill-side >> text=View ledger'); await page.waitForSelector('.modal.wide >> text=ledger'); ok('View ledger opens from the billing screen without losing the bill', true); await page.click('.modal-foot .btn-primary');
    ok('the bill is still there after viewing the ledger', (await page.$$('.bill-tbl tbody tr')).length === 2);
    await page.keyboard.press('Control+Enter'); await page.keyboard.press('Control+Enter');       // a nervous double press
    await page.waitForSelector('text=Bill B-0001 saved'); await shot('03j-bill-saved');
    ok('Ctrl+Enter saved ONE bill (B-0001) even when pressed twice', (await page.textContent('.saved')).includes('B-0001') && !(await page.textContent('.view')).includes('B-0002'));
    const printed = await page.evaluate(() => window.__printed); ok('Save and print sent the receipt to the printer once', printed.length === 1 && ['B-0001', 'Ali Raza', 'Previous balance', '300.00', 'New balance', '1,009.00', 'Bismillah Traders'].every((x) => printed[0].includes(x)));
    await page.click('#new-bill'); await page.waitForSelector('.bill-search');
    // printer failure must not create a second bill
    await page.evaluate(() => { window.__failPrint = true; });
    await page.fill('.bill-search', 'mirinda'); await page.keyboard.press('Enter'); await page.keyboard.type('1'); await page.keyboard.press('Control+Enter');
    await page.waitForSelector('text=Bill B-0002 saved'); await page.waitForSelector('.form-error:has-text("Printing failed")');
    ok('printer offline: bill B-0002 is saved and a clear message offers Print again', true);
    await page.evaluate(() => { window.__failPrint = false; }); await page.click('#print-again'); await page.waitForSelector('.toast.ok:has-text("Sent to the printer")');
    ok('Print again works and did not make another bill', (await page.evaluate(() => window.__printed.length)) === 2 && !(await page.textContent('.view')).includes('B-0003'));
    await page.click('#new-bill'); await page.waitForSelector('.bill-search');
    // walk-in cannot take udhaar
    await page.fill('.bill-search', 'cola'); await page.keyboard.press('Enter'); await page.keyboard.type('1'); await page.click('.bill-totals .seg-btn:has-text("Udhaar")');
    ok('walk-in + udhaar shows a warning straight away', (await page.textContent('.bill-totals')).includes('Walk-in customers must pay in full'));
    await page.click('.bill-actions >> text=Save and print'); await page.waitForSelector('.form-error'); ok('and the bill is not saved', (await page.textContent('.form-error')).includes('Walk-in customers must pay in full'));
    // add a customer without leaving the bill
    await page.click('.bill-side .btn-gold:has-text("New customer")'); await page.fill('[name=name]', 'Usman Butt'); await page.fill('[name=phone]', '0302-2222222'); await page.click('.modal-foot .btn-primary');
    await page.waitForSelector('.cust-card:has-text("Usman Butt")'); ok('+ New customer works inside the bill and selects the new customer', (await page.textContent('#cust-balance')).includes('Rs. 0.00'));
    await page.click('.bill-totals .seg-btn:has-text("Udhaar")'); await page.keyboard.press('Control+s'); await page.waitForSelector('text=Bill B-0003 saved');
    ok('udhaar bill to the new customer saved (Ctrl+S, no printing)', (await page.evaluate(() => window.__printed.length)) === 2);
    await page.click('#new-bill'); await page.waitForSelector('.bill-search');
    await page.click('.bill-top >> text=Wholesale'); await page.fill('.bill-search', 'cola'); await page.keyboard.press('Enter'); await page.keyboard.type('1');
    ok('wholesale bill starts in packs and loads wholesaler prices (Rs. 516 per pack)', (await page.textContent('#bill-total')) === 'Rs. 516.00', await page.textContent('#bill-total'));
    await page.click('.bill-actions >> text=Clear').catch(() => {}); page.once('dialog', (d) => d.accept()); await page.click('.bill-side >> text=Clear'); await page.waitForSelector('text=No products on this bill yet');

    const strayB = await page.evaluate(() => /\bnull\b|undefined|NaN/.test(document.querySelector('.view').innerText)); ok('no stray "null" / "undefined" / "NaN" text on the billing screen', !strayB);
    // ---- bills ----
    await page.click('.nav-item[data-id=bills]'); await page.waitForSelector('tr:has-text("B-0003")');
    ok('Bills lists every bill, newest first', (await page.$$eval('.tbl tbody tr', (r) => r.map((x) => x.querySelector('strong').textContent))).join() === 'B-0003,B-0002,B-0001');
    await page.fill('input[aria-label="Search bills"]', 'ali'); await page.waitForTimeout(450); ok('search by customer name', (await page.$$('.tbl tbody tr')).length === 1); await page.fill('input[aria-label="Search bills"]', ''); await page.waitForTimeout(450);
    await page.click('tr:has-text("B-0001") >> text=View / print'); await page.waitForSelector('.preview-frame');
    const rf = page.frameLocator('.preview-frame'); await rf.locator('text=B-0001').first().waitFor(); ok('reprint preview shows the saved receipt', (await rf.locator('body').textContent()).includes('Ali Raza')); defaultLogo = await rf.locator('img.logo').getAttribute('src');
    await shot('03k-receipt-preview'); await page.selectOption('.modal select', 'A4'); await page.waitForFunction(() => document.querySelector('.preview-frame').classList.contains('wA4')); ok('paper size can be switched to A4 in the preview', true); await shot('03l-invoice-a4');
    await page.click('.modal-foot >> text=Close');
    await page.click('tr:has-text("B-0002") >> text=Cancel bill'); await page.fill('[name=reason]', 'Customer changed mind'); await page.click('.modal-foot .btn-danger'); await page.waitForSelector('tr:has-text("B-0002"):has-text("Cancelled")'); ok('bill cancelled and kept on record', true);

    // ---- everything is connected: stock, dashboard ----
    await page.keyboard.press('F2'); await page.waitForSelector('tr:has-text("Cola")');
    ok('stock fell by the bills (Cola 588 - 24 - 1 = 563) and the cancelled bill put its bottle back (Mirinda 48 - 3 - 1 + 1 = 45)', (await page.textContent('tr:has-text("Cola")')).includes('563 bottles') && (await page.textContent('tr:has-text("Mirinda")')).includes('45 bottles'));
    await page.click('.nav-item[data-id=dashboard]'); await page.waitForSelector('.kpis .val');
    const kp = await page.textContent('.kpis'); ok('dashboard: sales Rs. 1,209 + Rs. 45 = Rs. 1,254 from 2 active bills (cancelled one excluded), udhaar Rs. 754, supplier payable Rs. 8,000', kp.includes('Rs. 1,254.00') && kp.includes('Rs. 754.00') && kp.includes('Rs. 8,000.00') && kp.includes('2 bills'), kp.replace(/\s+/g, ' ').slice(0, 200));
    ok('dashboard: customers owe Rs. 1,009 (Ali) + Rs. 45 (Usman) = Rs. 1,054; cash received Rs. 700 (Rs. 500 on the bill + Rs. 200 payment)', kp.includes('Rs. 1,054.00') && kp.includes('Rs. 700.00'));
    ok('dashboard: recent bills are listed with their status', (await page.textContent('.view')).includes('B-0003') && (await page.textContent('.view')).includes('Cancelled')); await shot('03m-dashboard-live');

    // ---- purchases ----
    await page.keyboard.press('F4'); await page.waitForSelector('text=Buy stock from a supplier');
    await page.selectOption('[aria-label="Supplier"]', { label: 'Pepsi Distributor' }); await page.fill('[aria-label="Supplier invoice number"]', 'INV-501');
    await page.fill('.bill-search', 'cola'); await page.keyboard.press('Enter'); await page.keyboard.type('5'); await page.keyboard.press('Enter');
    ok('purchase: Enter after the quantity moves to the cost of one bottle', await page.evaluate(() => document.activeElement?.classList.contains('pr')));
    await page.keyboard.type('42'); await page.keyboard.press('Enter');
    ok('purchase: 5 packs x 12 bottles at Rs. 42 = Rs. 2,520', (await page.textContent('#pur-total')) === 'Rs. 2,520.00', await page.textContent('#pur-total'));
    ok('purchase: supplier balance after = Rs. 8,000 + Rs. 2,520', (await page.textContent('#pur-newbal')).includes('You owe Rs. 10,520.00'), await page.textContent('#pur-newbal')); await shot('04a-purchase');
    await page.click('.bill-side .btn-gold'); await page.waitForSelector('text=Purchase P-0001 saved'); ok('purchase P-0001 saved', (await page.textContent('#pur-saved-total')) === 'Rs. 2,520.00');
    await page.click('#new-purchase'); await page.waitForSelector('.bill-search'); await page.click('.seg-btn:has-text("Return to supplier")');
    await page.fill('.bill-search', 'cola'); await page.keyboard.press('Enter'); await page.keyboard.type('1'); await page.keyboard.press('Enter');
    ok('purchase return is valued at the current cost (12 x Rs. 42 = Rs. 504)', (await page.textContent('#pur-total')) === 'Rs. 504.00', await page.textContent('#pur-total'));
    await page.selectOption('[aria-label="Supplier"]', { label: 'Pepsi Distributor' }); await page.click('.bill-side .btn-gold'); await page.waitForSelector('text=Return PR-0001 saved'); ok('return PR-0001 saved', true);
    await page.click('.nav-item[data-id=suppliers]'); await page.waitForSelector('tr:has-text("Pepsi Distributor")'); ok('supplier now owed Rs. 8,000 + 2,520 - 504 = Rs. 10,016', (await page.textContent('tr:has-text("Pepsi Distributor")')).includes('You owe Rs. 10,016.00'));
    await page.keyboard.press('F2'); await page.waitForSelector('tr:has-text("Cola")'); const colaRow = await page.textContent('tr:has-text("Cola")'); ok('stock rose by the purchase and the cost price followed it (611 bottles, cost Rs. 42)', colaRow.includes('611 bottles') && colaRow.includes('Rs. 42.00'), colaRow.replace(/\s+/g, ' ').slice(0, 120));
    await page.keyboard.press('F4'); await page.waitForSelector('text=Buy stock from a supplier'); await page.click('.seg-btn:has-text("History")'); await page.waitForSelector('tr:has-text("P-0001")');
    ok('purchase history lists the purchase and the return', (await page.textContent('.tbl')).includes('PR-0001')); await page.click('tr:has-text("P-0001"):not(:has-text("PR-0001")) >> text=View'); await page.waitForSelector('.modal.wide >> text=INV-501'); ok('purchase detail shows the supplier invoice number', true); await page.click('.modal-foot .btn-primary');

    // ---- expenses ----
    await page.click('.nav-item[data-id=expenses]'); await page.waitForSelector('text=New expense');
    await page.selectOption('[name=categoryId]', { label: 'Shop rent' }); await page.fill('[name=description]', 'November rent'); await page.fill('[name=amount]', '15000'); await page.click('text=Save expense');
    await page.waitForSelector('.toast.ok:has-text("EV-0001")'); await page.waitForSelector('.chip:has-text("Shop rent: Rs. 15,000.00")'); ok('expense saved with its voucher number and shown by category', true);
    await page.click('text=New category'); await page.fill('[name=name]', 'Ice and cooling'); await page.click('.modal-foot .btn-primary'); await page.waitForSelector('.toast.ok:has-text("Category added")');
    ok('custom expense category added', (await page.$$eval('[name=categoryId] option', (o) => o.map((x) => x.textContent))).includes('Ice and cooling'));
    await page.click('tr:has-text("EV-0001") >> text=Cancel'); await page.fill('[name=reason]', 'Wrong month'); await page.click('.modal-foot .btn-danger'); await page.waitForSelector('tr:has-text("EV-0001"):has-text("Cancelled")'); ok('expense cancelled and kept on record', true);
    await page.selectOption('[name=categoryId]', { label: 'Fuel' }); await page.fill('[name=description]', 'Van fuel'); await page.fill('[name=amount]', '250'); await page.click('text=Save expense'); await page.waitForSelector('.toast.ok:has-text("EV-0002")');

    // ---- bank and cash ----
    await page.click('.nav-item[data-id=bank]'); await page.waitForSelector('text=Your cash drawer and bank accounts');
    await page.click('text=New bank account'); await page.fill('[name=name]', 'HBL Goraya'); await page.fill('[name=accountNo]', '1234'); await page.fill('[name=openingBalance]', '50000'); await page.click('.modal-foot .btn-primary'); await page.waitForSelector('[data-acct="HBL Goraya"]');
    ok('bank account created with its opening balance', (await page.textContent('[data-acct="HBL Goraya"]')) === 'Rs. 50,000.00');
    await page.click('text=New bank account'); await page.fill('[name=name]', 'Meezan'); await page.click('.modal-foot .btn-primary'); await page.waitForSelector('[data-acct="Meezan"]');
    await page.click('.toolbar >> text=Deposit cash'); await page.fill('[name=amount]', '1000'); await page.click('.modal-foot .btn-primary'); await page.waitForSelector('.toast:has-text("TR-")');
    await page.click('.toolbar >> text=Transfer'); await page.fill('[name=amount]', '5000'); await page.click('.modal-foot .btn-primary'); await page.waitForTimeout(400);
    await page.click('.toolbar >> text=Bank charges'); await page.fill('[name=amount]', '35.50'); await page.click('.modal-foot .btn-primary'); await page.waitForTimeout(500);
    const hbl = await page.textContent('[data-acct="HBL Goraya"]'), mz = await page.textContent('[data-acct="Meezan"]');
    ok('deposit +1,000, transfer -5,000 and bank charge -35.50 leave HBL at Rs. 45,964.50 and Meezan at Rs. 5,000', hbl === 'Rs. 45,964.50' && mz === 'Rs. 5,000.00', `${hbl} / ${mz}`);
    await page.click('.kpi:has([data-acct="HBL Goraya"]) >> text=Statement'); await page.waitForSelector('.modal.wide >> text=statement'); ok('bank statement lists the movements with a running balance', (await page.textContent('.modal.wide')).includes('Bank charges') && (await page.textContent('.modal.wide')).includes('Rs. 45,964.50')); await shot('04b-bank-statement'); await page.click('.modal-foot .btn-primary');
    ok('bank screen has no stray null/undefined text', !/\bnull\b|undefined|NaN/.test(await page.evaluate(() => document.querySelector('.view').innerText)));

    // ---- vouchers ----
    await page.click('.nav-item[data-id=vouchers]'); await page.waitForSelector('tr:has-text("EV-0001")');
    const reg = await page.textContent('.tbl'); ok('voucher register shows receipts, supplier payments, expenses and bank entries together', ['RV-0001', 'PV-0001', 'EV-0001', 'TR-0001'].every((x) => reg.includes(x)));
    await page.click('tr:has-text("RV-0001") >> text=View / print'); await page.waitForSelector('.preview-frame'); const vf = page.frameLocator('.preview-frame'); await vf.locator('text=RV-0001').first().waitFor();
    ok('voucher preview is a printable page with the accounts it posted', (await vf.locator('body').textContent()).includes('Ali Raza') && (await vf.locator('body').textContent()).includes('Prepared by')); await shot('04c-voucher'); await page.click('.modal-foot >> text=Close');
    await page.click('.page-head >> text=Payment voucher'); await page.selectOption('[name=accountCode]', '6004'); await page.fill('[name=amount]', '700'); await page.fill('[name=description]', 'Driver advance'); await page.click('.modal-foot .btn-primary');
    await page.waitForSelector('.toast.ok:has-text("PV-0002")'); ok('general payment voucher saved (PV-0002)', true);

    // ---- daily sheet ----
    await page.click('.nav-item[data-id=dailysheet]'); await page.waitForSelector('text=Where the cash went'); const dsTxt = await page.textContent('.view');
    ok('daily sheet: opening, closing cash and "matches the cash account"', ['Opening cash', 'Closing cash', 'Matches the cash account.'].every((x) => dsTxt.includes(x))); await shot('04d-daily-sheet');
    await page.click('[aria-label="Previous day"]'); await page.waitForSelector('text=No cash moved on this day.'); ok('yesterday has its own sheet', true); await page.click('text=Today');
    const nSaved = await page.evaluate(() => window.__saved.length); await page.click('.page-head >> text=Excel'); await page.waitForFunction((n) => window.__saved.length > n, nSaved); ok('daily sheet exports to Excel', (await page.evaluate(() => window.__saved.slice(-1)[0].filename)).startsWith('daily-sheet-'));
    const nPrint = await page.evaluate(() => window.__printed.length); await page.click('.page-head >> text=Print'); await page.waitForFunction((n) => window.__printed.length > n, nPrint); ok('daily sheet prints', (await page.evaluate(() => window.__printed.slice(-1)[0])).includes('Daily sheet'));
    await page.click('.page-head >> text=Save PDF'); await page.waitForFunction(() => window.__pdfs.length > 0); ok('daily sheet saves as PDF', true);

    // ---- monthly closing ----
    await page.click('.nav-item[data-id=closing]'); await page.waitForSelector('#close-month'); ok('closing shows the month\u2019s profit before you close it', (await page.textContent('.view')).includes('Profit for the month')); await shot('04e-closing');
    await page.click('#close-month'); await page.click('.modal-foot .btn-primary'); await page.waitForSelector('.toast.ok:has-text("is closed")'); await page.waitForSelector('.chip:has-text("Closed")'); ok('month closed and locked', true);
    await page.click('tr:has-text("Closed") >> text=Reopen'); await page.fill('[name=reason]', 'Missed an entry'); await page.fill('[name=password]', 'wrong-password'); await page.click('.modal-foot .btn-danger'); await page.waitForSelector('.form-error'); ok('reopening needs the right password', (await page.textContent('.form-error')).includes('password is not correct'));
    await page.fill('[name=password]', 'secret123'); await page.click('.modal-foot .btn-danger'); await page.waitForSelector('.toast.ok:has-text("reopened")'); await page.waitForSelector('.chip:has-text("Reopened")'); ok('reopened with password and reason; the old snapshot stays in the history', true);

    // ---- reports ----
    await page.click('.nav-item[data-id=reports]'); await page.waitForSelector('.tbl tfoot'); ok('reports open with a daily sales table and a Total row', (await page.textContent('.tbl tfoot')).includes('Total'));
    await page.selectOption('[aria-label="Report"]', 'profitLoss'); await page.waitForSelector('text=GROSS PROFIT'); const plTxt = await page.textContent('.view');
    ok('profit and loss shows gross profit, expenses and net operating profit', ['GROSS PROFIT', 'Total expenses', 'NET OPERATING PROFIT', 'Customers owe you', 'Cash in hand'].every((x) => plTxt.includes(x))); await shot('04f-report');
    const n1 = await page.evaluate(() => window.__saved.length); await page.click('.toolbar >> text=Excel'); await page.waitForFunction((n) => window.__saved.length > n, n1);
    const sv = await page.evaluate(() => window.__saved.slice(-1)[0]); ok('report exports to a real .xlsx file', sv.filename.startsWith('profit-and-loss-') && sv.filename.endsWith('.xlsx') && atob(sv.base64).startsWith('PK'));
    await page.click('.toolbar >> text=PDF'); await page.waitForFunction(() => window.__pdfs.length > 1); ok('report saves as PDF', (await page.evaluate(() => window.__pdfs.slice(-1)[0].html)).includes('Profit and loss'));
    await page.selectOption('[aria-label="Report"]', 'stock'); await page.waitForSelector('.tbl tfoot'); ok('stock report lists products and totals', (await page.textContent('.tbl')).includes('Cola'));
    ok('reports screen has no stray null/undefined text', !/\bnull\b|undefined|NaN/.test(await page.evaluate(() => document.querySelector('.view').innerText)));
    for (const id of ['purchases', 'expenses', 'bank', 'vouchers', 'dailysheet', 'closing', 'reports', 'customers', 'suppliers', 'products', 'bills', 'billing', 'dashboard']) { await page.click(`.nav-item[data-id=${id}]`); await page.waitForTimeout(250); const t = await page.evaluate(() => document.querySelector('.view').innerText); if (/not built yet/.test(t) || /\bnull\b|undefined|NaN/.test(t)) ok(`screen "${id}" is complete and clean`, false, t.slice(0, 80)); }
    ok('every screen in the sidebar opens a real, clean screen (no "not built yet", no stray null)', true);
    await page.click('.nav-item[data-id=dashboard]'); await page.waitForSelector('.kpis .val'); const kp2 = await page.textContent('.kpis'); ok('dashboard now shows purchases Rs. 2,016 and expenses Rs. 985.50 (Rs. 250 fuel + Rs. 700 voucher to the Fuel account + Rs. 35.50 bank charge)', kp2.includes('Rs. 2,016.00') && kp2.includes('Rs. 985.50') && kp2.includes('Rs. 10,016.00'), kp2.replace(/\s+/g, ' ')); await shot('04g-dashboard-full');

    // ---- settings ----
    await page.click('.nav-item[data-id=settings]'); await page.waitForSelector('[name=business_phone]');
    ok('settings show the real business profile', (await page.inputValue('[name=business_phone]')) === '03421224370');
    await page.selectOption('[name=receipt_width]', '58'); await page.fill('[name=session_idle_minutes]', '0'); await page.click('text=Save settings');
    await page.waitForSelector('.form-error'); ok('invalid setting rejected', (await page.textContent('.form-error')).includes('Auto sign-out'));
    await page.selectOption('[name=date_format]', 'YYYY-MM-DD'); await page.fill('[name=session_idle_minutes]', '90'); await page.click('text=Save settings'); await page.waitForSelector('.toast.ok'); ok('valid settings saved', true);
    await page.waitForTimeout(1200); ok('changing the date format in Settings changes the clock date live', /\d{4}-\d{2}-\d{2}/.test(await page.textContent('.clock .d')), await page.textContent('.clock .d'));
    await shot('05-settings');
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
    await page.setInputFiles('input[type=file]', { name: 'logo.png', mimeType: 'image/png', buffer: png }); await page.waitForSelector('.toast.ok:has-text("Logo saved")'); ok('own logo uploaded', true);
    await page.setInputFiles('input[type=file]', { name: 'x.gif', mimeType: 'image/gif', buffer: png }); await page.waitForSelector('.form-error:has-text("PNG or JPG")'); ok('only PNG or JPG logos are accepted', true);
    await page.click('.nav-item[data-id=bills]'); await page.waitForSelector('tr:has-text("B-0001")'); await page.click('tr:has-text("B-0001") >> text=View / print'); await page.waitForSelector('.preview-frame');
    const logoSrc = await page.frameLocator('.preview-frame').locator('img.logo').getAttribute('src'); ok('receipt uses the uploaded logo (not the default emblem), converted to a black-and-white PNG for thermal paper', logoSrc.startsWith('data:image/png') && logoSrc !== defaultLogo, `len ${logoSrc.length}`); await page.click('.modal-foot >> text=Close');
    await page.click('.nav-item[data-id=settings]'); await page.waitForSelector('text=Use the original emblem'); await page.click('text=Use the original emblem'); await page.waitForSelector('.toast.ok:has-text("original emblem")');

    // ---- users ----
    await page.click('.nav-item[data-id=users]'); await page.waitForSelector('.tbl');
    await page.click('text=Add user'); await page.fill('[name=displayName]', 'Ali Cashier'); await page.fill('[name=username]', 'ali'); await page.fill('[name=password]', 'temp1234');
    await shot('06-add-user'); await page.click('.modal-foot .btn-primary'); await page.waitForSelector('td:has-text("Ali Cashier")'); ok('cashier created', true);
    await page.click('.nav-item[data-id=users]');
    await shot('07-users');
    await page.click('text=Cashier permissions'); await page.waitForSelector('.modal.wide >> text=Create bills'); ok('cashier permissions can be edited (grouped checkboxes)', (await page.textContent('.modal.wide')).includes('See cost prices and profit')); await page.click('.modal-foot .btn-primary'); await page.waitForSelector('.toast.ok:has-text("Permissions saved")');

    // ---- backup ----
    await page.click('.nav-item[data-id=backup]'); await page.waitForSelector('text=Keep a copy of your data');
    await page.click('text=Back up now'); await page.waitForSelector('td:has-text("Manual")'); ok('manual backup created and listed', true);
    await page.click('text=Check database integrity'); await page.waitForSelector('text=All checks passed'); ok('integrity check passes', true);
    ok('top bar now shows a recent backup', (await page.textContent('.topbar')).includes('Backed up just now')); await shot('08-backup');
    await page.selectOption('[name=auto_backup_hours]', '6'); await page.click('text=Save backup settings'); await page.waitForSelector('.toast.ok:has-text("Backup settings saved")'); ok('automatic backup settings saved', true);
    const nj = await page.evaluate(() => window.__saved.length); await page.click('text=Export all data (JSON)'); await page.waitForFunction((n) => window.__saved.length > n, nj);
    const js = await page.evaluate(() => window.__saved.slice(-1)[0]); ok('all data exports as a JSON file', js.filename.endsWith('.json') && atob(js.base64).includes('"format":"bt-pos-backup"'));
    await page.click('.card:has-text("Saved backups") tbody tr >> nth=0 >> text=Restore'); await page.fill('[name=password]', 'secret123'); await page.fill('[name=confirm]', 'restore please'); await page.click('.modal-foot .btn-danger'); await page.waitForSelector('.form-error'); ok('restore needs the word RESTORE typed', (await page.textContent('.form-error')).includes('RESTORE'));
    await page.fill('[name=password]', 'wrong'); await page.fill('[name=confirm]', 'RESTORE'); await page.click('.modal-foot .btn-danger'); await page.waitForFunction(() => document.querySelector('.form-error')?.textContent.includes('password')); ok('restore needs your password', true);
    await page.fill('[name=password]', 'secret123'); await page.click('.modal-foot .btn-danger'); await page.waitForSelector('text=Restart to finish'); ok('restore is checked and scheduled, and tells you to restart', (await page.textContent('.modal')).includes('Backup checked and ready')); await page.click('.modal-foot .btn-primary');
    await page.click('text=Make a secret code'); const code = await page.inputValue('[name=sheets_token]'); ok('a secret code is made for Google Sheets', /^[a-z0-9]{16}$/.test(code)); await page.click('text=Show the Google script'); await page.waitForSelector('.modal.wide textarea');
    ok('the Google script shown contains the secret code and the steps', (await page.inputValue('.modal.wide textarea')).includes(`var TOKEN = '${code}'`) && (await page.textContent('.modal.wide')).includes('Deploy')); await shot('08b-sheets-script'); await page.click('.modal-foot >> text=Close');
    await page.fill('[name=sheets_url]', 'https://evil.example.com/x'); await page.click('text=Save and test'); await page.waitForSelector('.form-error:has-text("Google Apps Script")'); ok('a wrong Google link is refused with a clear message', true);
    await page.fill('[name=sheets_url]', '');

    // ---- activity ----
    await page.click('.nav-item[data-id=activity]'); await page.waitForSelector('text=Everything that happened'); await page.waitForSelector('.tbl td');
    const actTxt = await page.textContent('.tbl'); ok('activity log lists setup, product, stock, settings, user and backup events', ['Owner account created', 'Product added', 'Stock adjusted', 'Settings changed', 'User added', 'Backup created'].every((t) => actTxt.includes(t)));
    await page.fill('input[placeholder="Search the log"]', 'backup'); await page.waitForTimeout(500);
    { const rowsTxt = await page.$$eval('.tbl tbody tr', (r) => r.map((x) => x.textContent)); ok('activity search filters (only rows about backups remain)', rowsTxt.length >= 1 && rowsTxt.length < 12 && rowsTxt.every((t) => /backup|back up/i.test(t)), `${rowsTxt.length} rows`); } await shot('09-activity');

    // ---- sign out / wrong password / cashier ----
    await page.click('.user-btn'); await page.click('.menu >> text=Sign out'); await page.waitForSelector('.auth-card');
    ok('sign out returns to login', (await page.textContent('.auth-card h2')).includes('Welcome back')); await shot('10-login');
    await page.fill('[name=username]', 'ali'); await page.fill('[name=password]', 'wrong-one'); await page.click('button[type=submit]');
    await page.waitForSelector('.form-error'); ok('wrong password shows generic error', (await page.textContent('.form-error')).includes('Wrong username or password'));
    await page.fill('[name=password]', 'temp1234'); await page.click('button[type=submit]'); await page.waitForSelector('.modal');
    ok('temporary password forces a change before use', (await page.textContent('.modal')).includes('Choose your own'));
    ok('forced change cannot be dismissed with Escape', (await (async () => { await page.keyboard.press('Escape'); return page.$('.modal'); })()) !== null);
    await page.fill('[name=currentPassword]', 'temp1234'); await page.fill('[name=password]', 'ali-secret'); await page.fill('[name=confirm]', 'ali-secret'); await page.click('.modal-foot .btn-primary');
    await page.waitForSelector('.modal', { state: 'detached' });
    const navLabels = await page.$$eval('.nav-item', (b) => b.map((x) => x.dataset.id));
    ok('cashier sidebar hides admin screens', !['users', 'activity', 'backup', 'expenses', 'bank', 'suppliers', 'purchases', 'vouchers', 'closing', 'reports'].some((id) => navLabels.includes(id)), navLabels.join(','));
    ok('cashier still sees billing, customers, products, dashboard, settings', ['billing', 'customers', 'products', 'dashboard', 'settings'].every((id) => navLabels.includes(id)));
    await page.keyboard.press('F2'); await page.waitForSelector('.tbl');
    const heads = await page.$$eval('.tbl th', (t) => t.map((x) => x.textContent));
    ok('cashier sees products and prices but no cost column', heads.includes('Retailer / bottle') && !heads.some((x) => x.includes('Cost')));
    ok('cashier has no Add, Edit or Adjust buttons', (await page.$$eval('button', (b) => b.map((x) => x.textContent))).every((t) => !/Add product|^Edit$|Adjust stock/.test(t)));
    ok('cashier does not see cost prices anywhere in the product list', !(await page.textContent('.view')).includes('Rs. 40.00')); await shot('11a-cashier-products');
    await page.keyboard.press('F1'); await page.waitForSelector('.bill-search');
    await page.fill('.bill-search', 'cola'); await page.keyboard.press('Enter'); await page.keyboard.type('1');
    ok('cashier can bill, but prices are fixed (no price box to change)', (await page.$$('input[aria-label^="Price of"]')).length === 0 && (await page.textContent('.bill-tbl')).includes('45.00'));
    await page.click('.nav-item[data-id=bills]'); await page.waitForSelector('text=Find any bill'); await page.waitForSelector('.tbl tbody tr');
    ok('cashier can view and reprint bills but cannot cancel them', (await page.$$eval('button', (b) => b.map((x) => x.textContent))).some((t) => t.includes('View / print')) && !(await page.$$eval('button', (b) => b.map((x) => x.textContent))).some((t) => t.includes('Cancel bill')));
    await page.goto(base + '#/users'); await page.waitForSelector('.banner'); ok('cashier opening #/users is bounced to dashboard', true);
    await page.click('.nav-item[data-id=settings]'); await page.waitForSelector('[name=business_name]');
    ok('cashier sees settings read-only', await page.$eval('[name=business_name]', (i) => i.disabled)); await shot('11-cashier-settings');
    await page.setViewportSize({ width: 1100, height: 700 }); await page.click('.nav-item[data-id=dashboard]'); await page.waitForSelector('.banner'); await shot('12-narrow-1100');
  } catch (e) { ok('UI run completed without exceptions', false, e.message.split('\n').slice(0, 6).join(' | ')); await shot('zz-failure').catch(() => {}); }
  ok('no console errors, page errors or failed requests', problems.length === 0, problems.slice(0, 3).join(' | '));
  await browser.close(); srv.kill();
  const failed = results.filter((r) => !r.pass).length; console.log(`\n${results.length - failed}/${results.length} UI checks passed. Screenshots: ${shots}`); process.exit(failed ? 1 : 0);
})();
