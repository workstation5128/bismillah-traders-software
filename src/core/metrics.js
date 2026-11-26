'use strict';
/** Dashboard figures. Each is computed from posted records only; a figure whose module is not built yet is null. */
const dates = require('./dates');
const parties = require('./parties');
const products = require('./products');
const reports = require('./reports');

function dashboard(db, mode, value, { canCost }) {
  const { from, to } = dates.range(mode, value);
  const s = db.get(`SELECT COUNT(*) bills, COALESCE(SUM(total),0) sales, COALESCE(SUM(remaining),0) udhaar FROM sales_net WHERE status = 'posted' AND sale_date BETWEEN ? AND ?`, from, to);
  // Cash that actually reached the cash drawer from customers in the period (bills paid in cash + receipts), net of cancellations.
  const cash = db.get(`SELECT COALESCE(SUM(l.debit - l.credit),0) v FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id JOIN accounts a ON a.id = l.account_id
                        WHERE a.code = '1000' AND e.source_type IN ('sale','receipt','sale_return') AND e.entry_date BETWEEN ? AND ?`, from, to).v;
  const recent = db.all(`SELECT s.id, s.invoice_no AS invoiceNo, s.sale_ts AS timestamp, s.total, s.status, s.remaining, c.name AS customerName
                           FROM sales_net s JOIN customers c ON c.id = s.customer_id ORDER BY s.id DESC LIMIT 8`);
  const pl = reports.profitLoss(db, { from, to }); const bal = reports.balances(db, to);
  return {
    metrics: {
      sales: s.sales, bills: s.bills, cashReceived: cash, udhaar: s.udhaar,
      customerOutstanding: parties.totalOutstanding(db, 'customer'), supplierPayable: parties.totalOutstanding(db, 'supplier'),
      purchases: db.get(`SELECT COALESCE(SUM(CASE WHEN kind='purchase' THEN subtotal ELSE -subtotal END),0) v FROM purchases WHERE status = 'posted' AND purchase_date BETWEEN ? AND ?`, from, to).v, grossProfit: canCost ? pl.grossProfit : null, expenses: pl.expenses, netProfit: canCost ? pl.netOperatingProfit : null, bankBalance: bal.bankTotal,
      stockValue: canCost ? products.stockValue(db) : null,
    },
    lowStock: products.lowStock(db), recentBills: recent,
  };
}
module.exports = { dashboard };
