import { h, icon, openModal, field, formError, showFieldErrors, toast, confirmDialog, fmtRs, fmtDate, fmtDateTime, balanceWords } from './ui.js';
import { api, session } from './api.js';
import { can } from './nav.js';
import { state } from './shell.js';
import { statementHtml, showReceipt } from './receipt-ui.js';
import { printHtml } from './print.js';

const T = {
  customer: { label: 'Customer', plural: 'Customers', list: 'customers.list', create: 'customers.create', update: 'customers.update', setActive: 'customers.setActive', ledger: 'customers.ledger', pay: 'customers.receivePayment', adjust: 'customers.adjust',
    payPerm: 'customers.payments', managePerm: 'customers.manage', payTitle: 'Receive payment', payBtn: 'Receive payment', owedHint: 'Customer owes you', openHint: 'Positive = customer owes you (udhaar). Use a minus sign if the customer paid you in advance.', totalLabel: 'Total purchases' },
  supplier: { label: 'Supplier', plural: 'Suppliers', list: 'suppliers.list', create: 'suppliers.create', update: 'suppliers.update', setActive: 'suppliers.setActive', ledger: 'suppliers.ledger', pay: 'suppliers.pay', adjust: 'suppliers.adjust',
    payPerm: 'suppliers.payments', managePerm: 'suppliers.manage', payTitle: 'Pay supplier', payBtn: 'Pay supplier', owedHint: 'You owe supplier', openHint: 'Positive = you owe the supplier. Use a minus sign if you paid the supplier in advance.', totalLabel: 'Total purchases' },
};
const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : `k-${Date.now()}-${Math.random().toString(16).slice(2)}`);
const chipFor = (type, bal) => h('span', { class: `chip ${bal === 0 ? 'off' : (type === 'customer' ? (bal > 0 ? 'bad' : 'ok') : (bal > 0 ? 'gold' : 'ok'))}` }, balanceWords(bal, type));

// ---------------- add / edit ----------------
export function openPartyForm(type, party, onSaved, prefill) {
  const t = T[type]; const isNew = !party; const slot = h('div');
  const i = (name, v, extra = {}) => h('input', { class: 'input', name, value: v ?? '', autocomplete: 'off', ...extra });
  const f = { name: i('name', party?.name ?? prefill?.name), phone: i('phone', party?.phone ?? prefill?.phone, { inputmode: 'tel', placeholder: 'e.g. 0300-1234567' }), address: i('address', party?.address), notes: i('notes', party?.notes),
    opening: i('openingBalance', '', { inputmode: 'decimal', placeholder: '0' }) };
  const body = h('div', null, slot, h('div', { class: 'grid-2' }, field(`${t.label} name`, f.name), field('Phone', f.phone)), field('Address', f.address), field('Notes (optional)', f.notes),
    isNew ? field('Opening balance (Rs.)', f.opening, { hint: `${t.openHint} Leave empty if there is nothing owed.` }) : h('p', { class: 'muted' }, 'To correct the balance, use Adjust balance on the ledger so a voucher is recorded.'));
  const m = openModal({ title: isNew ? `New ${t.label.toLowerCase()}` : `Edit ${party.name}`, body, actions: [{ label: 'Cancel', value: false },
    { label: isNew ? `Save ${t.label.toLowerCase()}` : 'Save changes', kind: 'primary', closes: false, onClick: async (mm) => {
      slot.replaceChildren(); showFieldErrors(body, null);
      const payload = { name: f.name.value, phone: f.phone.value, address: f.address.value, notes: f.notes.value };
      try {
        let id = party?.id;
        if (isNew) { payload.openingBalance = f.opening.value; id = (await api(t.create, payload)).id; } else await api(t.update, { ...payload, id });
        toast(isNew ? `${t.label} saved.` : 'Saved.', 'ok'); mm.close(true); await onSaved?.(id);
      } catch (err) { showFieldErrors(body, err); slot.append(formError(err.message)); }
      return false;
    } }] });
  return m;
}

