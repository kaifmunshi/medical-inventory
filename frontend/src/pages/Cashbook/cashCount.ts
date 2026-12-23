export const denominations = [500, 200, 100, 50, 20, 10, 5, 2, 1, 0.5]
export type Counts = Record<number, string>

export function countCash(counts: Counts, closing?: number) {
  let paise = 0
  let started = false
  for (const value of denominations) {
    const count = counts[value]
    if (!count) continue
    if (!/^\d{1,7}$/.test(count)) throw new Error('Invalid quantity')
    started = true
    paise += value * 100 * Number(count)
  }
  const difference = started && closing != null && Number.isFinite(closing)
    ? paise - Math.round(closing * 100)
    : null
  return { started, total: paise / 100, difference: difference === null ? null : difference / 100 }
}
