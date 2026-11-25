// Builds printable HTML for bills (58 mm / 80 mm thermal, A4) and customer/supplier statements.
// Pure functions (no DOM) so they can be tested. Every piece of text is escaped.
import { fmtNum, fmtRs } from './format.js';
import { fmtDate, fmtTime, fmtDateTime } from './datetime.js';
import { unitLabel } from './units.js';

export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const METHOD = { cash: 'Cash', bank: 'Bank transfer', other: 'Other', credit: 'Credit (udhaar)' };
const qtyText = (i) => `${i.unitQty} ${i.unit === 'piece' ? unitLabel('piece', i.unitQty) : unitLabel(i.unit, i.unitQty)}${i.unit === 'piece' ? '' : ` (${i.bottles} btl)`}`;

function doc({ title, css, body, page }) {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>
@page { size: ${page}; margin: 0; }
* { box-sizing: border-box; } html, body { margin: 0; padding: 0; background: #fff; color: #000; }
body { font-family: "Segoe UI", Arial, sans-serif; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
${css}</style></head><body>${body}</body></html>`;
}

// ---------------- thermal receipt (58 / 80 mm) ----------------
function thermal(sale, biz, width, { logo, footer, dateFormat }) {
  const w = width === '58' ? 48 : 72;                       // printable width in mm
  const fs = width === '58' ? 11 : 12.5;
  const row = (l, r, cls = '') => `<div class="r ${cls}"><span>${esc(l)}</span><span>${esc(r)}</span></div>`;
  const cust = sale.customer;
  const items = sale.items.map((i) => `<div class="it"><div class="nm">${esc(i.name)}</div>
      <div class="r"><span>${esc(qtyText(i))} x ${esc(fmtNum(i.unitPrice))}</span><span class="b">${esc(fmtNum(i.lineTotal))}</span></div></div>`).join('');
  const css = `body { width:${w}mm; padding:2mm 1mm 4mm; font-size:${fs}px; line-height:1.35; font-weight:600; }
.c { text-align:center; } .logo { display:block; margin:0 auto 2mm; max-width:${w - 6}mm; height:auto; }
.biz { font-size:${fs + 3}px; font-weight:800; } .small { font-size:${fs - 1}px; font-weight:500; }
.hr { border-top:1px dashed #000; margin:2mm 0; } .hr2 { border-top:2px solid #000; margin:2mm 0; }
.r { display:flex; justify-content:space-between; gap:4px; } .b { font-weight:800; }
.it { margin-bottom:1.5mm; } .nm { font-weight:800; word-break:break-word; }
.tot { font-size:${fs + 3}px; font-weight:800; } .stamp { text-align:center; font-weight:800; border:2px solid #000; padding:1mm; margin:2mm 0; font-size:${fs + 2}px; }`;
  const body = `<div class="c">${logo ? `<img class="logo" src="${esc(logo)}" alt="">` : ''}
    <div class="biz">${esc(biz.name)}</div><div class="small">${esc(biz.tagline || '')}</div>
    <div class="small">${esc(biz.address)}</div><div class="small">Tel: ${esc(biz.phone)}</div></div>
  <div class="hr2"></div>
  ${sale.status === 'cancelled' ? '<div class="stamp">CANCELLED</div>' : ''}
  ${row('Invoice', sale.invoiceNo, 'b')}${row('Date', fmtDate(sale.timestamp, dateFormat))}${row('Time', fmtTime(sale.timestamp))}
  ${row('Type', sale.billType === 'wholesale' ? 'Wholesale' : 'Retail')}
  ${row('Customer', cust.isWalkIn ? 'Walk-in' : cust.name)}${!cust.isWalkIn && cust.phone ? row('Phone', cust.phone) : ''}
  <div class="hr"></div>${items}<div class="hr"></div>
  ${row('Sub total', fmtNum(sale.subtotal))}${sale.discount ? row('Discount', '- ' + fmtNum(sale.discount)) : ''}
  <div class="r tot"><span>TOTAL</span><span>Rs. ${esc(fmtNum(sale.total))}</span></div>
  ${row(`Paid (${METHOD[sale.paymentMethod] || sale.paymentMethod})`, fmtNum(sale.paid))}${sale.remaining ? row('Remaining', fmtNum(sale.remaining), 'b') : ''}
  ${cust.isWalkIn ? '' : `<div class="hr"></div>${row('Previous balance', fmtNum(sale.prevBalance))}${row('New balance', fmtNum(sale.newBalance), 'b')}`}
  <div class="hr2"></div><div class="c small">${esc(footer || '')}</div><div class="c small">${esc(sale.cashier ? 'Served by ' + sale.cashier : '')}</div>`;
  return doc({ title: `Receipt ${sale.invoiceNo}`, css, body, page: `${width === '58' ? 58 : 80}mm auto` });
}

// ---------------- A4 invoice ----------------
function a4(sale, biz, { logo, footer, dateFormat }) {
  const cust = sale.customer;
  const rows = sale.items.map((i, n) => `<tr><td>${n + 1}</td><td>${esc(i.name)}</td><td class="r">${esc(qtyText(i))}</td><td class="r">${esc(fmtNum(i.unitPrice))}</td><td class="r">${esc(fmtNum(i.lineTotal))}</td></tr>`).join('');
  const css = `body { padding:14mm 14mm 10mm; font-size:12px; color:#0E1A33; } .top { display:flex; justify-content:space-between; align-items:flex-start; border-bottom:3px solid #0B2A6F; padding-bottom:6mm; }
.top img { height:30mm; } h1 { margin:0 0 2mm; font-size:24px; color:#0B2A6F; } .meta td { padding:1.2mm 0 1.2mm 6mm; } .meta td:first-child { color:#64728F; }
.box { display:flex; justify-content:space-between; gap:10mm; margin:7mm 0 5mm; } .box > div { flex:1; border:1px solid #D5DEEE; border-radius:2mm; padding:3mm 4mm; } .lbl { color:#64728F; font-size:11px; }
table.items { width:100%; border-collapse:collapse; } .items th { background:#0B2A6F; color:#fff; text-align:left; padding:2.2mm 2.5mm; font-size:11.5px; } .items td { padding:2.2mm 2.5mm; border-bottom:1px solid #E0E7F3; }
.items th.r,.items td.r { text-align:right; } .tot { margin:5mm 0 0 auto; width:80mm; } .tot div { display:flex; justify-content:space-between; padding:1.6mm 0; border-bottom:1px solid #E0E7F3; }
.tot .g { font-size:16px; font-weight:800; color:#0B2A6F; border-bottom:2px solid #0B2A6F; } .foot { margin-top:14mm; display:flex; justify-content:space-between; color:#64728F; font-size:11px; }
.sig { border-top:1px solid #64728F; padding-top:1mm; width:55mm; text-align:center; } .stamp { color:#D7261E; border:3px solid #D7261E; display:inline-block; padding:1mm 5mm; font-size:22px; font-weight:800; transform:rotate(-8deg); }
.thanks { text-align:center; margin-top:8mm; color:#0B2A6F; font-weight:700; }`;
  const body = `<div class="top"><div><h1>${esc(biz.name)}</h1><div>${esc(biz.tagline || '')}</div><div>${esc(biz.address)}</div><div>Phone: ${esc(biz.phone)}</div></div>
      <div style="text-align:right">${logo ? `<img src="${esc(logo)}" alt="">` : ''}</div></div>
  <div class="box"><div><div class="lbl">Bill to</div><strong>${esc(cust.isWalkIn ? 'Walk-in customer' : cust.name)}</strong>${cust.phone ? `<div>${esc(cust.phone)}</div>` : ''}${cust.address ? `<div>${esc(cust.address)}</div>` : ''}</div>
    <div><table class="meta"><tr><td>Invoice</td><td><strong>${esc(sale.invoiceNo)}</strong></td></tr><tr><td>Date</td><td>${esc(fmtDateTime(sale.timestamp, dateFormat))}</td></tr>
      <tr><td>Type</td><td>${sale.billType === 'wholesale' ? 'Wholesale' : 'Retail'}</td></tr><tr><td>Payment</td><td>${esc(METHOD[sale.paymentMethod] || '')}</td></tr></table></div></div>
  ${sale.status === 'cancelled' ? '<div class="stamp">CANCELLED</div>' : ''}
  <table class="items"><thead><tr><th>#</th><th>Product</th><th class="r">Quantity</th><th class="r">Rate (Rs.)</th><th class="r">Amount (Rs.)</th></tr></thead><tbody>${rows}</tbody></table>
  <div class="tot"><div><span>Sub total</span><span>${esc(fmtNum(sale.subtotal))}</span></div>${sale.discount ? `<div><span>Discount</span><span>- ${esc(fmtNum(sale.discount))}</span></div>` : ''}
    <div class="g"><span>Total</span><span>Rs. ${esc(fmtNum(sale.total))}</span></div><div><span>Paid</span><span>${esc(fmtNum(sale.paid))}</span></div>
    <div><span>Remaining</span><span>${esc(fmtNum(sale.remaining))}</span></div>
    ${cust.isWalkIn ? '' : `<div><span>Previous balance</span><span>${esc(fmtNum(sale.prevBalance))}</span></div><div><strong>New balance</strong><strong>${esc(fmtNum(sale.newBalance))}</strong></div>`}</div>
  <div class="foot"><div class="sig">Customer signature</div><div class="sig">Authorised signature</div></div><div class="thanks">${esc(footer || '')}</div>`;
  return doc({ title: `Invoice ${sale.invoiceNo}`, css, body, page: 'A4' });
}

/** width: '58' | '80' | 'A4' */
export function buildReceiptHtml({ sale, business, width = '80', logo = null, footer = '', dateFormat = 'DD/MM/YYYY' }) {
  const o = { logo, footer, dateFormat };
  return width === 'A4' ? a4(sale, business, o) : thermal(sale, business, width === '58' ? '58' : '80', o);
}

// ---------------- statement (customer or supplier), A4 ----------------
const STMT = { opening: 'Opening balance', bill: 'Bill', payment: 'Payment', return: 'Bill cancelled', refund: 'Payment cancelled', adjustment: 'Adjustment', adjustment_cancel: 'Adjustment cancelled', other: 'Entry' };
export function buildStatementHtml({ type = 'customer', party, ledger, business, logo = null, dateFormat = 'DD/MM/YYYY', from = '', to = '' }) {
  const isC = type === 'customer'; const s = ledger.summary;
  const rows = ledger.rows.map((r) => `<tr><td>${esc(fmtDate(r.date + 'T12:00:00', dateFormat))}</td><td>${esc(r.kind === 'opening' ? 'Opening' : (r.ref || r.entryNo))}</td><td>${esc(STMT[r.kind] || r.kind)}</td>
      <td class="r">${r.kind === 'bill' || (r.increase && r.kind !== 'payment') ? esc(fmtNum(r.increase)) : ''}</td><td class="r">${r.kind === 'payment' ? esc(fmtNum(r.decrease)) : ''}</td>
      <td class="r">${r.kind !== 'payment' && r.decrease ? esc(fmtNum(r.decrease)) : ''}</td><td class="r"><strong>${esc(fmtNum(r.balance))}</strong></td></tr>`).join('');
  const css = `body { padding:14mm; font-size:12px; color:#0E1A33; } .top { display:flex; justify-content:space-between; border-bottom:3px solid #0B2A6F; padding-bottom:5mm; } .top img { height:26mm; }
h1 { margin:0 0 1mm; color:#0B2A6F; font-size:22px; } h2 { margin:6mm 0 2mm; font-size:17px; } .cards { display:flex; gap:4mm; margin:4mm 0; } .cards div { flex:1; border:1px solid #D5DEEE; border-radius:2mm; padding:3mm; }
.cards small { color:#64728F; display:block; } .cards strong { font-size:15px; } table { width:100%; border-collapse:collapse; } th { background:#0B2A6F; color:#fff; padding:2mm; text-align:left; font-size:11px; }
td { padding:2mm; border-bottom:1px solid #E0E7F3; } .r { text-align:right; } .end { margin-top:6mm; text-align:right; font-size:16px; font-weight:800; color:#0B2A6F; }`;
  const body = `<div class="top"><div><h1>${esc(business.name)}</h1><div>${esc(business.address)}</div><div>Phone: ${esc(business.phone)}</div></div><div>${logo ? `<img src="${esc(logo)}" alt="">` : ''}</div></div>
  <h2>${isC ? 'Customer statement' : 'Supplier statement'}: ${esc(party.name)}</h2><div>${esc(party.phone || '')} ${esc(party.address || '')}</div>
  <div>${from || to ? `Period: ${esc(from || 'start')} to ${esc(to || 'today')}` : 'All transactions'} \u00b7 Printed ${esc(fmtDateTime(new Date(), dateFormat))}</div>
  <div class="cards"><div><small>Opening balance</small><strong>${esc(fmtRs(s.opening))}</strong></div><div><small>${isC ? 'Total purchases' : 'Total purchases from supplier'}</small><strong>${esc(fmtRs(s.totalBilled))}</strong></div>
    <div><small>Total payments</small><strong>${esc(fmtRs(s.totalPayments))}</strong></div><div><small>${isC ? 'Balance due from customer' : 'Balance payable'}</small><strong>${esc(fmtRs(s.balance))}</strong></div></div>
  <table><thead><tr><th>Date</th><th>Reference</th><th>Details</th><th class="r">Debit</th><th class="r">Payment received</th><th class="r">Other credit</th><th class="r">Balance</th></tr></thead><tbody>${rows}</tbody></table>
  <div class="end">Closing balance: ${esc(fmtRs(s.balance))}</div>`;
  return doc({ title: `Statement ${party.name}`, css, body, page: 'A4' });
}

// ---------------- voucher (A4) ----------------
export function buildVoucherHtml({ voucher, title = 'Voucher', business, logo = null, dateFormat = 'DD/MM/YYYY' }) {
  const v = voucher;
  const rows = v.lines.map((l) => `<tr><td><strong>${esc(l.code)}</strong> ${esc(l.name)}${l.partyName ? `<div class="m">${esc(l.partyName)}</div>` : ''}</td><td>${esc(l.memo || '')}</td><td class="r">${l.debit ? esc(fmtNum(l.debit)) : ''}</td><td class="r">${l.credit ? esc(fmtNum(l.credit)) : ''}</td></tr>`).join('');
  const css = `body { padding:14mm; font-size:12px; color:#0E1A33; } .top { display:flex; justify-content:space-between; border-bottom:3px solid #0B2A6F; padding-bottom:5mm; } .top img { height:24mm; } h1 { margin:0; color:#0B2A6F; font-size:22px; } .t { text-align:right; }
.t b { font-size:20px; color:#0B2A6F; } .meta { margin:6mm 0; display:grid; grid-template-columns:1fr 1fr; gap:2mm 10mm; } .meta div span { color:#64728F; display:inline-block; min-width:28mm; } table { width:100%; border-collapse:collapse; margin-top:3mm; }
th { background:#0B2A6F; color:#fff; padding:2mm; text-align:left; font-size:11px; } td { padding:2.2mm; border-bottom:1px solid #E0E7F3; vertical-align:top; } .r { text-align:right; } .m { color:#64728F; font-size:11px; } tfoot td { font-weight:800; border-top:2px solid #0B2A6F; }
.sig { display:flex; justify-content:space-between; margin-top:22mm; } .sig div { width:48mm; border-top:1px solid #64728F; padding-top:1mm; text-align:center; color:#64728F; } .stamp { color:#D7261E; border:3px solid #D7261E; display:inline-block; padding:1mm 5mm; font-size:20px; font-weight:800; margin-top:4mm; }`;
  const body = `<div class="top"><div><h1>${esc(business.name)}</h1><div>${esc(business.address)}</div><div>Phone: ${esc(business.phone)}</div></div><div class="t">${logo ? `<img src="${esc(logo)}" alt=""><br>` : ''}<b>${esc(title)}</b><br><b>${esc(v.voucherNo)}</b></div></div>
  <div class="meta"><div><span>Date</span>${esc(fmtDate(v.date + 'T12:00:00', dateFormat))}</div><div><span>Reference</span>${esc(v.reference || '-')}</div><div style="grid-column:1/3"><span>Description</span>${esc(v.description)}</div></div>
  ${v.status === 'cancelled' ? `<div class="stamp">CANCELLED</div><div class="m">${esc(v.cancelReason || '')}</div>` : ''}
  <table><thead><tr><th>Account</th><th>Memo</th><th class="r">Debit (Rs.)</th><th class="r">Credit (Rs.)</th></tr></thead><tbody>${rows}</tbody><tfoot><tr><td colspan="2">Total</td><td class="r">${esc(fmtNum(v.totalDebit))}</td><td class="r">${esc(fmtNum(v.totalCredit))}</td></tr></tfoot></table>
  <div class="sig"><div>Prepared by</div><div>Checked by</div><div>Received by</div></div>`;
  return doc({ title: `${title} ${v.voucherNo}`, css, body, page: 'A4' });
}

// ---------------- any report (A4, portrait or landscape) ----------------
export function buildReportHtml({ table, business, logo = null, landscape = false, printedAt = '' }) {
  const cell = (c, row) => { const v = row[c.key]; if (v == null || v === '') return ''; return c.type === 'money' ? esc(fmtNum(v)) : c.type === 'int' ? esc(Number(v).toLocaleString('en-US')) : esc(v); };
  const head = table.columns.map((c) => `<th class="${c.type === 'text' ? '' : 'r'}">${esc(c.label)}</th>`).join('');
  const rows = table.rows.map((r) => `<tr>${table.columns.map((c) => `<td class="${c.type === 'text' ? '' : 'r'}">${cell(c, r)}</td>`).join('')}</tr>`).join('');
  const foot = table.totals ? `<tfoot><tr>${table.columns.map((c, i) => `<td class="${c.type === 'text' ? '' : 'r'}">${i === 0 && table.totals[c.key] == null ? 'Total' : cell(c, table.totals)}</td>`).join('')}</tr></tfoot>` : '';
  const css = `body { padding:12mm; font-size:11.5px; color:#0E1A33; } .top { display:flex; justify-content:space-between; align-items:center; border-bottom:3px solid #0B2A6F; padding-bottom:4mm; } .top img { height:20mm; } h1 { margin:0; font-size:20px; color:#0B2A6F; }
h2 { margin:5mm 0 1mm; font-size:17px; } .sub { color:#64728F; margin-bottom:3mm; } table { width:100%; border-collapse:collapse; } th { background:#0B2A6F; color:#fff; padding:2mm; text-align:left; font-size:10.5px; } td { padding:1.8mm 2mm; border-bottom:1px solid #E0E7F3; } .r { text-align:right; font-variant-numeric:tabular-nums; }
tfoot td { font-weight:800; border-top:2px solid #0B2A6F; }`;
  const body = `<div class="top"><div><h1>${esc(business.name)}</h1><div>${esc(business.address)} \u00b7 ${esc(business.phone)}</div></div>${logo ? `<img src="${esc(logo)}" alt="">` : ''}</div>
  <h2>${esc(table.title)}</h2><div class="sub">${esc(table.subtitle || '')}${printedAt ? ` \u00b7 Printed ${esc(printedAt)}` : ''}</div><table><thead><tr>${head}</tr></thead><tbody>${rows}</tbody>${foot}</table>`;
  return doc({ title: table.title, css, body, page: landscape ? 'A4 landscape' : 'A4' });
}