// ---------------- receive payment / pay supplier ----------------
export function openPayment(type, party, balance, onDone) {
  const t = T[type]; const key = uuid(); const slot = h('div');
  const amount = h('input', { class: 'input', name: 'amount', inputmode: 'decimal', autocomplete: 'off', placeholder: '0' });
  const method = h('select', { class: 'select', name: 'method' }, [['cash', 'Cash'], ['bank', 'Bank transfer'], ['other', 'Other (JazzCash, Easypaisa...)']].map(([v, l]) => h('option', { value: v }, l)));
  const ref = h('input', { class: 'input', name: 'reference', placeholder: 'Receipt / transaction number (optional)', autocomplete: 'off' });
  const note = h('input', { class: 'input', name: 'note', placeholder: 'Note (optional)', autocomplete: 'off' });
  const bank = h('select', { class: 'select', name: 'bankAccountId', hidden: true }, h('option', { value: '' }, 'Default bank account'));
  api('bank.accountChoices').then((r) => { for (const b of r.banks) bank.append(h('option', { value: b.id }, b.name)); method.dispatchEvent(new Event('change')); this_banks = r.banks.length; });
  let this_banks = 0; method.addEventListener('change', () => { bank.hidden = method.value === 'cash' || !this_banks; });
  const after = h('div', { class: 'hint', style: 'font-weight:600;margin:-6px 0 12px' });
  const full = h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onClick: () => { if (balance > 0) { amount.value = (balance / 100).toFixed(2); refresh(); } } }, 'Full balance');
  const refresh = () => {
    const s = amount.value.replace(/[,\s]/g, ''); const p = /^\d+(\.\d{1,2})?$/.test(s) ? Math.round(parseFloat(s) * 100) : null;
    after.textContent = p ? `Balance after this: ${balanceWords(balance - p, type)}${p > Math.max(balance, 0) ? ' (more than owed, the extra is kept as advance)' : ''}` : '';
  };
  amount.addEventListener('input', refresh);
  const body = h('div', null, slot, h('div', { class: 'note', style: 'background:var(--navy-50);color:var(--ink-2)' }, `${party.name}: ${balanceWords(balance, type)}`),
    h('div', { class: 'grid-2' }, field('Amount (Rs.)', amount), field('Paid by', method)), h('div', { style: 'margin:-8px 0 8px' }, full), after, bank, field('Reference', ref), field('Note', note));
  openModal({ title: `${t.payTitle}: ${party.name}`, body, actions: [{ label: 'Cancel', value: false },
    { label: t.payBtn, kind: 'gold', closes: false, onClick: async (m) => {
      slot.replaceChildren(); showFieldErrors(body, null);
      try { const r = await api(t.pay, { id: party.id, amount: amount.value, method: method.value, bankAccountId: bank.value || undefined, reference: ref.value, note: note.value, idempotencyKey: key });
        toast(`${r.voucherNo} saved. ${balanceWords(r.balance, type)}.`, 'ok'); m.close(true); await onDone?.(); }
      catch (err) { showFieldErrors(body, err); slot.append(formError(err.message)); }
      return false;
    } }] });
  setTimeout(() => amount.focus(), 40);
}

function openAdjust(type, party, onDone) {
  const t = T[type]; const key = uuid(); const slot = h('div');
  const dir = h('select', { class: 'select', name: 'direction' }, h('option', { value: 'decrease' }, `Reduce the balance (${type === 'customer' ? 'discount / write-off' : 'supplier credit'})`), h('option', { value: 'increase' }, 'Increase the balance (missed charge)'));
  const amount = h('input', { class: 'input', name: 'amount', inputmode: 'decimal', autocomplete: 'off' }); const note = h('input', { class: 'input', name: 'note', placeholder: 'Why? (required)', autocomplete: 'off' });
  const body = h('div', null, slot, h('div', { class: 'note' }, 'Use this only to correct a balance. It creates a numbered adjustment voucher and is recorded in the activity log.'), field('What do you want to do?', dir), field('Amount (Rs.)', amount), field('Reason', note));
  openModal({ title: `Adjust balance: ${party.name}`, body, actions: [{ label: 'Cancel', value: false }, { label: 'Save adjustment', kind: 'primary', closes: false, onClick: async (m) => {
    slot.replaceChildren(); showFieldErrors(body, null);
    try { const r = await api(t.adjust, { id: party.id, amount: amount.value, direction: dir.value, note: note.value, idempotencyKey: key }); toast(`${r.voucherNo} saved.`, 'ok'); m.close(true); await onDone?.(); }
    catch (err) { showFieldErrors(body, err); slot.append(formError(err.message)); }
    return false;
  } }] });
}

