type Entry = { id: number | string; created_at: string; entry_type: string; amount: number }
type Day = { opening_balance: number; closing_balance: number; summary: { net_change: number } }

export function bookBalances(rows: Entry[], dates: string[], initial?: number): Record<string, Day> {
  const result: Record<string, Day> = {}
  if (initial == null || !Number.isFinite(initial)) return result
  const openings = new Map<string, Entry>()
  const changes = new Map<string, number>()
  for (const row of rows) {
    const date = String(row.created_at).slice(0, 10)
    const type = String(row.entry_type).toUpperCase()
    if (type === 'OPENING') {
      const last = openings.get(date)
      if (!last || row.created_at > last.created_at ||
        (row.created_at === last.created_at && Number(row.id) > Number(last.id))) openings.set(date, row)
      continue
    }
    const sign = type === 'RECEIPT' || type === 'LOAN_REPAYMENT' ? 1 : -1
    changes.set(date, (changes.get(date) ?? 0) + sign * Math.round(row.amount * 100))
  }
  let balance = Math.round(initial * 100)
  for (const date of dates) {
    const anchor = openings.get(date)
    if (anchor) balance = Math.round(anchor.amount * 100)
    const net = changes.get(date) ?? 0
    result[date] = { opening_balance: balance / 100, closing_balance: (balance + net) / 100, summary: { net_change: net / 100 } }
    balance += net
  }
  return result
}
