'use strict';
/** Business dates are LOCAL (Pakistan) calendar dates, YYYY-MM-DD. Timestamps in the database are UTC. */
const p2 = (n) => String(n).padStart(2, '0');
const localDate = (d = new Date()) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
const today = () => localDate(new Date());
/** { from, to } (inclusive) for a day 'YYYY-MM-DD' or a month 'YYYY-MM'. */
function range(mode, value) {
  if (mode === 'month') {
    const [y, m] = value.split('-').map(Number); const last = new Date(y, m, 0).getDate();
    return { from: `${y}-${p2(m)}-01`, to: `${y}-${p2(m)}-${p2(last)}` };
  }
  return { from: value, to: value };
}
module.exports = { localDate, today, range };
