'use strict';
/** Accounting reports computed from the journal (the single source of truth). */
const treasury = require('./treasury');

const S = (db, code, from, to, source) => db.get(
  `SELECT COALESCE(SUM(l.debit),0) d, COALESCE(SUM(l.credit),0) c FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id JOIN accounts a ON a.id = l.account_id
    WHERE a.code = ? AND e.entry_date BETWEEN ? AND ? ${source ? 'AND e.source_type = ?' : ''}`, ...(source ? [code, from, to, source] : [code, from, to]));

/** Profit and loss for a period. Gross Profit = Net Sales - Cost of Goods Sold. Net Operating Profit = Gross Profit - Business Expenses. */
function profitLoss(db, { from, to }) {
  const r4000 = S(db, '4000', from, to), r4010 = S(db, '4010', from, to), disc = S(db, '4200', from, to);
  const retailSales = r4000.c, wholesaleSales = r4010.c, salesReturns = r4000.d + r4010.d, discounts = disc.d - disc.c;
  const netSales = retailSales + wholesaleSales - salesReturns - discounts;
  const cogsR = S(db, '5000', from, to), cogs = cogsR.d - cogsR.c;
  const pur = S(db, '1200', from, to, 'purchase'), ret = S(db, '1200', from, to, 'purchase_return');
  const purchases = pur.d - pur.c, purchaseReturns = ret.c - ret.d;
  const grossProfit = netSales - cogs;
  const cats = db.all(`SELECT c.name, a.code FROM expense_categories c JOIN accounts a ON a.id = c.account_id ORDER BY a.code`)
    .map((c) => { const x = S(db, c.code, from, to); return { category: c.name, amount: x.d - x.c }; }).filter((c) => c.amount !== 0);
  const expenses = cats.reduce((s, c) => s + c.amount, 0);
  const netOperatingProfit = grossProfit - expenses;
  const net = (code) => { const x = S(db, code, from, to); return x.d - x.c; };
  const other = { stockLossAndDamage: net('5200'), inventoryRevaluation: net('5210'), balanceAdjustments: net('5300') };
  const otherTotal = other.stockLossAndDamage + other.inventoryRevaluation + other.balanceAdjustments;
  return { from, to, retailSales, wholesaleSales, totalSales: retailSales + wholesaleSales, salesReturns, discounts, netSales, cogs, grossProfit, purchases, purchaseReturns, netPurchases: purchases - purchaseReturns,
    expenses, expensesByCategory: cats, netOperatingProfit, other, otherTotal, netProfit: netOperatingProfit - otherTotal };
}

/** Position at the end of a date: what customers owe, what is owed to suppliers, cash, banks, stock. */
function balances(db, asOf) {
  const positive = (code, expr) => db.get(`SELECT COALESCE(SUM(b),0) v FROM (SELECT ${expr} b FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id JOIN accounts a ON a.id = l.account_id
                      WHERE a.code = ? AND e.entry_date <= ? GROUP BY l.party_id HAVING b > 0)`, code, asOf).v;
  const banks = treasury.listAccounts(db).filter((a) => !a.isCash).map((a) => ({ name: a.name, balance: treasury.balanceOf(db, a.code, asOf) }));
  return { asOf, customerOutstanding: positive('1100', 'SUM(l.debit - l.credit)'), supplierPayable: positive('2000', 'SUM(l.credit - l.debit)'),
    cash: treasury.balanceOf(db, '1000', asOf), banks, bankTotal: banks.reduce((s, b) => s + b.balance, 0), stockValue: treasury.balanceOf(db, '1200', asOf) };
}

