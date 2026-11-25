// Money formatting. Pure, no DOM. Amounts are integer paise.
export function fmtNum(paise) {
  if (!Number.isInteger(paise)) return '\u2014';
  const neg = paise < 0, a = Math.abs(paise);
  return `${neg ? '-' : ''}${Math.floor(a / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${String(a % 100).padStart(2, '0')}`;
}
export const fmtRs = (paise) => (Number.isInteger(paise) ? `Rs. ${fmtNum(paise)}` : '\u2014');
/** What a balance means in words, from the shop's point of view. */
export function balanceWords(paise, type = 'customer') {
  if (paise === 0) return 'Nothing due';
  if (type === 'customer') return paise > 0 ? `Owes you ${fmtRs(paise)}` : `Advance ${fmtRs(-paise)}`;
  return paise > 0 ? `You owe ${fmtRs(paise)}` : `Advance paid ${fmtRs(-paise)}`;
}
