import type { Bill } from '../../services/billing'
import type { Customer } from '../../lib/types'

type EditMode = 'cash' | 'online' | 'split' | 'credit'
type EditSplitCombination = 'cash-online' | 'cash-credit' | 'online-credit' | 'cash-online-credit'
function nowLocalDateInput() {
  const d = new Date()
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function toLocalDateInput(v?: string | null) {
  const s = String(v || '').trim()
  if (!s) return nowLocalDateInput()
  const normalized = s.replace(' ', 'T')
  return normalized.length >= 10 ? normalized.slice(0, 10) : normalized
}

function normalizeDateInput(v: string) {
  const s = String(v || '').trim()
  if (!s) return ''
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s
  if (s.length >= 10) return s.slice(0, 10)
  return s
}

export function isPastFinancialYear(v?: string | null) {
  const billDate = normalizeDateInput(String(v || ''))
  if (!/^\d{4}-\d{2}-\d{2}$/.test(billDate)) return false
  const today = new Date()
  const currentYearStart = today.getMonth() >= 3 ? today.getFullYear() : today.getFullYear() - 1
  return billDate < `${currentYearStart}-04-01`
}

function round2(n: number) {
  return Math.round(n * 100) / 100
}

function inferEditPaymentShape(bill: Bill): { mode: EditMode; splitCombination: EditSplitCombination } {
  const rawMode = String(bill?.payment_mode || 'cash').toLowerCase()
  const baseMode: EditMode =
    rawMode === 'online' || rawMode === 'split' || rawMode === 'credit'
      ? rawMode
      : 'cash'
  const cash = round2(Math.max(0, Number(bill?.payment_cash || 0)))
  const online = round2(Math.max(0, Number(bill?.payment_online || 0)))
  const total = round2(Math.max(0, Number(bill?.total_amount || 0)))
  const paid = round2(Math.max(0, Number(bill?.paid_amount ?? cash + online)))
  const writeoff = round2(Math.max(0, Number(bill?.writeoff_amount || 0)))
  const credit = round2(Math.max(0, total - paid - writeoff))

  let splitCombination: EditSplitCombination = 'cash-online'
  if (credit > 0.009) {
    if (cash > 0.009 && online <= 0.009) splitCombination = 'cash-credit'
    if (online > 0.009 && cash <= 0.009) splitCombination = 'online-credit'
    if (cash > 0.009 && online > 0.009) splitCombination = 'cash-online-credit'
  }

  const mode =
    (baseMode === 'cash' || baseMode === 'online') && credit > 0.009 && (cash > 0.009 || online > 0.009)
      ? 'split'
      : baseMode

  return { mode, splitCombination }
}

function extractFreeNotes(raw: string): string {
  const lines = String(raw || '').split(/\r?\n/)
  const first = String(lines[0] || '').trim()
  if (!/^customer\s*:/i.test(first)) return String(raw || '')
  return lines.slice(1).join('\n').trim()
}

function parseCustomerFromNotes(raw: string): Customer | null {
  const first = String(String(raw || '').split(/\r?\n/)[0] || '').trim()
  const m = /^customer\s*:\s*(.+)$/i.exec(first)
  if (!m) return null
  const parts = String(m[1] || '')
    .split('|')
    .map((x) => x.trim())
    .filter(Boolean)
  const name = String(parts[0] || '').trim()
  if (!name) return null
  const phone = String(parts[1] || '').trim() || null
  const address = parts.slice(2).join(' | ').trim() || null
  return {
    id: -1,
    name,
    phone,
    address_line: address,
  }
}

export function billIsCreditLike(bill: Bill) {
  const status = String(bill?.payment_status || '').toUpperCase()
  const pending = Number(bill?.total_amount || 0) - Number(bill?.paid_amount || 0) - Number(bill?.writeoff_amount || 0)
  return Boolean(bill?.is_credit) || String(bill?.payment_mode || '').toLowerCase() === 'credit' || status === 'UNPAID' || status === 'PARTIAL' || pending > 0.0001
}

export function billItemsMatchPayload(bill: Bill, payloadItems: Array<{ item_id: number; quantity: number; custom_unit_price?: number }>) {
  const fromBill = (bill?.items || []).map((it) => ({
    item_id: Number(it.item_id),
    quantity: Number(it.quantity || 0),
    custom_unit_price: round2(Number(it.quantity || 0) > 0 ? Number(it.line_total || 0) / Number(it.quantity || 0) : Number(it.mrp || 0)),
  }))
  const normalize = (rows: Array<{ item_id: number; quantity: number; custom_unit_price?: number }>) =>
    rows
      .map((it) => [Number(it.item_id), Number(it.quantity || 0), round2(Number(it.custom_unit_price || 0))] as const)
      .sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2])
  return JSON.stringify(normalize(fromBill)) === JSON.stringify(normalize(payloadItems))
}

export function editLineTotal(line: PricedRow) {
  const qty = Number(line.quantity || 0)
  const unit = round2(Number(line.custom_unit_price || 0))
  if (
    line.persisted_line_total != null
    && Number(line.persisted_quantity || 0) === qty
    && round2(Number(line.persisted_unit_price || 0)) === unit
  ) {
    return round2(Number(line.persisted_line_total || 0))
  }
  return round2(unit * qty)
}


type PricedRow = {
  quantity: number
  custom_unit_price: number
  persisted_quantity?: number
  persisted_unit_price?: number
  persisted_line_total?: number
}

export function editDraft(bill: Bill) {
  const original: Record<number, number> = {}
  for (const line of bill.items) original[line.item_id] = (original[line.item_id] || 0) + line.quantity
  const rows = bill.items.map((line) => {
    const unit = line.quantity ? round2(line.line_total / line.quantity) : line.mrp
    return {
      ...line,
      name: line.item_name,
      category_filter_id: line.category_id,
      stock: Number(line.stock || 0) + original[line.item_id],
      custom_unit_price: unit,
      item_discount_percent: line.mrp ? round2(Math.max(0, (1 - unit / line.mrp) * 100)) : 0,
      persisted_quantity: line.quantity,
      persisted_unit_price: unit,
      persisted_line_total: line.line_total,
    }
  })
  const customer = parseCustomerFromNotes(bill.notes)
  return {
    rows, original,
    customer: bill.customer_id ? { ...customer, name: bill.customer_name || customer?.name || `Customer #${bill.customer_id}`, id: bill.customer_id } : customer,
    notes: extractFreeNotes(bill.notes),
    date: toLocalDateInput(bill.date_time),
    total: round2(bill.original_total_amount ?? (bill.total_amount + (bill.credit_return_total || 0))),
    ...inferEditPaymentShape(bill),
  }
}