// ---------------- ledger ----------------
const KIND = { opening: 'Opening balance', bill: 'Bill', payment: 'Payment received', return: 'Bill cancelled', refund: 'Payment cancelled', adjustment: 'Adjustment', adjustment_cancel: 'Adjustment cancelled', other: 'Entry' };
export async function openLedger(type, id, { onChange } = {}) {
  const t = T[type]; const user = session.user; const df = state.settings.date_format;
  const from = h('input', { class: 'input', type: 'date', 'aria-label': 'From date', style: 'width:auto' }); const to = h('input', { class: 'input', type: 'date', 'aria-label': 'To date', style: 'width:auto' });
  const head = h('div'); const tableBox = h('div', { class: 'card table-wrap', style: 'max-height:300px' }); const extra = h('div'); const sumBox = h('div', { class: 'live-summary', style: 'grid-template-columns:repeat(4,1fr)' });
  let data; let modal;
  const typeIsC = type === 'customer';

  async function load() {
    data = await api(t.ledger, { id, from: from.value || undefined, to: to.value || undefined });
    const p = data.party; const s = data.ledger.summary; const bal = p.balance;
    head.replaceChildren(h('div', { style: 'display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap' },
      h('div', null, h('div', { class: 'muted' }, [p.phone, p.address].filter(Boolean).join(' \u00b7 ') || 'No contact details'), chipFor(type, bal)),
      h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap' },
        can(user, t.payPerm) ? h('button', { class: 'btn btn-gold btn-sm', onClick: () => openPayment(type, p, bal, async () => { await load(); onChange?.(); }) }, icon('coins', 16), t.payBtn) : null,
        can(user, t.managePerm) || (type === 'supplier' && can(user, 'suppliers.payments')) ? h('button', { class: 'btn btn-ghost btn-sm', onClick: () => openAdjust(type, p, async () => { await load(); onChange?.(); }) }, 'Adjust balance') : null,
        h('button', { class: 'btn btn-ghost btn-sm', onClick: () => printStatement(p) }, 'Print statement'))));
    sumBox.replaceChildren(...[['Opening balance', fmtRs(s.opening)], [t.totalLabel, fmtRs(s.totalBilled)], ['Total payments', fmtRs(s.totalPayments)], ['Balance now', fmtRs(s.balance)]].map(([k, v]) => h('div', { class: 'ls-item' }, h('div', { class: 'k' }, k), h('div', { class: 'v' }, v))));
    const rows = data.ledger.rows;
    tableBox.replaceChildren(rows.length ? h('table', { class: 'tbl' }, h('thead', null, h('tr', null, ['Date', 'Bill / voucher', 'Details', 'Debit', 'Payment received', 'Other credit', 'Balance'].map((x, i) => h('th', { class: i > 2 ? 'r' : '' }, x)))),
      h('tbody', null, (data.ledger.openingForRange && from.value ? [h('tr', null, h('td', { colspan: 6, class: 'muted' }, 'Balance brought forward'), h('td', { class: 'r num' }, fmtRs(data.ledger.openingForRange)))] : []).concat(rows.map((r) => {
        const debit = r.kind === 'bill' || r.kind === 'opening' && r.increase || r.kind === 'refund' || (r.kind === 'adjustment' && r.increase) ? r.increase : 0;
        const pay = r.kind === 'payment' ? r.decrease : 0; const other = (r.kind === 'return' || r.kind === 'adjustment' || r.kind === 'adjustment_cancel' || (r.kind === 'opening' && r.decrease)) ? r.decrease : 0;
        return h('tr', null, h('td', { class: 'muted', style: 'white-space:nowrap' }, fmtDate(r.date + 'T12:00:00', df)), h('td', null, h('strong', null, r.kind === 'opening' ? 'Opening' : (r.ref || r.entryNo))), h('td', null, KIND[r.kind] || r.kind),
          h('td', { class: 'r num' }, debit ? fmtRs(debit) : ''), h('td', { class: 'r num delta pos' }, pay ? fmtRs(pay) : ''), h('td', { class: 'r num' }, other ? fmtRs(other) : ''), h('td', { class: 'r num' }, h('strong', null, fmtRs(r.balance))));
      }))))
      : h('div', { class: 'empty' }, h('strong', null, 'No transactions yet'), h('span', null, 'Bills, payments and adjustments will be listed here.')));
    // vouchers (receipts, payments, adjustments) with cancel
    const vs = data.vouchers;
    const bills = typeIsC ? await api('sales.list', { customerId: id, limit: 30 }).catch(() => null) : null;
    extra.replaceChildren(
      vs.length ? [h('div', { class: 'section-title', style: 'margin-top:14px' }, 'Vouchers'), h('div', { class: 'card table-wrap', style: 'max-height:180px' }, h('table', { class: 'tbl' },
        h('thead', null, h('tr', null, ['Voucher', 'Date', 'Type', 'Amount', 'Method', 'Status', ''].map((x, i) => h('th', { class: i === 3 ? 'r' : '' }, x)))),
        h('tbody', null, vs.map((v) => h('tr', null, h('td', null, h('strong', null, v.voucherNo)), h('td', { class: 'muted' }, fmtDate(v.date + 'T12:00:00', df)),
          h('td', null, v.kind === 'adjustment' ? `Adjustment (${v.direction})` : (v.kind === 'receipt' ? 'Payment received' : 'Payment made')), h('td', { class: 'r num' }, fmtRs(v.amount)), h('td', null, v.method || ''),
          h('td', null, h('span', { class: `chip ${v.status === 'posted' ? 'ok' : 'off'}`, title: v.cancelReason || '' }, v.status === 'posted' ? 'Posted' : 'Cancelled')),
          h('td', { class: 'r' }, v.status === 'posted' && can(user, 'customers.manage') ? h('button', { class: 'btn btn-ghost btn-sm', onClick: () => cancelVoucher(v) }, 'Cancel') : null))))))] : null,
      bills && bills.rows.length ? [h('div', { class: 'section-title', style: 'margin-top:14px' }, 'Previous bills'), h('div', { class: 'card table-wrap', style: 'max-height:180px' }, h('table', { class: 'tbl' },
        h('thead', null, h('tr', null, ['Bill', 'Date', 'Total', 'Paid', 'Due', 'Status', ''].map((x, i) => h('th', { class: i >= 2 && i <= 4 ? 'r' : '' }, x)))),
        h('tbody', null, bills.rows.map((b) => h('tr', null, h('td', null, h('strong', null, b.invoiceNo)), h('td', { class: 'muted' }, fmtDateTime(b.timestamp, df)), h('td', { class: 'r num' }, fmtRs(b.total)), h('td', { class: 'r num' }, fmtRs(b.paid)),
          h('td', { class: 'r num' }, fmtRs(b.remaining)), h('td', null, h('span', { class: `chip ${b.status === 'posted' ? 'ok' : 'off'}` }, b.status === 'posted' ? 'Posted' : 'Cancelled')),
          h('td', { class: 'r' }, can(user, 'billing.reprint') ? h('button', { class: 'btn btn-ghost btn-sm', onClick: () => showReceipt(b.id) }, 'View / reprint') : null))))))] : null);
  }
  async function cancelVoucher(v) {
    const reason = h('input', { class: 'input', name: 'reason', placeholder: 'Why are you cancelling it?', autocomplete: 'off' }); const slot = h('div');
    openModal({ title: `Cancel ${v.voucherNo}`, body: h('div', null, slot, h('p', { class: 'muted' }, 'The money movement is reversed and the balance goes back. The voucher stays on record as cancelled.'), field('Reason', reason)),
      actions: [{ label: 'Keep it', value: false }, { label: 'Cancel voucher', kind: 'danger', closes: false, onClick: async (m) => {
        try { await api('vouchers.cancel', { id: v.id, reason: reason.value }); toast(`${v.voucherNo} cancelled.`, 'ok'); m.close(true); await load(); onChange?.(); }
        catch (e) { slot.replaceChildren(formError(e.message)); } return false; } }] });
  }
  async function printStatement(p) {
    try { await printHtml(await statementHtml({ type, party: p, ledger: data.ledger, from: from.value, to: to.value }), { silent: false }); }
    catch (e) { toast(`Printing failed: ${e.message}`, 'bad'); }
  }
  from.onchange = to.onchange = () => load();
  const body = h('div', null, head, h('div', { style: 'margin:12px 0 4px' }, sumBox), h('div', { style: 'display:flex;gap:8px;align-items:center;margin:6px 0' }, h('span', { class: 'muted' }, 'Show from'), from, h('span', { class: 'muted' }, 'to'), to,
    h('button', { class: 'btn btn-ghost btn-sm', onClick: () => { from.value = ''; to.value = ''; load(); } }, 'All dates')), tableBox, extra);
  await load();
  modal = openModal({ title: `${data.party.name}: ledger`, className: 'wide', body, actions: [{ label: 'Close', kind: 'primary', value: true }] });
  return modal;
}