/** One day, from real transactions. Closing cash = opening cash + the day's cash movements (and equals the cash account). */
function dailySheet(db, date) {
  const opening = treasury.balanceOf(db, '1000', prevDay(date));
  const lines = db.all(`SELECT e.source_type AS src, e.source_id AS sid, l.debit d, l.credit c FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id JOIN accounts a ON a.id = l.account_id WHERE a.code = '1000' AND e.entry_date = ?`, date);
  const tk = new Map(db.all('SELECT id, kind FROM money_transactions').map((t) => [String(t.id), t.kind]));
  const buckets = { 'Cash sales (net of cancelled bills)': 0, 'Customer payments received': 0, 'Cash paid on purchases (net of returns)': 0, 'Supplier payments': 0, 'Expenses': 0, 'Cash deposited to bank': 0, 'Cash withdrawn from bank': 0, 'Opening cash entered': 0, 'Cash refunded on returns': 0, 'Other cash vouchers and adjustments': 0 };
  for (const l of lines) {
    const n = l.d - l.c; let b;
    if (l.src === 'sale_return') b = 'Cash refunded on returns'; else if (l.src === 'sale') b = 'Cash sales (net of cancelled bills)'; else if (l.src === 'receipt') b = 'Customer payments received';
    else if (l.src === 'purchase' || l.src === 'purchase_return') b = 'Cash paid on purchases (net of returns)'; else if (l.src === 'payment') b = 'Supplier payments'; else if (l.src === 'expense') b = 'Expenses';
    else if (l.src === 'treasury') { const k = tk.get(String(l.sid)); b = k === 'deposit' ? 'Cash deposited to bank' : k === 'withdrawal' ? 'Cash withdrawn from bank' : k === 'opening' ? 'Opening cash entered' : 'Other cash vouchers and adjustments'; }
    else b = 'Other cash vouchers and adjustments';
    buckets[b] += n;
  }
  const cashRows = Object.entries(buckets).filter(([, v]) => v !== 0).map(([label, v]) => ({ label, amount: v }));
  const closing = opening + cashRows.reduce((s, r) => s + r.amount, 0);
  const pl = profitLoss(db, { from: date, to: date });
  const bills = db.get(`SELECT COUNT(*) n, COALESCE(SUM(remaining),0) credit, COALESCE(SUM(total),0) total FROM sales_net WHERE sale_date = ? AND status = 'posted'`, date);
  const sum = (code, src, side) => { const x = S(db, code, date, date, src); return side === 'd' ? x.d - x.c : x.c - x.d; };
  const bankIn = db.get(`SELECT COALESCE(SUM(amount),0) v FROM money_transactions WHERE entry_date = ? AND kind = 'deposit' AND status = 'posted'`, date).v;
  const bankOut = db.get(`SELECT COALESCE(SUM(amount),0) v FROM money_transactions WHERE entry_date = ? AND kind = 'withdrawal' AND status = 'posted'`, date).v;
  return { date, openingCash: opening, cashRows, closingCash: closing, cashAccountBalance: treasury.balanceOf(db, '1000', date),
    totalBills: bills.n, cashSales: buckets['Cash sales (net of cancelled bills)'], creditSales: bills.credit, billsTotal: bills.total,
    customerPayments: sum('1100', 'receipt', 'c'), supplierPayments: sum('2000', 'payment', 'd'), purchases: pl.netPurchases, expenses: pl.expenses,
    bankDeposits: bankIn, bankWithdrawals: bankOut, grossProfit: pl.grossProfit, netOperatingProfit: pl.netOperatingProfit, pl };
}
function prevDay(date) { const d = new Date(date + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10); }

module.exports = { profitLoss, balances, dailySheet, prevDay, S };

// ======================= tabular reports (screen, PDF and Excel all use these) =======================
const M = 'money', I = 'int', T = 'text';
const sum = (rows, keys) => Object.fromEntries(keys.map((k) => [k, rows.reduce((s, r) => s + (r[k] || 0), 0)]));
const range = (p) => { const from = p?.from || '0000-01-01', to = p?.to || '9999-12-31'; return { from, to, label: p?.from || p?.to ? `${p.from || 'start'} to ${p.to || 'today'}` : 'All dates' }; };

