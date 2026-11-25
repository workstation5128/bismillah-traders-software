import { h, openModal, toast, icon, fmtDateTime } from './ui.js';
import { api } from './api.js';
import { buildReceiptHtml, buildStatementHtml, buildVoucherHtml, buildReportHtml } from './receipt.js';
import { printHtml, logoDataUri, monoLogo } from './print.js';
import { state } from './shell.js';

const bizOf = (s) => ({ name: s.business_name, tagline: s.business_tagline, address: s.business_address, phone: s.business_phone });

/** The owner's own uploaded logo, converted for the paper size; null if none was uploaded. */
let ownCache = null;
export const forgetOwnLogo = () => { ownCache = null; };
async function ownLogo(width) {
  if (state.settings.has_logo !== '1') return null;
  try { if (!ownCache) ownCache = (await api('settings.logo')).logo; if (!ownCache) return null; return width === 'A4' ? ownCache : await monoLogo(ownCache, width === '58' ? 300 : 420); } catch (_) { return null; }
}
export async function receiptHtml(sale, width) {
  const s = state.settings; const w = width || s.receipt_width || '80';
  const logoFile = w === 'A4' ? 'logo-emblem-md.png' : (w === '58' ? 'logo-receipt-58.png' : 'logo-receipt-80.png');
  const logo = s.receipt_show_logo === '0' ? null : await ownLogo(w) ?? await logoDataUri(logoFile).catch(() => null);
  return buildReceiptHtml({ sale, business: bizOf(s), width: w, logo, footer: s.receipt_footer, dateFormat: s.date_format });
}
export async function statementHtml(args) {
  const s = state.settings; const logo = (await ownLogo('A4')) ?? await logoDataUri('logo-emblem-md.png').catch(() => null);
  return buildStatementHtml({ ...args, business: bizOf(s), logo, dateFormat: s.date_format });
}

/** Print a saved bill. Never creates or changes a bill, so a failed print can simply be tried again. */
export async function printSale(sale, width) {
  const s = state.settings;
  await printHtml(await receiptHtml(sale, width), { silent: s.silent_print === '1', printerName: s.printer_name });
}

/** Print preview + reprint for any saved bill. */
export async function showReceipt(saleOrId, { title } = {}) {
  const sale = typeof saleOrId === 'object' ? saleOrId : await api('sales.get', { id: saleOrId });
  let width = state.settings.receipt_width || '80';
  const frame = h('iframe', { class: 'preview-frame', title: 'Receipt preview' });
  frame.addEventListener('load', () => { try { frame.style.height = `${frame.contentDocument.documentElement.scrollHeight + 12}px`; } catch (_) { /* keep default height */ } });
  const sizeSel = h('select', { class: 'select', 'aria-label': 'Paper size', style: 'width:auto' },
    [['58', '58 mm thermal'], ['80', '80 mm thermal'], ['A4', 'A4 invoice']].map(([v, t]) => h('option', { value: v, selected: v === width }, t)));
  const paint = async () => { frame.srcdoc = await receiptHtml(sale, width); frame.className = `preview-frame w${width === 'A4' ? 'A4' : width}`; };
  sizeSel.onchange = () => { width = sizeSel.value; paint(); };
  const body = h('div', null, h('div', { style: 'display:flex;gap:10px;align-items:center;margin-bottom:10px' }, h('span', { class: 'muted' }, 'Paper size'), sizeSel,
    sale.status === 'cancelled' ? h('span', { class: 'chip bad' }, 'Cancelled bill') : null), h('div', { class: 'preview-wrap' }, frame));
  await paint();
  openModal({ title: title || `Bill ${sale.invoiceNo}`, className: 'wide', body, actions: [{ label: 'Close', value: false },
    { label: 'Print', kind: 'gold', closes: false, onClick: async () => {
      try { await printSale(sale, width); toast('Sent to the printer.', 'ok'); } catch (e) { toast(`Printing failed: ${e.message}. The bill is safe; try again.`, 'bad'); }
      return false;
    } }] });
}

export async function voucherHtml(voucher, title) { const s = state.settings; const logo = (await ownLogo('A4')) ?? await logoDataUri('logo-emblem-md.png').catch(() => null); return buildVoucherHtml({ voucher, title, business: bizOf(s), logo, dateFormat: s.date_format }); }
export async function reportHtml(table, { landscape } = {}) { const s = state.settings; const logo = (await ownLogo('A4')) ?? await logoDataUri('logo-emblem-md.png').catch(() => null);
  return buildReportHtml({ table, business: bizOf(s), logo, landscape: landscape ?? table.columns.length > 6, printedAt: fmtDateTime(new Date(), s.date_format) }); }