// ---------------- list screen ----------------
export async function renderParties(type, { navigate }) {
  const t = T[type]; const user = session.user; const canCreate = type === 'customer' ? can(user, 'customers.create') : can(user, 'suppliers.manage');
  const canEdit = can(user, t.managePerm); const canPay = can(user, t.payPerm);
  const q = { search: '', withBalanceOnly: false, includeInactive: false };
  const search = h('input', { class: 'input grow', placeholder: `Search ${t.plural.toLowerCase()} by name, phone or address`, 'aria-label': `Search ${t.plural}` });
  const bal = h('input', { type: 'checkbox' }); const off = h('input', { type: 'checkbox' }); const body = h('div', { class: 'card table-wrap' }); const totals = h('div', { class: 'muted' });
  let rows = [];
  async function load() { const r = await api(t.list, q); rows = r[type === 'customer' ? 'customers' : 'suppliers']; draw(); }
  function draw() {
    const owed = rows.filter((r) => r.balance > 0).reduce((s, r) => s + r.balance, 0); totals.textContent = rows.length ? `${rows.length} ${rows.length === 1 ? t.label.toLowerCase() : t.plural.toLowerCase()} \u00b7 ${type === 'customer' ? 'customers owe you' : 'you owe suppliers'} ${fmtRs(owed)}` : '';
    if (!rows.length) { body.replaceChildren(h('div', { class: 'empty' }, h('div', { class: 'ic-big' }, icon('users', 24)), h('strong', null, q.search || q.withBalanceOnly ? 'No match' : `No ${t.plural.toLowerCase()} yet`),
      h('span', null, q.search ? 'Try a different name or phone number.' : `Add your first ${t.label.toLowerCase()} to start keeping their account.`),
      canCreate && !q.search ? h('button', { class: 'btn btn-primary', onClick: () => openPartyForm(type, null, load) }, icon('plus', 18), `Add ${t.label.toLowerCase()}`) : null)); return; }
    body.replaceChildren(h('table', { class: 'tbl' }, h('thead', null, h('tr', null, [t.label, 'Phone', 'Address', 'Balance', ''].map((x, i) => h('th', { class: i === 3 ? 'r' : '' }, x)))),
      h('tbody', null, rows.map((r) => h('tr', { class: r.isActive ? '' : 'row-off' }, h('td', null, h('strong', null, r.name), r.isActive ? null : h('span', { class: 'chip off', style: 'margin-left:8px' }, 'Disabled')),
        h('td', null, r.phone), h('td', { class: 'muted' }, r.address), h('td', { class: 'r' }, chipFor(type, r.balance)),
        h('td', { class: 'r', style: 'white-space:nowrap' }, h('button', { class: 'btn btn-ghost btn-sm', onClick: () => openLedger(type, r.id, { onChange: load }) }, 'Ledger'), ' ',
          canPay ? h('button', { class: 'btn btn-ghost btn-sm', onClick: () => openPayment(type, r, r.balance, load) }, t.payBtn) : null, ' ',
          canEdit ? h('button', { class: 'btn btn-ghost btn-sm', onClick: () => openPartyForm(type, r, load) }, 'Edit') : null, ' ',
          canEdit ? h('button', { class: 'btn btn-ghost btn-sm', onClick: async () => { if (r.isActive && !(await confirmDialog({ title: `Disable ${r.name}?`, message: 'They will no longer appear in billing. Their balance and history are kept.', confirmLabel: 'Disable' }))) return; await api(t.setActive, { id: r.id, active: !r.isActive }); load(); } }, r.isActive ? 'Disable' : 'Enable') : null))))));
  }
  let tm; search.oninput = () => { clearTimeout(tm); tm = setTimeout(() => { q.search = search.value.trim(); load(); }, 200); };
  bal.onchange = () => { q.withBalanceOnly = bal.checked; load(); }; off.onchange = () => { q.includeInactive = off.checked; load(); };
  const wrap = h('div', null, h('div', { class: 'page-head' }, h('div', null, h('h2', { style: 'font-size:22px' }, t.plural), h('p', null, type === 'customer' ? 'Everyone who buys from you, with their udhaar balance and full ledger.' : 'Everyone you buy from, with what you owe them and every payment.'), totals),
    canCreate ? h('button', { class: 'btn btn-gold', onClick: () => openPartyForm(type, null, load) }, icon('plus', 18), `Add ${t.label.toLowerCase()}`) : null),
    h('div', { class: 'toolbar' }, search, h('label', { class: 'check' }, bal, 'Only with a balance'), h('label', { class: 'check' }, off, 'Show disabled')), body);
  await load(); return wrap;
}