const REPORTS = {
  dailySales: { title: 'Daily sales', run(db, p) { const { from, to, label } = range(p);
    const rows = db.all(`SELECT sale_date AS date, COUNT(*) bills, SUM(subtotal) gross, SUM(discount) discount, SUM(total) net, SUM(paid) paid, SUM(remaining) credit, SUM(cogs) cogs FROM sales_net WHERE status = 'posted' AND sale_date BETWEEN ? AND ? GROUP BY sale_date ORDER BY sale_date`, from, to).map((r) => ({ ...r, profit: r.net - r.cogs }));
    return { subtitle: label, columns: [{ key: 'date', label: 'Date', type: T }, { key: 'bills', label: 'Bills', type: I }, { key: 'gross', label: 'Sales', type: M }, { key: 'discount', label: 'Discount', type: M }, { key: 'net', label: 'Net sales', type: M }, { key: 'paid', label: 'Received', type: M }, { key: 'credit', label: 'Udhaar', type: M }, { key: 'cogs', label: 'Cost of goods', type: M, cost: true }, { key: 'profit', label: 'Gross profit', type: M, cost: true }], rows, totals: sum(rows, ['bills', 'gross', 'discount', 'net', 'paid', 'credit', 'cogs', 'profit']) }; } },
  monthlySales: { title: 'Monthly sales', run(db, p) { const y = String(p?.year || new Date().getFullYear());
    const rows = db.all(`SELECT substr(sale_date,1,7) AS month, COUNT(*) bills, SUM(subtotal) gross, SUM(discount) discount, SUM(total) net, SUM(cogs) cogs FROM sales_net WHERE status = 'posted' AND substr(sale_date,1,4) = ? GROUP BY substr(sale_date,1,7) ORDER BY 1`, y).map((r) => ({ ...r, profit: r.net - r.cogs }));
    return { subtitle: `Year ${y}`, columns: [{ key: 'month', label: 'Month', type: T }, { key: 'bills', label: 'Bills', type: I }, { key: 'gross', label: 'Sales', type: M }, { key: 'discount', label: 'Discount', type: M }, { key: 'net', label: 'Net sales', type: M }, { key: 'cogs', label: 'Cost of goods', type: M, cost: true }, { key: 'profit', label: 'Gross profit', type: M, cost: true }], rows, totals: sum(rows, ['bills', 'gross', 'discount', 'net', 'cogs', 'profit']) }; } },
  yearlySales: { title: 'Yearly sales', run(db) {
    const rows = db.all(`SELECT substr(sale_date,1,4) AS year, COUNT(*) bills, SUM(subtotal) gross, SUM(discount) discount, SUM(total) net, SUM(cogs) cogs FROM sales_net WHERE status = 'posted' GROUP BY substr(sale_date,1,4) ORDER BY 1`).map((r) => ({ ...r, profit: r.net - r.cogs }));
    return { subtitle: 'All years', columns: [{ key: 'year', label: 'Year', type: T }, { key: 'bills', label: 'Bills', type: I }, { key: 'gross', label: 'Sales', type: M }, { key: 'discount', label: 'Discount', type: M }, { key: 'net', label: 'Net sales', type: M }, { key: 'cogs', label: 'Cost of goods', type: M, cost: true }, { key: 'profit', label: 'Gross profit', type: M, cost: true }], rows, totals: sum(rows, ['bills', 'gross', 'discount', 'net', 'cogs', 'profit']) }; } },
  productSales: { title: 'Product-wise sales and profit', run(db, p) { const { from, to, label } = range(p);
    const rows = db.all(`SELECT i.product_id id, p.name || CASE WHEN p.brand <> '' THEN ' (' || p.brand || ')' ELSE '' END || CASE WHEN p.size <> '' THEN ' ' || p.size ELSE '' END AS product, SUM(i.bottles) bottles, SUM(i.line_total) sales, SUM(i.line_cost) cogs
        FROM sale_items_net i JOIN sales_net s ON s.id = i.sale_id JOIN products p ON p.id = i.product_id WHERE s.status = 'posted' AND s.sale_date BETWEEN ? AND ? GROUP BY i.product_id ORDER BY sales DESC`, from, to)
      .map((r) => ({ ...r, profit: r.sales - r.cogs, margin: r.sales ? Math.round(((r.sales - r.cogs) / r.sales) * 1000) / 10 : 0 }));
    return { subtitle: label + ' (before bill-level discounts)', columns: [{ key: 'product', label: 'Product', type: T }, { key: 'bottles', label: 'Bottles sold', type: I }, { key: 'sales', label: 'Sales', type: M }, { key: 'cogs', label: 'Cost of goods', type: M, cost: true }, { key: 'profit', label: 'Profit', type: M, cost: true }, { key: 'margin', label: 'Margin %', type: T, cost: true }], rows, totals: sum(rows, ['bottles', 'sales', 'cogs', 'profit']) }; } },
  brandSales: { title: 'Brand-wise sales', run(db, p) { const { from, to, label } = range(p);
    const rows = db.all(`SELECT CASE WHEN p.brand = '' THEN '(no brand)' ELSE p.brand END AS brand, SUM(i.bottles) bottles, SUM(i.line_total) sales, SUM(i.line_cost) cogs FROM sale_items_net i JOIN sales_net s ON s.id = i.sale_id JOIN products p ON p.id = i.product_id
        WHERE s.status = 'posted' AND s.sale_date BETWEEN ? AND ? GROUP BY p.brand COLLATE NOCASE ORDER BY sales DESC`, from, to).map((r) => ({ ...r, profit: r.sales - r.cogs }));
    return { subtitle: label, columns: [{ key: 'brand', label: 'Brand', type: T }, { key: 'bottles', label: 'Bottles sold', type: I }, { key: 'sales', label: 'Sales', type: M }, { key: 'cogs', label: 'Cost of goods', type: M, cost: true }, { key: 'profit', label: 'Profit', type: M, cost: true }], rows, totals: sum(rows, ['bottles', 'sales', 'cogs', 'profit']) }; } },
  retailVsWholesale: { title: 'Retail vs wholesale', run(db, p) { const { from, to, label } = range(p);
    const rows = db.all(`SELECT CASE bill_type WHEN 'wholesale' THEN 'Wholesale' ELSE 'Retail' END AS type, COUNT(*) bills, SUM(total) net, SUM(cogs) cogs FROM sales_net WHERE status = 'posted' AND sale_date BETWEEN ? AND ? GROUP BY bill_type`, from, to).map((r) => ({ ...r, profit: r.net - r.cogs }));
    return { subtitle: label, columns: [{ key: 'type', label: 'Type', type: T }, { key: 'bills', label: 'Bills', type: I }, { key: 'net', label: 'Net sales', type: M }, { key: 'cogs', label: 'Cost of goods', type: M, cost: true }, { key: 'profit', label: 'Gross profit', type: M, cost: true }], rows, totals: sum(rows, ['bills', 'net', 'cogs', 'profit']) }; } },
  customerSales: { title: 'Customer-wise sales', run(db, p) { const { from, to, label } = range(p);
    const rows = db.all(`SELECT c.name AS customer, c.phone, COUNT(*) bills, SUM(s.total) total, SUM(s.paid) paid, SUM(s.remaining) credit FROM sales_net s JOIN customers c ON c.id = s.customer_id WHERE s.status = 'posted' AND s.sale_date BETWEEN ? AND ? GROUP BY s.customer_id ORDER BY total DESC`, from, to);
    return { subtitle: label, columns: [{ key: 'customer', label: 'Customer', type: T }, { key: 'phone', label: 'Phone', type: T }, { key: 'bills', label: 'Bills', type: I }, { key: 'total', label: 'Total', type: M }, { key: 'paid', label: 'Received', type: M }, { key: 'credit', label: 'Udhaar', type: M }], rows, totals: sum(rows, ['bills', 'total', 'paid', 'credit']) }; } },
  expenses: { title: 'Expenses', run(db, p) { const { from, to, label } = range(p);
    const rows = db.all(`SELECT x.expense_date AS date, x.voucher_no AS voucher, c.name AS category, x.description, x.method, x.amount FROM expenses x JOIN expense_categories c ON c.id = x.category_id WHERE x.status = 'posted' AND x.expense_date BETWEEN ? AND ? ORDER BY x.expense_date, x.id`, from, to);
    return { subtitle: label, columns: [{ key: 'date', label: 'Date', type: T }, { key: 'voucher', label: 'Voucher', type: T }, { key: 'category', label: 'Category', type: T }, { key: 'description', label: 'Description', type: T }, { key: 'method', label: 'Paid by', type: T }, { key: 'amount', label: 'Amount', type: M }], rows, totals: sum(rows, ['amount']) }; } },
  purchases: { title: 'Purchases', run(db, p) { const { from, to, label } = range(p);
    const rows = db.all(`SELECT pu.purchase_date AS date, pu.purchase_no AS no, s.name AS supplier, pu.supplier_invoice_no AS invoice, CASE pu.kind WHEN 'return' THEN 'Return' ELSE 'Purchase' END AS kind,
        CASE pu.kind WHEN 'return' THEN -pu.subtotal ELSE pu.subtotal END AS total, pu.paid, pu.remaining FROM purchases pu JOIN suppliers s ON s.id = pu.supplier_id WHERE pu.status = 'posted' AND pu.purchase_date BETWEEN ? AND ? ORDER BY pu.purchase_date, pu.id`, from, to);
    return { subtitle: label, columns: [{ key: 'date', label: 'Date', type: T }, { key: 'no', label: 'No.', type: T }, { key: 'supplier', label: 'Supplier', type: T }, { key: 'invoice', label: 'Supplier invoice', type: T }, { key: 'kind', label: 'Type', type: T }, { key: 'total', label: 'Total', type: M }, { key: 'paid', label: 'Paid / refunded', type: M }, { key: 'remaining', label: 'Remaining', type: M }], rows, totals: sum(rows, ['total', 'paid', 'remaining']) }; } },
  suppliers: { title: 'Supplier balances', run(db) { const parties = require('./parties');
    const rows = parties.list(db, 'supplier', { includeInactive: true }).map((s) => { const l = parties.ledger(db, 'supplier', s.id).summary; return { supplier: s.name, phone: s.phone, opening: l.opening, purchases: l.totalBilled, payments: l.totalPayments, balance: l.balance }; });
    return { subtitle: 'What you owe each supplier', columns: [{ key: 'supplier', label: 'Supplier', type: T }, { key: 'phone', label: 'Phone', type: T }, { key: 'opening', label: 'Opening', type: M }, { key: 'purchases', label: 'Total purchases', type: M }, { key: 'payments', label: 'Total payments', type: M }, { key: 'balance', label: 'You owe', type: M }], rows, totals: sum(rows, ['opening', 'purchases', 'payments', 'balance']) }; } },
  customers: { title: 'Customer ledger summary', run(db) { const parties = require('./parties');
    const rows = parties.list(db, 'customer', { includeInactive: true }).map((s) => { const l = parties.ledger(db, 'customer', s.id).summary; return { customer: s.name, phone: s.phone, opening: l.opening, purchases: l.totalBilled, payments: l.totalPayments, balance: l.balance }; });
    return { subtitle: 'What each customer owes you (positive) or has paid in advance (negative)', columns: [{ key: 'customer', label: 'Customer', type: T }, { key: 'phone', label: 'Phone', type: T }, { key: 'opening', label: 'Opening', type: M }, { key: 'purchases', label: 'Total purchases', type: M }, { key: 'payments', label: 'Total payments', type: M }, { key: 'balance', label: 'Balance', type: M }], rows, totals: sum(rows, ['opening', 'purchases', 'payments', 'balance']) }; } },
  stock: { title: 'Stock report', run(db) { const units = require('./units');
    const rows = db.all('SELECT * FROM products WHERE is_active = 1 ORDER BY name COLLATE NOCASE').map((r) => { const pk = { bottlesPerPack: r.bottles_per_pack, bottlesPerCarton: r.bottles_per_carton, bottlesPerCrate: r.bottles_per_crate };
      return { product: [r.name, r.brand && `(${r.brand})`, r.size].filter(Boolean).join(' '), category: r.category, stock: units.breakdown(pk, r.stock_qty).text, bottles: r.stock_qty, cost: r.cost_price, value: r.stock_qty * r.cost_price, retailValue: r.stock_qty * r.retail_price }; });
    return { subtitle: 'Active products', columns: [{ key: 'product', label: 'Product', type: T }, { key: 'category', label: 'Category', type: T }, { key: 'stock', label: 'Stock', type: T }, { key: 'bottles', label: 'Bottles', type: I }, { key: 'cost', label: 'Cost / bottle', type: M, cost: true }, { key: 'value', label: 'Value at cost', type: M, cost: true }, { key: 'retailValue', label: 'Value at retail', type: M }], rows, totals: sum(rows, ['bottles', 'value', 'retailValue']) }; } },
  lowStock: { title: 'Low-stock report', run(db) { const units = require('./units');
    const rows = db.all('SELECT * FROM products WHERE is_active = 1 AND (stock_qty = 0 OR (low_stock_alert > 0 AND stock_qty <= low_stock_alert)) ORDER BY stock_qty, name COLLATE NOCASE').map((r) => ({ product: [r.name, r.brand && `(${r.brand})`, r.size].filter(Boolean).join(' '), stock: units.breakdown({ bottlesPerPack: r.bottles_per_pack, bottlesPerCarton: r.bottles_per_carton, bottlesPerCrate: r.bottles_per_crate }, r.stock_qty).text, bottles: r.stock_qty, alert: r.low_stock_alert, status: r.stock_qty === 0 ? 'Out of stock' : 'Low' }));
    return { subtitle: 'Products at or below their alert level, and products that are out of stock', columns: [{ key: 'product', label: 'Product', type: T }, { key: 'stock', label: 'Stock', type: T }, { key: 'bottles', label: 'Bottles', type: I }, { key: 'alert', label: 'Alert at', type: I }, { key: 'status', label: 'Status', type: T }], rows }; } },
  dailySheet: { title: 'Daily sheet', run(db, p) { const d = p?.date || new Date().toISOString().slice(0, 10); const sh = dailySheet(db, d);
    const rows = [{ item: 'Opening cash', amount: sh.openingCash }, ...sh.cashRows.map((r) => ({ item: r.label, amount: r.amount })), { item: 'CLOSING CASH', amount: sh.closingCash }, { item: '', amount: null },
      { item: `Bills made today (${sh.totalBills})`, amount: sh.billsTotal }, { item: 'of which on credit (udhaar)', amount: sh.creditSales }, { item: 'Customer payments received (all methods)', amount: sh.customerPayments },
      { item: 'Supplier payments (all methods)', amount: sh.supplierPayments }, { item: 'Purchases (net of returns)', amount: sh.purchases }, { item: 'Total expenses of the day (all methods)', amount: sh.expenses }, { item: 'Bank deposits', amount: sh.bankDeposits }, { item: 'Bank withdrawals', amount: sh.bankWithdrawals },
      { item: 'Gross profit', amount: sh.grossProfit, costRow: true }, { item: 'Net operating profit', amount: sh.netOperatingProfit, costRow: true }];
    return { subtitle: `Date ${d}`, columns: [{ key: 'item', label: 'Item', type: T }, { key: 'amount', label: 'Amount', type: M }], rows }; } },
  profitLoss: { title: 'Profit and loss', run(db, p) { const { from, to, label } = range(p); const pl = profitLoss(db, { from, to }); const b = balances(db, to === '9999-12-31' ? new Date().toISOString().slice(0, 10) : to);
    const rows = [['Retail sales', pl.retailSales], ['Wholesale sales', pl.wholesaleSales], ['Total sales', pl.totalSales], ['Less: sales returns (cancelled bills)', -pl.salesReturns], ['Less: discounts', -pl.discounts], ['Net sales', pl.netSales], ['Cost of goods sold', -pl.cogs], ['GROSS PROFIT', pl.grossProfit],
      ...pl.expensesByCategory.map((c) => ['Expense: ' + c.category, -c.amount]), ['Total expenses', -pl.expenses], ['NET OPERATING PROFIT', pl.netOperatingProfit], ['Stock loss and damage', -pl.other.stockLossAndDamage], ['Inventory revaluation', -pl.other.inventoryRevaluation], ['Balance adjustments and write-offs', -pl.other.balanceAdjustments], ['NET PROFIT AFTER OTHER ITEMS', pl.netProfit],
      ['', null], ['For information: purchases (net of returns)', pl.netPurchases], ['Customers owe you', b.customerOutstanding], ['You owe suppliers', b.supplierPayable], ['Cash in hand', b.cash], ...b.banks.map((x) => ['Bank: ' + x.name, x.balance]), ['Stock value (at cost)', b.stockValue]].map(([item, amount]) => ({ item, amount }));
    return { subtitle: label, columns: [{ key: 'item', label: 'Item', type: T }, { key: 'amount', label: 'Amount', type: M }], rows }; } },
};
const LIST = Object.entries(REPORTS).map(([id, r]) => ({ id, title: r.title }));

/** Run a report. Cost, profit and margin columns are removed for users who may not see cost prices. */
function run(db, id, params, { canCost = true } = {}) {
  const r = REPORTS[id]; if (!r) { const e = new Error('Unknown report'); e.code = 'NOT_FOUND'; throw e; }
  const t = r.run(db, params || {}); const hide = canCost ? [] : t.columns.filter((c) => c.cost).map((c) => c.key);
  return { id, title: r.title, subtitle: t.subtitle, columns: t.columns.filter((c) => !hide.includes(c.key)), rows: t.rows.filter((row) => canCost || !row.costRow).map((row) => { const o = { ...row }; hide.forEach((k) => delete o[k]); delete o.costRow; return o; }), totals: t.totals ? Object.fromEntries(Object.entries(t.totals).filter(([k]) => !hide.includes(k))) : null };
}
module.exports.REPORT_LIST = LIST; module.exports.run = run;
