import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Autocomplete,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  IconButton,
  MenuItem,
  Paper,
  Stack,
  TextField,
  Typography,
} from '@mui/material'
import CloseIcon from '@mui/icons-material/Close'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useToast } from '../ui/Toaster'
import { listBillingItemsPage } from '../../services/inventory'
import { createCustomer, fetchCustomers } from '../../services/customers'
import { mapBillCustomer, updateBill } from '../../services/billing'
import { openPack } from '../../services/lots'
import { fetchCategories } from '../../services/products'
import type { Customer } from '../../lib/types'
import { PRODUCT_SEARCH_DEBOUNCE_MS, PRODUCT_SEARCH_MIN_CHARS, PRODUCT_SEARCH_PROMPT } from '../../lib/constants'
import BillPaymentsPanel from './BillPaymentsPanel'
import { useUserSession } from '../session/UserSessionProvider'

type EditMode = 'cash' | 'online' | 'split' | 'credit'
type EditSplitCombination = 'cash-online' | 'cash-credit' | 'online-credit' | 'cash-online-credit'
type EditLine = {
  item_id: number
  item_name: string
  brand?: string | null
  expiry_date?: string | null
  mrp: number
  quantity: number
  custom_unit_price: number
  item_discount_percent: number
  persisted_line_total?: number
  persisted_quantity?: number
  persisted_unit_price?: number
  original_quantity?: number
  stock?: number
  inventory_lot_id?: number | null
  opened_from_lot_id?: number | null
  is_loose_stock?: boolean
  stock_unit_label?: string | null
  parent_unit_name?: string | null
  child_unit_name?: string | null
  conversion_qty?: number | null
  loose_sale_enabled?: boolean
  existed_in_bill?: boolean
}

function money(n: number | string | undefined | null) {
  const v = Number(n || 0)
  return v.toFixed(2)
}

function formatExpiry(exp?: string | null) {
  if (!exp) return '-'
  const s = String(exp)
  const iso = s.length > 10 ? s.slice(0, 10) : s
  const [y, m, d] = iso.split('-')
  if (!y || !m || !d) return iso
  return `${d}-${m}-${y}`
}

function toIsoDateOnly(exp?: string | null) {
  if (!exp) return ''
  const s = String(exp)
  return s.length > 10 ? s.slice(0, 10) : s
}

function usesUnitSplit(it: any) {
  return Boolean(it?.loose_sale_enabled || it?.is_loose_stock)
}

function itemKindLabel(it: any) {
  if (!usesUnitSplit(it)) return ''
  return it?.is_loose_stock ? 'Loose' : 'Pack'
}

function itemUnitLabel(it: any) {
  if (!usesUnitSplit(it)) return ''
  return String(
    it?.stock_unit_label ||
    (it?.is_loose_stock ? it?.child_unit_name : it?.parent_unit_name) ||
    (it?.is_loose_stock ? 'Unit' : 'Pack')
  )
}

function itemStockText(it: any) {
  const unit = itemUnitLabel(it)
  return `${Number(it?.stock || 0)}${unit ? ` ${unit}` : ''}`
}

function editItemStockMeta(it: any, reservedElsewhere = 0) {
  if (it?.stock === undefined) return itemKindLabel(it)
  const remaining = Math.max(
    0,
    Number(it.stock || 0)
      + Number(it.original_quantity || 0)
      - Number(it.quantity || 0)
      - Number(reservedElsewhere || 0),
  )
  return `stock: ${itemStockText({ ...it, stock: remaining })}`
}

function canOpenForLoose(it: any) {
  return Boolean(
    it &&
    !it.is_loose_stock &&
    it.loose_sale_enabled &&
    (it.inventory_lot_id || it.id) &&
    Number(it.stock || 0) > 0
  )
}

function findOpenedLooseItem(rows: any[], parent: any, looseItemId?: number | null) {
  if (looseItemId) {
    const byId = rows.find((row) => Number(row?.id) === Number(looseItemId))
    if (byId) return byId
  }
  const nameKey = String(parent?.name || '').trim().toLowerCase()
  const brandKey = String(parent?.brand || '').trim().toLowerCase()
  return rows.find((row) => (
    Boolean(row?.is_loose_stock) &&
    Number(row?.stock || 0) > 0 &&
    String(row?.name || '').trim().toLowerCase() === nameKey &&
    String(row?.brand || '').trim().toLowerCase() === brandKey
  )) || null
}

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

function isPastFinancialYear(v?: string | null) {
  const billDate = normalizeDateInput(String(v || ''))
  if (!/^\d{4}-\d{2}-\d{2}$/.test(billDate)) return false
  const today = new Date()
  const currentYearStart = today.getMonth() >= 3 ? today.getFullYear() : today.getFullYear() - 1
  return billDate < `${currentYearStart}-04-01`
}

function round2(n: number) {
  return Math.round(n * 100) / 100
}

function inferEditPaymentShape(bill: any): { mode: EditMode; splitCombination: EditSplitCombination } {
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

function parseNumText(v: string): number | '' {
  const s = String(v ?? '').trim()
  if (!s) return ''
  const n = Number(s)
  return Number.isFinite(n) ? n : ''
}

function blurOnWheel(e: any) {
  e.currentTarget.blur()
}

function extractFreeNotes(raw: string): string {
  const lines = String(raw || '').split(/\r?\n/)
  const first = String(lines[0] || '').trim()
  if (!/^customer\s*:/i.test(first)) return String(raw || '')
  return lines.slice(1).join('\n').trim()
}

function buildCustomerNote(c: Customer | null): string {
  if (!c) return ''
  const parts: string[] = [String(c.name || '').trim()]
  if (c.phone) parts.push(String(c.phone).trim())
  if (c.address_line) parts.push(String(c.address_line).trim())
  return `Customer: ${parts.filter(Boolean).join(' | ')}`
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

function normText(v: any): string {
  return String(v || '').trim().toLowerCase()
}

function customerIdentity(c: Customer | null | undefined): string {
  if (!c) return ''
  const idNum = Number((c as any).id)
  if (Number.isFinite(idNum) && idNum > 0) return `id:${idNum}`
  return `tmp:${normText(c.name)}|${normText(c.phone)}|${normText(c.address_line)}`
}

function billIsCreditLike(bill: any) {
  const status = String(bill?.payment_status || '').toUpperCase()
  const pending = Number(bill?.total_amount || 0) - Number(bill?.paid_amount || 0) - Number(bill?.writeoff_amount || 0)
  return Boolean(bill?.is_credit) || String(bill?.payment_mode || '').toLowerCase() === 'credit' || status === 'UNPAID' || status === 'PARTIAL' || pending > 0.0001
}

function billItemsMatchPayload(bill: any, payloadItems: Array<{ item_id: number; quantity: number; custom_unit_price?: number }>) {
  const fromBill = (bill?.items || []).map((it: any) => ({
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

function editLineTotal(line: EditLine) {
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

const GRID_INPUT_SX = {
  '& .MuiInputBase-root': {
    height: 38,
  },
} as const

function distributeEditLinesByFinal(lines: EditLine[], targetFinal: number): EditLine[] {
  const safeTarget = round2(Math.max(0, Number(targetFinal || 0)))
  const active = lines
    .map((r, idx) => ({ r, idx }))
    .filter(({ r }) => Number(r.item_id) > 0 && Number(r.quantity) > 0)
  if (active.length === 0) return lines

  const currentLineTotal = round2(
    active.reduce((s, { r }) => s + Number(r.quantity || 0) * Number(r.custom_unit_price || 0), 0)
  )
  const mrpLineTotal = round2(
    active.reduce((s, { r }) => s + Number(r.quantity || 0) * Number(r.mrp || 0), 0)
  )
  const baseTotal = currentLineTotal > 0 ? currentLineTotal : mrpLineTotal
  if (baseTotal <= 0) return lines

  const factor = safeTarget / baseTotal
  let running = 0

  const next = lines.map((row, rowIdx) => {
    const hit = active.find((x) => x.idx === rowIdx)
    if (!hit) return row
    const qty = Math.max(1, Math.floor(Number(row.quantity || 0)))
    const baseUnit = currentLineTotal > 0 ? Number(row.custom_unit_price || 0) : Number(row.mrp || 0)
    const unit = round2(Math.max(0, baseUnit * factor))
    running = round2(running + unit * qty)
    const mrp = Number(row.mrp || 0)
    const pct = mrp > 0 ? ((mrp - unit) / mrp) * 100 : 0
    const safePct = Math.min(100, Math.max(0, pct))
    return {
      ...row,
      custom_unit_price: unit,
      item_discount_percent: round2(safePct),
      persisted_line_total: undefined,
      persisted_quantity: undefined,
      persisted_unit_price: undefined,
    }
  })

  const lastIdx = active[active.length - 1].idx
  const lastRow = next[lastIdx]
  const lastQty = Math.max(1, Math.floor(Number(lastRow.quantity || 0)))
  const residual = round2(safeTarget - running)
  if (Math.abs(residual) > 0.0001) {
    const adjusted = round2(Math.max(0, Number(lastRow.custom_unit_price || 0) + residual / lastQty))
    const mrp = Number(lastRow.mrp || 0)
    const pct = mrp > 0 ? ((mrp - adjusted) / mrp) * 100 : 0
    const safePct = Math.min(100, Math.max(0, pct))
    next[lastIdx] = {
      ...lastRow,
      custom_unit_price: adjusted,
      item_discount_percent: round2(safePct),
      persisted_line_total: undefined,
      persisted_quantity: undefined,
      persisted_unit_price: undefined,
    }
  }

  const weightedTotal = next.reduce(
    (sum, row, idx) => active.some((entry) => entry.idx === idx)
      ? sum + Number(row.custom_unit_price || 0) * Number(row.quantity || 0)
      : sum,
    0
  )
  let allocated = 0
  active.forEach(({ idx }, activeIndex) => {
    const row = next[idx]
    const exactLineTotal = activeIndex === active.length - 1
      ? round2(Math.max(0, safeTarget - allocated))
      : weightedTotal > 0
        ? round2(safeTarget * (Number(row.custom_unit_price || 0) * Number(row.quantity || 0)) / weightedTotal)
        : 0
    allocated = round2(allocated + exactLineTotal)
    next[idx] = {
      ...row,
      persisted_line_total: exactLineTotal,
      persisted_quantity: Number(row.quantity || 0),
      persisted_unit_price: Number(row.custom_unit_price || 0),
    }
  })

  return next
}

function roundNearest10(x: number) {
  return Math.round(Number(x || 0) / 10) * 10
}
function roundUp10(x: number) {
  return round2(Number(x || 0) + 10)
}
function roundDown10(x: number) {
  return round2(Math.max(0, Number(x || 0) - 10))
}

export default function BillEditDialog({
  open,
  bill,
  onClose,
  onSaved,
}: {
  open: boolean
  bill: any | null
  onClose: () => void
  onSaved?: (updated: any) => void | Promise<void>
}) {
  const toast = useToast()
  const queryClient = useQueryClient()
  const { currentUser } = useUserSession()

  const [editBillId, setEditBillId] = useState<number | null>(null)
  const [paymentPanelBill, setPaymentPanelBill] = useState<any | null>(null)
  const skipEditHydrateBillIdRef = useRef<number | null>(null)
  const [editItems, setEditItems] = useState<EditLine[]>([])
  const [editPaymentMode, setEditPaymentMode] = useState<EditMode>('cash')
  const [editOriginalPaymentMode, setEditOriginalPaymentMode] = useState<EditMode>('cash')
  const [editSplitCombination, setEditSplitCombination] = useState<EditSplitCombination>('cash-online')
  const [editCash, setEditCash] = useState<number>(0)
  const [editOnline, setEditOnline] = useState<number>(0)
  const [editNotes, setEditNotes] = useState<string>('')
  const [editDateTime, setEditDateTime] = useState<string>(nowLocalDateInput())
  const [editFinalAmount, setEditFinalAmount] = useState<number>(0)
  const [editCreditReturnTotal, setEditCreditReturnTotal] = useState<number>(0)
  const [editFinalManuallyEdited, setEditFinalManuallyEdited] = useState(false)
  const [editItemQuery, setEditItemQuery] = useState('')
  const [editCategoryId, setEditCategoryId] = useState<number | null>(null)
  const [debouncedEditItemQuery, setDebouncedEditItemQuery] = useState('')
  const [editPriceDraftByRow, setEditPriceDraftByRow] = useState<Record<number, string>>({})
  const [editDiscountDraftByRow, setEditDiscountDraftByRow] = useState<Record<number, string>>({})
  const [editSuggestionPage, setEditSuggestionPage] = useState(0)
  const [editCustomerQ, setEditCustomerQ] = useState('')
  const [editSelectedCustomer, setEditSelectedCustomer] = useState<Customer | null>(null)
  const [editAddCustomerOpen, setEditAddCustomerOpen] = useState(false)
  const [editNewCustomerName, setEditNewCustomerName] = useState('')
  const [editNewCustomerPhone, setEditNewCustomerPhone] = useState('')
  const [editNewCustomerAddress, setEditNewCustomerAddress] = useState('')
  const [editOpenLooseDraft, setEditOpenLooseDraft] = useState<any | null>(null)
  const [editOpenLooseQty, setEditOpenLooseQty] = useState('1')
  const [oldBillPasswordOpen, setOldBillPasswordOpen] = useState(false)
  const [zeroFinalConfirmOpen, setZeroFinalConfirmOpen] = useState(false)
  const [oldBillPassword, setOldBillPassword] = useState('')
  const editItemSearchTerm = editItemQuery.trim()
  const debouncedEditItemSearchTerm = debouncedEditItemQuery.trim()
  const hasEditCategoryFilter = editCategoryId != null
  const hasReadyEditSearchTerm = (
    editItemSearchTerm.length >= PRODUCT_SEARCH_MIN_CHARS &&
    debouncedEditItemSearchTerm.length >= PRODUCT_SEARCH_MIN_CHARS &&
    editItemSearchTerm === debouncedEditItemSearchTerm
  )
  const canSearchEditItems = (
    open &&
    (hasEditCategoryFilter || hasReadyEditSearchTerm)
  )
  const originalQuantityByItemId = useMemo(() => {
    const quantities = new Map<number, number>()
    for (const item of bill?.items || []) {
      const itemId = Number(item?.item_id || 0)
      if (!itemId) continue
      quantities.set(itemId, Number(quantities.get(itemId) || 0) + Number(item?.quantity || 0))
    }
    return quantities
  }, [bill])

  useEffect(() => {
    if (!open) {
      skipEditHydrateBillIdRef.current = null
      return
    }
    if (!bill?.id) return
    const nextBillId = Number(bill.id)
    setPaymentPanelBill(bill)
    if (skipEditHydrateBillIdRef.current === nextBillId) return
    skipEditHydrateBillIdRef.current = null
    const lines: EditLine[] = (bill.items || []).map((it: any) => {
      const mrp = Number(it.mrp || 0)
      const qty = Number(it.quantity || 0)
      const custom = qty > 0 ? round2(Number(it.line_total || 0) / qty) : mrp
      const pct = mrp > 0 ? ((mrp - custom) / mrp) * 100 : 0
      return {
        item_id: Number(it.item_id),
        item_name: String(it.item_name || it.name || `#${it.item_id}`),
        brand: it.brand ?? null,
        expiry_date: it.expiry_date ?? null,
        mrp,
        quantity: qty,
        custom_unit_price: custom,
        item_discount_percent: Number(Math.min(100, Math.max(0, pct)).toFixed(2)),
        persisted_line_total: round2(Number(it.line_total || 0)),
        persisted_quantity: qty,
        persisted_unit_price: custom,
        original_quantity: qty,
        inventory_lot_id: it.inventory_lot_id ?? null,
        opened_from_lot_id: it.opened_from_lot_id ?? null,
        is_loose_stock: Boolean(it.is_loose_stock),
        stock_unit_label: it.stock_unit_label ?? null,
        parent_unit_name: it.parent_unit_name ?? null,
        child_unit_name: it.child_unit_name ?? null,
        conversion_qty: it.conversion_qty ?? null,
        loose_sale_enabled: Boolean(it.loose_sale_enabled),
        existed_in_bill: true,
      }
    })
    const savedLinesTotal = round2(lines.reduce((sum, line) => sum + editLineTotal(line), 0))
    const creditReturnTotal = round2(Math.max(0, Number(bill.credit_return_total || 0)))
    const hasApiOriginalTotal = bill.original_total_amount != null && Number.isFinite(Number(bill.original_total_amount))
    const apiOriginalTotal = Number(bill.original_total_amount)
    const billedTotal = hasApiOriginalTotal
      ? round2(apiOriginalTotal)
      : creditReturnTotal > 0
        ? round2(Number(bill.total_amount || 0) + creditReturnTotal)
        : Number.isFinite(Number(bill.total_amount)) ? Number(bill.total_amount) : savedLinesTotal
    const legacyDifference = Math.abs(round2(billedTotal - savedLinesTotal))
    const reconciledLines = legacyDifference > 0.009 && legacyDifference <= 10.01
      ? distributeEditLinesByFinal(lines, billedTotal)
      : lines
    setEditBillId(Number(bill.id))
    setEditItems(reconciledLines)
    const paymentShape = inferEditPaymentShape(bill)
    setEditPaymentMode(paymentShape.mode)
    setEditOriginalPaymentMode(paymentShape.mode)
    setEditSplitCombination(paymentShape.splitCombination)
    setEditCash(Number(bill.payment_cash || 0))
    setEditOnline(Number(bill.payment_online || 0))
    setEditDateTime(toLocalDateInput(bill.date_time || bill.created_at))
    const rawNotes = String(bill.notes || '')
    const parsedCustomer = parseCustomerFromNotes(rawNotes)
    setEditNotes(extractFreeNotes(rawNotes))
    setEditSelectedCustomer(parsedCustomer)
    setEditCustomerQ(parsedCustomer?.name || '')
    setEditAddCustomerOpen(false)
    setEditNewCustomerName('')
    setEditNewCustomerPhone('')
    setEditNewCustomerAddress('')
    const sumByRows = round2(reconciledLines.reduce((s, it) => s + editLineTotal(it), 0))
    setEditFinalAmount(billedTotal)
    setEditCreditReturnTotal(creditReturnTotal)
    setEditFinalManuallyEdited(Math.abs(round2(billedTotal - sumByRows)) > 0.009)
    setEditItemQuery('')
    setDebouncedEditItemQuery('')
    setEditCategoryId(null)
    setEditPriceDraftByRow({})
    setEditDiscountDraftByRow({})
    setEditSuggestionPage(0)
    setEditOpenLooseDraft(null)
    setEditOpenLooseQty('1')
  }, [open, bill])

  const EDIT_SUGGESTIONS_PAGE_SIZE = 50
  useEffect(() => {
    if (!open || editItemSearchTerm.length < PRODUCT_SEARCH_MIN_CHARS) {
      setDebouncedEditItemQuery('')
      return undefined
    }
    const timer = window.setTimeout(() => {
      setDebouncedEditItemQuery(editItemSearchTerm)
    }, PRODUCT_SEARCH_DEBOUNCE_MS)
    return () => window.clearTimeout(timer)
  }, [open, editItemSearchTerm])

  const { data: editProductCategories = [] } = useQuery({
    queryKey: ['billing-product-categories'],
    queryFn: () => fetchCategories({ active_only: true }),
    enabled: open,
    staleTime: 5 * 60_000,
  })

  const qEditItems = useQuery({
    queryKey: ['edit-bill-items', debouncedEditItemSearchTerm, editCategoryId, editSuggestionPage],
    enabled: canSearchEditItems,
    queryFn: async ({ signal }) => {
      if (
        !open ||
        (!hasEditCategoryFilter && debouncedEditItemSearchTerm.length < PRODUCT_SEARCH_MIN_CHARS) ||
        (!hasEditCategoryFilter && editItemSearchTerm !== debouncedEditItemSearchTerm)
      ) {
        return { items: [], total: 0, next_offset: null }
      }
      try {
        return await listBillingItemsPage(
          hasReadyEditSearchTerm ? debouncedEditItemSearchTerm : '',
          EDIT_SUGGESTIONS_PAGE_SIZE,
          editSuggestionPage * EDIT_SUGGESTIONS_PAGE_SIZE,
          editCategoryId != null ? { category_id: Number(editCategoryId) } : undefined,
          { signal },
        )
      } catch (err: any) {
        if (err?.code === 'ERR_CANCELED' || err?.name === 'CanceledError') throw err
        const msg = err?.response?.data?.detail || err?.message || 'Failed to load products'
        toast.push(String(msg), 'error')
        throw err
      }
    },
    staleTime: 60_000,
    gcTime: 5 * 60_000,
    refetchOnWindowFocus: false,
    retry: false,
  })
  const { data: editCustomerOptions = [] } = useQuery({
    queryKey: ['edit-billing-customers', editCustomerQ],
    enabled: open,
    queryFn: () => fetchCustomers({ q: editCustomerQ }),
  })

  const editCustomerOptionsWithSelected = useMemo(() => {
    const out: Customer[] = []
    const seen = new Set<string>()
    const add = (c: Customer | null | undefined) => {
      if (!c) return
      const key = customerIdentity(c)
      if (!key || seen.has(key)) return
      seen.add(key)
      out.push(c)
    }
    add(editSelectedCustomer)
    for (const c of editCustomerOptions as Customer[]) add(c)
    return out
  }, [editCustomerOptions, editSelectedCustomer])

  useEffect(() => {
    if (!editSelectedCustomer) return
    const selectedKey = customerIdentity(editSelectedCustomer)
    if (!selectedKey.startsWith('tmp:')) return
    const selectedName = normText(editSelectedCustomer.name)
    if (!selectedName) return
    const matched = (editCustomerOptions as Customer[]).find((c) => {
      if (normText(c.name) !== selectedName) return false
      const phoneA = normText(editSelectedCustomer.phone)
      const phoneB = normText(c.phone)
      if (phoneA && phoneB && phoneA !== phoneB) return false
      return true
    })
    if (matched) setEditSelectedCustomer(matched)
  }, [editCustomerOptions, editSelectedCustomer])

  const mEditAddCustomer = useMutation({
    mutationFn: createCustomer,
    onSuccess: (created) => {
      setEditSelectedCustomer(created)
      setEditAddCustomerOpen(false)
      setEditNewCustomerName('')
      setEditNewCustomerPhone('')
      setEditNewCustomerAddress('')
      setEditCustomerQ(String(created.name || ''))
      queryClient.invalidateQueries({ queryKey: ['edit-billing-customers'] })
      queryClient.invalidateQueries({ queryKey: ['billing-customers'] })
      queryClient.invalidateQueries({ queryKey: ['customers'] })
      toast.push('Customer added.', 'success')
    },
    onError: (err: any) => {
      const msg = err?.response?.data?.detail || err?.message || 'Failed to add customer'
      toast.push(String(msg), 'error')
    },
  })

  const mEditOpenParentPacks = useMutation({
    mutationFn: async ({ item, packs }: { item: any; packs: number }) => {
      if (!item?.inventory_lot_id && !item?.id) throw new Error('Parent item link is missing')
      const event = await openPack({
        lot_id: item.inventory_lot_id ? Number(item.inventory_lot_id) : undefined,
        item_id: item.inventory_lot_id ? undefined : Number(item.id),
        packs_opened: packs,
        note: 'Opened from bill edit for loose sale',
      })
      const freshPage = await listBillingItemsPage(String(item.name || ''), EDIT_SUGGESTIONS_PAGE_SIZE, 0)
      return {
        packs,
        loose: findOpenedLooseItem(freshPage.items as any[], item, event.loose_item_id),
      }
    },
    onSuccess: ({ loose, packs }) => {
      queryClient.invalidateQueries({ queryKey: ['edit-bill-items'] })
      queryClient.invalidateQueries({ queryKey: ['billing-items'] })
      queryClient.invalidateQueries({ queryKey: ['billing-grid-items'] })
      queryClient.invalidateQueries({ queryKey: ['lots'] })
      queryClient.invalidateQueries({ queryKey: ['pack-open-events'] })
      queryClient.invalidateQueries({ queryKey: ['inventory-items'] })
      queryClient.invalidateQueries({ queryKey: ['dash-inventory-stats'] })
      setEditOpenLooseDraft(null)
      setEditOpenLooseQty('1')
      if (loose) {
        addItemToEdit(loose)
        toast.push(`Opened ${packs} parent unit(s) and added loose stock.`, 'success')
      } else {
        toast.push(`Opened ${packs} parent unit(s). Search again and select the loose row.`, 'success')
      }
    },
    onError: (err: any) => {
      const msg = err?.response?.data?.detail || err?.message || 'Could not open parent unit'
      toast.push(String(msg), 'error')
    },
  })

  function submitEditOpenLooseDraft() {
    if (!editOpenLooseDraft) return
    const packs = Math.floor(Number(editOpenLooseQty || 0))
    const stock = Number(editOpenLooseDraft.stock || 0)
    if (!Number.isFinite(packs) || packs <= 0) {
      toast.push('Enter a valid parent unit count', 'warning')
      return
    }
    if (packs > stock) {
      toast.push(`Only ${stock} ${itemUnitLabel(editOpenLooseDraft) || 'unit(s)'} available to open.`, 'warning')
      return
    }
    mEditOpenParentPacks.mutate({ item: editOpenLooseDraft, packs })
  }

  const editSuggestionItems = useMemo(() => {
    if (!canSearchEditItems) return []
    const quantitiesByItemId = new Map<number, { original: number; draft: number }>()
    for (const line of editItems) {
      const itemId = Number(line.item_id)
      if (!itemId) continue
      const quantities = quantitiesByItemId.get(itemId) || { original: 0, draft: 0 }
      quantities.original = Number(originalQuantityByItemId.get(itemId) || 0)
      quantities.draft += Number(line.quantity || 0)
      quantitiesByItemId.set(itemId, quantities)
    }

    const out = (((qEditItems.data as any)?.items || []) as any[]).map((item) => {
      const itemId = Number(item.id)
      const quantities = quantitiesByItemId.get(itemId) || {
        original: Number(originalQuantityByItemId.get(itemId) || 0),
        draft: 0,
      }
      return {
        ...item,
        // Current inventory already excludes the quantity on the saved bill. Give
        // that quantity back before reserving the quantities in the edit draft.
        stock: Math.max(0, Number(item.stock || 0) + quantities.original - quantities.draft),
      }
    })
    out.sort((a: any, b: any) => {
      const an = String(a?.name ?? '').toLowerCase()
      const bn = String(b?.name ?? '').toLowerCase()
      if (an !== bn) return an.localeCompare(bn)
      const ab = String(a?.brand ?? '').toLowerCase()
      const bb = String(b?.brand ?? '').toLowerCase()
      if (ab !== bb) return ab.localeCompare(bb)
      const da = toIsoDateOnly(a?.expiry_date)
      const db = toIsoDateOnly(b?.expiry_date)
      if (!da && !db) return 0
      if (!da) return 1
      if (!db) return -1
      return da.localeCompare(db)
    })
    return out
  }, [canSearchEditItems, qEditItems.data, editItems, originalQuantityByItemId])
  const editSuggestionTotal = Number((qEditItems.data as any)?.total || 0)
  const editSuggestionStart = editSuggestionItems.length > 0 ? editSuggestionPage * EDIT_SUGGESTIONS_PAGE_SIZE + 1 : 0
  const editSuggestionEnd = editSuggestionItems.length > 0 ? editSuggestionPage * EDIT_SUGGESTIONS_PAGE_SIZE + editSuggestionItems.length : 0
  const editSuggestionHasPrev = editSuggestionPage > 0
  const editSuggestionHasNext = (qEditItems.data as any)?.next_offset != null
  const editSuggestionVisible = editSuggestionItems
  const showEditSuggestionPager = canSearchEditItems && (editSuggestionHasPrev || editSuggestionHasNext || editSuggestionTotal > EDIT_SUGGESTIONS_PAGE_SIZE)

  useEffect(() => {
    setEditSuggestionPage(0)
  }, [editItemSearchTerm, editCategoryId, open])

  useEffect(() => {
    if (!open) return
    const metadataItems = (((qEditItems.data as any)?.items || []) as any[])
    if (!metadataItems.length) return
    const metaByItemId = new Map<number, any>()
    for (const it of metadataItems) {
      metaByItemId.set(Number(it.id), it)
    }
    setEditItems((prev) =>
      prev.map((row) => {
        const meta = metaByItemId.get(Number(row.item_id))
        if (!meta) return row
        return {
          ...row,
          brand: String(row.brand || '').trim() ? row.brand : meta.brand ?? null,
          expiry_date: row.expiry_date ?? meta.expiry_date ?? null,
          stock: meta.stock ?? row.stock,
          inventory_lot_id: meta.inventory_lot_id ?? row.inventory_lot_id ?? null,
          opened_from_lot_id: meta.opened_from_lot_id ?? row.opened_from_lot_id ?? null,
          is_loose_stock: Boolean(meta.is_loose_stock),
          stock_unit_label: meta.stock_unit_label ?? row.stock_unit_label ?? null,
          parent_unit_name: meta.parent_unit_name ?? row.parent_unit_name ?? null,
          child_unit_name: meta.child_unit_name ?? row.child_unit_name ?? null,
          conversion_qty: meta.conversion_qty ?? row.conversion_qty ?? null,
          loose_sale_enabled: Boolean(meta.loose_sale_enabled),
        }
      })
    )
  }, [open, qEditItems.data])

  function addItemToEdit(it: any) {
    const itemId = Number(it.id)
    if (!itemId) return
    setEditPriceDraftByRow({})
    setEditFinalManuallyEdited(false)
    setEditItems((prev) => {
      const ix = prev.findIndex((x) => Number(x.item_id) === itemId)
      if (ix >= 0) {
        return prev.map((x, i) => (i === ix ? {
          ...x,
          quantity: Number(x.quantity || 0) + 1,
          persisted_line_total: undefined,
          persisted_quantity: undefined,
          persisted_unit_price: undefined,
        } : x))
      }
      return [
        ...prev,
        {
          item_id: itemId,
          item_name: String(it.name || `#${itemId}`),
          brand: it.brand ?? null,
          expiry_date: it.expiry_date ?? null,
          mrp: Number(it.mrp || 0),
          quantity: 1,
          custom_unit_price: Number(it.mrp || 0),
          item_discount_percent: 0,
          original_quantity: Number(originalQuantityByItemId.get(itemId) || 0),
          stock: Number(it.stock || 0),
          inventory_lot_id: it.inventory_lot_id ?? null,
          opened_from_lot_id: it.opened_from_lot_id ?? null,
          is_loose_stock: Boolean(it.is_loose_stock),
          stock_unit_label: it.stock_unit_label ?? null,
          parent_unit_name: it.parent_unit_name ?? null,
          child_unit_name: it.child_unit_name ?? null,
          conversion_qty: it.conversion_qty ?? null,
          loose_sale_enabled: Boolean(it.loose_sale_enabled),
          existed_in_bill: false,
        },
      ]
    })
  }

  function removeEditItem(idx: number) {
    const row = editItems[idx]
    if (!row) return
    if (row.existed_in_bill) {
      const ok = window.confirm(`Remove existing bill item "${row.item_name}"?`)
      if (!ok) return
    }
    setEditPriceDraftByRow({})
    setEditDiscountDraftByRow({})
    setEditFinalManuallyEdited(false)
    setEditItems((prev) => prev.filter((_, i) => i !== idx))
  }

  function setEditItemQuantity(idx: number, rawValue: string) {
    const requested = Math.max(0, Math.floor(Number(rawValue || 0)))
    setEditFinalManuallyEdited(false)
    setEditItems((prev) => prev.map((line, i) => {
      if (i !== idx) return line
      const reservedElsewhere = prev.reduce((total, other, otherIndex) => (
        otherIndex !== idx && Number(other.item_id) === Number(line.item_id)
          ? total + Number(other.quantity || 0)
          : total
      ), 0)
      const maximum = line.stock === undefined
        ? requested
        : Math.max(
          0,
          Number(line.stock || 0) + Number(line.original_quantity || 0) - reservedElsewhere,
        )
      const quantity = Math.min(requested, maximum)
      if (requested > maximum) {
        toast.push(
          `Only ${maximum} unit${maximum === 1 ? '' : 's'} of ${line.item_name} are available. Quantity was reduced to ${maximum}.`,
          'warning',
        )
      }
      return {
        ...line,
        quantity,
        persisted_line_total: undefined,
        persisted_quantity: undefined,
        persisted_unit_price: undefined,
      }
    }))
  }

  function setEditUnitPrice(idx: number, v: number) {
    const n = Math.max(0, Number(v) || 0)
    setEditFinalManuallyEdited(false)
    setEditItems((prev) =>
      prev.map((x, i) => {
        if (i !== idx) return x
        const nextPrice = Number(n.toFixed(2))
        const base = Number(x.mrp || 0)
        const pct = base > 0 ? ((base - nextPrice) / base) * 100 : 0
        return {
          ...x,
          custom_unit_price: nextPrice,
          item_discount_percent: Number(Math.min(100, Math.max(0, pct)).toFixed(2)),
          persisted_line_total: undefined,
          persisted_quantity: undefined,
          persisted_unit_price: undefined,
        }
      })
    )
  }

  function handleEditCustomPriceChange(idx: number, raw: string) {
    setEditPriceDraftByRow((prev) => ({ ...prev, [idx]: raw }))
  }

  function commitEditCustomPrice(idx: number, rawValue?: string) {
    const raw = String(rawValue ?? editPriceDraftByRow[idx] ?? '').trim()
    if (raw === '') {
      setEditPriceDraftByRow((prev) => {
        const next = { ...prev }
        delete next[idx]
        return next
      })
      return
    }
    const parsed = Number(raw)
    if (!Number.isFinite(parsed)) {
      setEditPriceDraftByRow((prev) => {
        const next = { ...prev }
        delete next[idx]
        return next
      })
      return
    }
    const safe = Math.max(0, parsed)
    setEditUnitPrice(idx, safe)
    setEditPriceDraftByRow((prev) => {
      const next = { ...prev }
      delete next[idx]
      return next
    })
  }

  function setEditItemDiscountPercent(idx: number, v: number) {
    setEditFinalManuallyEdited(false)
    setEditItems((prev) =>
      prev.map((x, i) => {
        if (i !== idx) return x
        const base = Number(x.mrp || 0)
        const safePct = Math.min(100, Math.max(0, Number(v) || 0))
        const nextPrice = base > 0 ? base * (1 - safePct / 100) : 0
        return {
          ...x,
          item_discount_percent: Number(safePct.toFixed(2)),
          custom_unit_price: Number(nextPrice.toFixed(2)),
          persisted_line_total: undefined,
          persisted_quantity: undefined,
          persisted_unit_price: undefined,
        }
      })
    )
  }

  function handleEditDiscountChange(idx: number, raw: string) {
    setEditDiscountDraftByRow((prev) => ({ ...prev, [idx]: raw }))
  }

  function commitEditDiscount(idx: number, rawValue?: string) {
    const raw = String(rawValue ?? editDiscountDraftByRow[idx] ?? '').trim()
    if (raw === '') {
      setEditDiscountDraftByRow((prev) => {
        const next = { ...prev }
        delete next[idx]
        return next
      })
      return
    }
    const parsed = Number(raw)
    if (!Number.isFinite(parsed)) {
      setEditDiscountDraftByRow((prev) => {
        const next = { ...prev }
        delete next[idx]
        return next
      })
      return
    }
    setEditItemDiscountPercent(idx, parsed)
    setEditDiscountDraftByRow((prev) => {
      const next = { ...prev }
      delete next[idx]
      return next
    })
  }

  const editSubtotal = useMemo(() => round2(editItems.reduce((s, it) => s + Number(it.mrp || 0) * Number(it.quantity || 0), 0)), [editItems])
  const editFinalByRows = useMemo(() => round2(editItems.reduce((s, it) => s + editLineTotal(it), 0)), [editItems])

  function applyEditFinalAmountToRows(targetFinal: number) {
    const safeTarget = round2(Math.max(0, Number(targetFinal || 0)))
    setEditPriceDraftByRow({})
    setEditDiscountDraftByRow({})
    setEditFinalAmount(safeTarget)
    setEditFinalManuallyEdited(false)
    setEditItems((prev) => distributeEditLinesByFinal(prev, safeTarget))
  }

  useEffect(() => {
    if (!open) return
    if (!editFinalManuallyEdited) {
      setEditFinalAmount(editFinalByRows)
    }
  }, [open, editFinalByRows, editFinalManuallyEdited])

  const editChosenFinal = round2(Number(editFinalAmount || 0))
  const editSettlementTotal = round2(Math.max(0, editChosenFinal - editCreditReturnTotal))
  const editDiscountAmount = useMemo(() => Math.max(0, round2(editSubtotal - editFinalByRows)), [editSubtotal, editFinalByRows])
  const editEffectiveDiscountPercent = useMemo(() => (editSubtotal > 0 ? (editDiscountAmount / editSubtotal) * 100 : 0), [editSubtotal, editDiscountAmount])
  const editSplitCreditAmount = useMemo(
    () => round2(editSplitCombination === 'cash-credit' ? editSettlementTotal - Number(editCash || 0) : editSplitCombination === 'online-credit' ? editSettlementTotal - Number(editOnline || 0) : editSplitCombination === 'cash-online-credit' ? editSettlementTotal - Number(editCash || 0) - Number(editOnline || 0) : 0),
    [editSplitCombination, editSettlementTotal, editCash, editOnline]
  )
  const editPartialCreditAmount = useMemo(
    () =>
      round2(
        editPaymentMode === 'cash'
          ? Math.max(0, editSettlementTotal - Number(editCash || 0))
          : editPaymentMode === 'online'
            ? Math.max(0, editSettlementTotal - Number(editOnline || 0))
            : 0
      ),
    [editPaymentMode, editSettlementTotal, editCash, editOnline]
  )
  const editPaymentsOk = useMemo(() => {
    const c = Number(editCash || 0)
    const o = Number(editOnline || 0)
    if (editSettlementTotal <= 0) return round2(c) === 0 && round2(o) === 0
    if (editPaymentMode === 'credit') return true
    if (editPaymentMode === 'cash') return c > 0 && round2(c) <= editSettlementTotal
    if (editPaymentMode === 'online') return o > 0 && round2(o) <= editSettlementTotal
    if (editSplitCombination === 'cash-online') return c > 0 && o > 0 && round2(c + o) === editSettlementTotal
    if (editSplitCombination === 'cash-credit') return c > 0 && round2(c) < editSettlementTotal
    if (editSplitCombination === 'online-credit') return o > 0 && round2(o) < editSettlementTotal
    return c > 0 && o > 0 && round2(c + o) < editSettlementTotal
  }, [editPaymentMode, editCash, editOnline, editSettlementTotal, editSplitCombination])

  function handleEditCashAmountChange(raw: string) {
    const n = Number(parseNumText(raw) || 0)
    if (editPaymentMode === 'split' && editSplitCombination === 'cash-online') {
      const c = Math.min(editSettlementTotal, Math.max(0, round2(n)))
      setEditCash(c)
      setEditOnline(round2(Math.max(0, editSettlementTotal - c)))
      return
    }
    setEditCash(round2(Math.max(0, n)))
  }

  function handleEditOnlineAmountChange(raw: string) {
    const n = Number(parseNumText(raw) || 0)
    if (editPaymentMode === 'split' && editSplitCombination === 'cash-online') {
      const o = Math.min(editSettlementTotal, Math.max(0, round2(n)))
      setEditOnline(o)
      setEditCash(round2(Math.max(0, editSettlementTotal - o)))
      return
    }
    setEditOnline(round2(Math.max(0, n)))
  }

  const editCustomerNote = useMemo(() => buildCustomerNote(editSelectedCustomer), [editSelectedCustomer])
  const editEffectiveNotes = useMemo(() => {
    const freeText = extractFreeNotes(editNotes).trim()
    if (editCustomerNote && freeText) return `${editCustomerNote}\n${freeText}`
    if (editCustomerNote) return editCustomerNote
    return String(editNotes || '').trim()
  }, [editCustomerNote, editNotes])
  const editNotesOkForCredit = editPaymentMode !== 'credit' || editEffectiveNotes.trim().length > 0

  function handleEditNewCustomerPhoneChange(raw: string) {
    const digits = raw.replace(/\D/g, '').slice(0, 10)
    setEditNewCustomerPhone(digits)
  }

  useEffect(() => {
    if (!open) return
    if (editPaymentMode === 'credit') {
      setEditCash(0)
      setEditOnline(0)
      return
    }
    if (editPaymentMode === 'cash') {
      setEditCash(editSettlementTotal)
      setEditOnline(0)
      return
    }
    if (editPaymentMode === 'online') {
      setEditCash(0)
      setEditOnline(editSettlementTotal)
      return
    }
    if (editPaymentMode === 'split' && editSplitCombination === 'cash-online') {
      const c = Math.min(editSettlementTotal, Math.max(0, round2(Number(editCash || 0))))
      setEditCash(c)
      setEditOnline(round2(Math.max(0, editSettlementTotal - c)))
    }
  }, [open, editPaymentMode, editSettlementTotal, editSplitCombination])

  const mEdit = useMutation({
    mutationFn: async (oldBillPasswordForSave?: string) => {
      if (!editBillId) throw new Error('Bill not selected')
      if (editPaymentMode !== editOriginalPaymentMode) {
        const ok = window.confirm(`Payment mode changed from "${String(editOriginalPaymentMode).toUpperCase()}" to "${String(editPaymentMode).toUpperCase()}". Continue with edit?`)
        if (!ok) throw new Error('Edit cancelled by user')
      }
      if (editPaymentMode === 'credit' && editEffectiveNotes.trim().length === 0) {
        throw new Error('Notes required for credit')
      }
      const itemsForSubmit =
        editFinalManuallyEdited && Math.abs(round2(editChosenFinal - editFinalByRows)) > 0.009
          ? distributeEditLinesByFinal(editItems, editChosenFinal)
          : editItems
      const finalForSubmit = round2(
        itemsForSubmit.reduce((s, it) => s + editLineTotal(it), 0)
      )
      const settlementForSubmit = round2(Math.max(0, finalForSubmit - editCreditReturnTotal))
      const cleanedItems = itemsForSubmit
        .map((it) => ({
          item_id: Number(it.item_id),
          quantity: Number(it.quantity || 0),
          custom_unit_price: Number(it.custom_unit_price ?? it.mrp ?? 0),
          line_total: editLineTotal(it),
        }))
        .filter((it) => it.quantity > 0)
      if (cleanedItems.length === 0) throw new Error('At least one item quantity must be > 0')

      const payload: any = {
        items: cleanedItems,
        discount_percent: 0,
        date_time: normalizeDateInput(editDateTime),
        customer_id: editSelectedCustomer?.id && Number(editSelectedCustomer.id) > 0 ? Number(editSelectedCustomer.id) : undefined,
        payment_mode: editPaymentMode,
        payment_cash: Number(editCash || 0),
        payment_online: Number(editOnline || 0),
        final_amount: finalForSubmit,
        notes: editEffectiveNotes || undefined,
      }
      if (oldBillPasswordForSave) payload.old_bill_password = oldBillPasswordForSave

      if (settlementForSubmit <= 0) {
        payload.payment_mode = 'cash'
        payload.payment_cash = 0
        payload.payment_online = 0
        payload.payment_credit = 0
      } else if (editPaymentMode === 'credit') {
        payload.payment_cash = 0
        payload.payment_online = 0
      } else if (editPaymentMode === 'cash') {
        const paidCash = round2(Number(payload.payment_cash || 0))
        if (paidCash > settlementForSubmit) throw new Error('Cash amount cannot be greater than amount due')
        payload.payment_cash = paidCash
        payload.payment_online = 0
        if (paidCash < settlementForSubmit) {
          payload.payment_mode = 'split'
          payload.payment_credit = round2(settlementForSubmit - paidCash)
        }
      } else if (editPaymentMode === 'online') {
        const paidOnline = round2(Number(payload.payment_online || 0))
        if (paidOnline > settlementForSubmit) throw new Error('Online amount cannot be greater than amount due')
        payload.payment_cash = 0
        payload.payment_online = paidOnline
        if (paidOnline < settlementForSubmit) {
          payload.payment_mode = 'split'
          payload.payment_credit = round2(settlementForSubmit - paidOnline)
        }
      } else if (editSplitCombination === 'cash-online') {
        const sum = round2(Number(payload.payment_cash || 0) + Number(payload.payment_online || 0))
        if (Number(payload.payment_cash || 0) <= 0 || Number(payload.payment_online || 0) <= 0 || sum !== settlementForSubmit) {
          throw new Error(`Cash + Online must equal Amount Due (₹${money(settlementForSubmit)})`)
        }
      } else if (editSplitCombination === 'cash-credit') {
        payload.payment_online = 0
        payload.payment_credit = round2(settlementForSubmit - Number(payload.payment_cash || 0))
        if (Number(payload.payment_cash || 0) <= 0 || payload.payment_credit <= 0) throw new Error('Cash and Credit must each have a positive amount')
      } else if (editSplitCombination === 'online-credit') {
        payload.payment_cash = 0
        payload.payment_credit = round2(settlementForSubmit - Number(payload.payment_online || 0))
        if (Number(payload.payment_online || 0) <= 0 || payload.payment_credit <= 0) throw new Error('Online and Credit must each have a positive amount')
      } else {
        payload.payment_credit = round2(settlementForSubmit - Number(payload.payment_cash || 0) - Number(payload.payment_online || 0))
        if (Number(payload.payment_cash || 0) <= 0 || Number(payload.payment_online || 0) <= 0 || payload.payment_credit <= 0) {
          throw new Error('Cash, Online, and Credit must each have a positive amount')
        }
      }

      const selectedCustomerId = Number(editSelectedCustomer?.id || 0)
      const originalDateOnly = normalizeDateInput(toLocalDateInput(bill?.date_time || bill?.created_at))
      const customerOnlyMapping = (
        selectedCustomerId > 0 &&
        Number(bill?.customer_id || 0) <= 0 &&
        Number(bill?.party_id || 0) <= 0 &&
        billIsCreditLike(bill) &&
        billItemsMatchPayload(bill, cleanedItems) &&
        round2(finalForSubmit) === round2(Number(bill?.total_amount || 0)) &&
        normalizeDateInput(editDateTime) === originalDateOnly &&
        String(editPaymentMode || '') === String(editOriginalPaymentMode || '') &&
        round2(Number(payload.payment_cash || 0)) === round2(Number(bill?.payment_cash || 0)) &&
        round2(Number(payload.payment_online || 0)) === round2(Number(bill?.payment_online || 0))
      )
      if (customerOnlyMapping) {
        return mapBillCustomer(editBillId, {
          customer_id: selectedCustomerId,
          notes: editEffectiveNotes || undefined,
        })
      }

      return updateBill(editBillId, payload)
    },
    onSuccess: async (updated) => {
      toast.push(`Bill #${updated.id} updated`, 'success')
      ;[
        'bills', 'credit-bills', 'sales-book-bills', 'sales-book-payments', 'rpt-sales',
        'customer-ledger', 'customer-open-bills', 'customer-ledger-bill-payments',
        'customer-summary', 'bill-payments-panel', 'voucher-day-book',
        'cashbook-day', 'cashbook-all-entries', 'cashbook-daily-summary',
        'cashbook-payments-day', 'cashbook-all-payments',
        'bankbook-day', 'bankbook-all-entries', 'bankbook-daily-summary',
        'bankbook-payments-day', 'bankbook-all-payments',
        'dash-credit-pending-total', 'dash-cashbook', 'dash-cashbook-history',
        'dash-cashbook-history-summary', 'inventory-items', 'lots',
        'stock-card-product-ledger', 'stock-card-batch-ledger',
        'inventory-group-summary', 'inventory-group', 'inventory-dashboard-stats',
      ].forEach((key) => queryClient.invalidateQueries({ queryKey: [key] }))
      await Promise.resolve(onSaved?.(updated))
      onClose()
    },
    onError: (err: any) => {
      const msg = err?.response?.data?.detail || err?.message || 'Failed to edit bill'
      toast.push(String(msg), 'error')
    },
  })

  function proceedWithEditSave() {
    if (isPastFinancialYear(bill?.date_time || bill?.created_at)) {
      setOldBillPassword('')
      setOldBillPasswordOpen(true)
      return
    }
    mEdit.mutate(undefined)
  }

  function saveEditBill() {
    if (mEdit.isPending) return
    if (!editPaymentsOk) {
      toast.push('Check payment amounts before saving the bill.', 'warning')
      return
    }
    if (!editNotesOkForCredit) {
      toast.push('Credit mode requires customer details or notes before saving.', 'warning')
      return
    }
    if (editChosenFinal === 0) {
      setZeroFinalConfirmOpen(true)
      return
    }
    proceedWithEditSave()
  }

  function confirmZeroFinalEdit() {
    setZeroFinalConfirmOpen(false)
    proceedWithEditSave()
  }

  function confirmOldBillEdit() {
    if (!oldBillPassword.trim()) {
      toast.push('Enter your password to edit this old bill.', 'warning')
      return
    }
    setOldBillPasswordOpen(false)
    mEdit.mutate(oldBillPassword.trim())
  }

  const noSpinnerSx = {
    '& input::-webkit-outer-spin-button, & input::-webkit-inner-spin-button': {
      WebkitAppearance: 'none',
      margin: 0,
    },
    '& input[type=number]': {
      MozAppearance: 'textfield',
    },
  } as const

  async function handlePaymentBillUpdated(updated: any) {
    setPaymentPanelBill(updated)
    skipEditHydrateBillIdRef.current = Number(updated?.id || 0) || null
    await Promise.resolve(onSaved?.(updated))
    onClose()
  }

  return (
    <>
      <Dialog open={open} onClose={onClose} fullWidth maxWidth="xl" PaperProps={{ sx: { minHeight: '82vh' } }}>
        <DialogTitle sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          Edit Bill #{bill?.bill_number || editBillId || ''}
          <IconButton onClick={onClose} size="small">
            <CloseIcon />
          </IconButton>
        </DialogTitle>
        <DialogContent dividers>
          <Stack gap={2}>
            <Paper sx={{ p: 2 }}>
              <Stack direction={{ xs: 'column', md: 'row' }} gap={1.5} alignItems={{ md: 'flex-start' }}>
                <Autocomplete
                  size="small"
                  options={editCustomerOptionsWithSelected}
                  value={editSelectedCustomer}
                  onChange={(_e, val) => setEditSelectedCustomer(val)}
                  onInputChange={(_e, val, reason) => {
                    if (reason === 'input') setEditCustomerQ(val || '')
                    if (reason === 'clear' || reason === 'reset') setEditCustomerQ('')
                  }}
                  getOptionLabel={(option: any) => option?.name || ''}
                  isOptionEqualToValue={(a: any, b: any) => customerIdentity(a) === customerIdentity(b)}
                  filterOptions={(options) => options}
                  noOptionsText="No customers found"
                  sx={{ minWidth: 320, flex: 1 }}
                  renderOption={(props, option: any) => (
                    <li {...props} key={`edit-cust-opt-${option.id}`}>
                      <Stack sx={{ py: 0.5 }}>
                        <Typography variant="body2" sx={{ fontWeight: 600 }}>
                          {option.name}
                        </Typography>
                        <Typography variant="caption" color="text.secondary">
                          {[option.phone, option.address_line].filter(Boolean).join(' | ') || 'No phone/address'}
                        </Typography>
                      </Stack>
                    </li>
                  )}
                  renderInput={(params) => (
                    <TextField
                      {...params}
                      label="Customer"
                      placeholder="Search name / phone..."
                      InputLabelProps={{ shrink: true }}
                      helperText={
                        editSelectedCustomer
                          ? [editSelectedCustomer.phone, editSelectedCustomer.address_line].filter(Boolean).join(' | ')
                          : 'Optional: attach customer details to bill notes'
                      }
                      FormHelperTextProps={{
                        sx: { color: 'text.secondary', fontSize: '0.74rem', ml: 0.25, mt: 0.25 },
                      }}
                    />
                  )}
                />
                <Button variant="outlined" onClick={() => setEditAddCustomerOpen(true)} sx={{ minWidth: { xs: '100%', md: 148 }, height: 40 }}>
                  Add Customer
                </Button>
              </Stack>
            </Paper>

            <Paper sx={{ p: 2 }}>
              <Stack direction={{ xs: 'column', md: 'row' }} justifyContent="space-between" gap={2}>
                <Stack direction={{ xs: 'column', sm: 'row' }} gap={1} sx={{ flex: 1 }}>
                  <TextField
                    select
                    size="small"
                    label="Category"
                    value={editCategoryId ?? ''}
                    onChange={(e) => {
                      setEditCategoryId(e.target.value ? Number(e.target.value) : null)
                      setEditSuggestionPage(0)
                    }}
                    sx={{ minWidth: 160 }}
                  >
                    <MenuItem value="">All</MenuItem>
                    {editProductCategories.map((category) => (
                      <MenuItem key={category.id} value={String(category.id)}>
                        {category.name}
                      </MenuItem>
                    ))}
                  </TextField>
                  <TextField
                    label="Add item (name/brand)"
                    value={editItemQuery}
                    onChange={(e) => {
                      setEditItemQuery(e.target.value)
                      setEditSuggestionPage(0)
                    }}
                    fullWidth
                  />
                </Stack>
              </Stack>

              {showEditSuggestionPager && (
                <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ mt: 1 }}>
                  <Typography variant="caption" color="text.secondary">
                    Showing {editSuggestionStart}-{editSuggestionEnd} of {editSuggestionTotal}
                  </Typography>
                  <Stack direction="row" gap={1}>
                    <Button size="small" variant="outlined" onClick={() => setEditSuggestionPage((p) => Math.max(0, p - 1))} disabled={!editSuggestionHasPrev || qEditItems.isFetching}>Prev</Button>
                    <Button size="small" variant="outlined" onClick={() => setEditSuggestionPage((p) => p + 1)} disabled={!editSuggestionHasNext || qEditItems.isFetching}>Next</Button>
                  </Stack>
                </Stack>
              )}
              <Box sx={{ mt: 1, maxHeight: 220, overflowY: 'auto', border: '1px solid #e0e0e0', borderRadius: 1 }}>
                {editSuggestionVisible.map((it: any) => (
                  <Stack 
                    key={`edit-add-${it.id}`} 
                    direction="row" 
                    justifyContent="space-between" 
                    alignItems="center" 
                    sx={{ 
                      py: 1, 
                      px: 1.5, 
                      borderBottom: '1px solid #f0f0f0',
                      bgcolor: Number(it.stock || 0) <= 0 ? 'rgba(244, 67, 54, 0.08)' : 'transparent',
                      transition: 'background-color 0.2s',
                      '&:hover': {
                        bgcolor: Number(it.stock || 0) <= 0 ? 'rgba(244, 67, 54, 0.25)' : 'rgba(0, 0, 0, 0.1)'
                      }
                    }}
                  >
                    <Box sx={{ flex: 1, pr: 2 }}>
                      <Typography variant="body1" fontWeight={500} sx={{ mb: 0.25 }}>
                        {it.name}{itemKindLabel(it) ? ` - ${itemKindLabel(it)}` : ''}
                      </Typography>
                      <Stack direction="row" gap={1.5} flexWrap="wrap" alignItems="center">
                        {String(it.category_name || '').trim() ? (
                          <Typography variant="caption" color="text.secondary">Category: <b>{it.category_name}</b></Typography>
                        ) : null}
                        <Typography variant="caption" color="text.secondary">ID: <b>#{it.id}</b></Typography>
                        <Typography variant="caption" color="text.secondary">Brand: <b>{it.brand || '-'}</b></Typography>
                        <Typography variant="caption" color="text.secondary">Stock: <b>{itemStockText(it)}</b></Typography>
                        <Typography variant="caption" color="text.secondary">MRP: <b>₹{money(it.mrp)}</b></Typography>
                        <Typography variant="caption" color="text.secondary">Exp: <b>{formatExpiry(it.expiry_date)}</b></Typography>
                      </Stack>
                    </Box>
                    <Stack direction="row" gap={1} sx={{ flexShrink: 0 }}>
                      {canOpenForLoose(it) ? (
                        <Button
                          size="small"
                          variant="outlined"
                          onClick={() => {
                            setEditOpenLooseDraft(it)
                            setEditOpenLooseQty('1')
                          }}
                          disabled={mEditOpenParentPacks.isPending}
                          sx={{ whiteSpace: 'nowrap' }}
                        >
                          {mEditOpenParentPacks.isPending ? 'Opening...' : `Open ${itemUnitLabel(it)}`}
                        </Button>
                      ) : null}
                      <Button size="small" variant="contained" color="primary" disableElevation onClick={() => addItemToEdit(it)} disabled={Number(it.stock || 0) <= 0 || mEditOpenParentPacks.isPending} sx={{ minWidth: 80 }}>Add</Button>
                    </Stack>
                  </Stack>
                ))}
                {editSuggestionItems.length === 0 ? (
                  <Box p={2}>
                    <Typography variant="body2" color="text.secondary" textAlign="center">
                      {canSearchEditItems ? (qEditItems.isFetching && editSuggestionItems.length === 0 ? 'Loading products...' : 'No items found.') : PRODUCT_SEARCH_PROMPT}
                    </Typography>
                  </Box>
                ) : null}
              </Box>
              {showEditSuggestionPager && (
                <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ mt: 1 }}>
                  <Typography variant="caption" color="text.secondary">Showing {editSuggestionStart}-{editSuggestionEnd} of {editSuggestionTotal}</Typography>
                  <Stack direction="row" gap={1}>
                    <Button size="small" variant="outlined" onClick={() => setEditSuggestionPage((p) => Math.max(0, p - 1))} disabled={!editSuggestionHasPrev || qEditItems.isFetching}>Prev</Button>
                    <Button size="small" variant="outlined" onClick={() => setEditSuggestionPage((p) => p + 1)} disabled={!editSuggestionHasNext || qEditItems.isFetching}>Next</Button>
                  </Stack>
                </Stack>
              )}
            </Paper>

            <Paper sx={{ p: 2 }}>
              <Box sx={{ overflowX: 'auto' }}>
                <table className="table" style={{ tableLayout: 'fixed', width: '100%', minWidth: 1250 }}>
                  <thead>
                    <tr>
                      <th style={{ width: '35%' }}>Item</th>
                      <th style={{ width: '9%' }}>MRP</th>
                      <th style={{ width: '11%' }}>Expiry</th>
                      <th style={{ width: '7%' }}>Qty</th>
                      <th style={{ width: '9%' }}>Discount %</th>
                      <th style={{ width: '11%' }}>Selling Price</th>
                      <th style={{ width: '11%' }}>Line Total</th>
                      <th style={{ width: '7%' }}></th>
                    </tr>
                  </thead>
                  <tbody>
                    {editItems.map((it, idx) => (
                      <tr key={`${it.item_id}-${idx}`}>
                        <td>
                          <Stack gap={0.25}>
                            <Typography variant="body2">{it.item_name}</Typography>
                            <Typography variant="caption" color="text.secondary">
                              {[
                                `Brand: ${String(it.brand || '').trim() || '-'}`,
                                editItemStockMeta(it, editItems.reduce((total, other, otherIndex) => (
                                  otherIndex !== idx && Number(other.item_id) === Number(it.item_id)
                                    ? total + Number(other.quantity || 0)
                                    : total
                                ), 0)),
                              ].filter(Boolean).join(' | ')}
                            </Typography>
                          </Stack>
                        </td>
                        <td>{money(it.mrp)}</td>
                        <td>{formatExpiry(it.expiry_date)}</td>
                        <td style={{ textAlign: 'center' }}>
                          <TextField
                            size="small"
                            type="number"
                            value={it.quantity}
                            onChange={(e) => setEditItemQuantity(idx, e.target.value)}
                            onWheel={blurOnWheel}
                            onFocus={(e) => e.target.select()}
                            sx={{ width: 72, ...GRID_INPUT_SX, ...noSpinnerSx }}
                            inputProps={{ min: 0, step: 1, inputMode: 'numeric' }}
                          />
                        </td>
                        <td style={{ textAlign: 'center' }}>
                          <TextField
                            size="small"
                            type="text"
                            value={Object.prototype.hasOwnProperty.call(editDiscountDraftByRow, idx) ? editDiscountDraftByRow[idx] : String(Number(it.item_discount_percent || 0).toFixed(2))}
                            onChange={(e) => handleEditDiscountChange(idx, e.target.value)}
                            onBlur={(e) => commitEditDiscount(idx, e.currentTarget.value)}
                            onWheel={blurOnWheel}
                            onFocus={(e) => e.target.select()}
                            sx={{ width: 96, ...GRID_INPUT_SX, ...noSpinnerSx }}
                            inputProps={{ inputMode: 'decimal', pattern: '[0-9]*[.,]?[0-9]*' }}
                          />
                        </td>
                        <td style={{ textAlign: 'center' }}>
                          <TextField
                            size="small"
                            type="text"
                            value={Object.prototype.hasOwnProperty.call(editPriceDraftByRow, idx) ? editPriceDraftByRow[idx] : String(Number(it.custom_unit_price || 0).toFixed(2))}
                            onChange={(e) => handleEditCustomPriceChange(idx, e.target.value)}
                            onBlur={(e) => commitEditCustomPrice(idx, e.currentTarget.value)}
                            onWheel={blurOnWheel}
                            onFocus={(e) => e.target.select()}
                            sx={{ width: 108, ...GRID_INPUT_SX, ...noSpinnerSx }}
                            inputProps={{ inputMode: 'decimal', pattern: '[0-9]*[.,]?[0-9]*' }}
                          />
                        </td>
                        <td>{money(editLineTotal(it))}</td>
                        <td>
                          <Button size="small" color="error" onClick={() => removeEditItem(idx)}>Remove</Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </Box>
            </Paper>

            <Paper sx={{ p: 2 }}>
              <Stack gap={2}>
                <Stack direction={{ xs: 'column', sm: 'row' }} gap={2} flexWrap="wrap" useFlexGap>
                  <TextField label="Bill Date" type="date" value={editDateTime} onChange={(e) => setEditDateTime(e.target.value)} sx={{ width: 230 }} InputLabelProps={{ shrink: true }} />
                  <TextField
                    select
                    label="Payment Mode"
                    value={editPaymentMode}
                    onChange={(e) => {
                      const v = e.target.value as EditMode
                      setEditPaymentMode(v)
                      if (v === 'credit') {
                        setEditCash(0)
                        setEditOnline(0)
                      } else if (v === 'cash') {
                        setEditCash(editSettlementTotal)
                        setEditOnline(0)
                      } else if (v === 'online') {
                        setEditCash(0)
                        setEditOnline(editSettlementTotal)
                      } else {
                        const first = round2(editSettlementTotal / 2)
                        setEditCash(first)
                        setEditOnline(round2(editSettlementTotal - first))
                      }
                    }}
                    sx={{ width: 170 }}
                  >
                    <MenuItem value="cash">Cash</MenuItem>
                    <MenuItem value="online">Online</MenuItem>
                    <MenuItem value="split">Split</MenuItem>
                    <MenuItem value="credit">Credit</MenuItem>
                  </TextField>

                  {editPaymentMode === 'split' ? (
                    <TextField
                      select
                      label="Split Combination"
                      value={editSplitCombination}
                      onChange={(e) => {
                        const v = e.target.value as EditSplitCombination
                        setEditSplitCombination(v)
                        if (v === 'cash-online') {
                          const first = round2(editSettlementTotal / 2)
                          setEditCash(first)
                          setEditOnline(round2(editSettlementTotal - first))
                        } else if (v === 'cash-credit') {
                          setEditCash(round2(editSettlementTotal / 2))
                          setEditOnline(0)
                        } else if (v === 'online-credit') {
                          setEditCash(0)
                          setEditOnline(round2(editSettlementTotal / 2))
                        } else {
                          const third = round2(editSettlementTotal / 3)
                          setEditCash(third)
                          setEditOnline(third)
                        }
                      }}
                      sx={{ width: 230 }}
                    >
                      <MenuItem value="cash-online">Cash + Online</MenuItem>
                      <MenuItem value="cash-credit">Cash + Credit</MenuItem>
                      <MenuItem value="online-credit">Online + Credit</MenuItem>
                      <MenuItem value="cash-online-credit">Cash + Online + Credit</MenuItem>
                    </TextField>
                  ) : null}
                </Stack>

                <Stack direction={{ xs: 'column', sm: 'row' }} gap={2} flexWrap="wrap" useFlexGap>
                  {(editPaymentMode === 'cash' || (editPaymentMode === 'split' && editSplitCombination !== 'online-credit')) ? (
                    <TextField label="Cash Amount" type="text" value={String(editCash)} onChange={(e) => handleEditCashAmountChange(e.target.value)} onWheel={blurOnWheel} sx={{ width: 170, ...noSpinnerSx }} inputProps={{ inputMode: 'decimal', pattern: '[0-9]*[.,]?[0-9]*' }} />
                  ) : null}

                  {(editPaymentMode === 'online' || (editPaymentMode === 'split' && editSplitCombination !== 'cash-credit')) ? (
                    <TextField label="Online Amount" type="text" value={String(editOnline)} onChange={(e) => handleEditOnlineAmountChange(e.target.value)} onWheel={blurOnWheel} sx={{ width: 170, ...noSpinnerSx }} inputProps={{ inputMode: 'decimal', pattern: '[0-9]*[.,]?[0-9]*' }} />
                  ) : null}
                  {editPaymentMode === 'split' && (editSplitCombination === 'cash-credit' || editSplitCombination === 'online-credit' || editSplitCombination === 'cash-online-credit') ? (
                    <TextField label="Credit Amount" type="text" value={money(Math.max(0, editSplitCreditAmount))} sx={{ width: 170, ...noSpinnerSx }} inputProps={{ inputMode: 'decimal' }} disabled />
                  ) : null}
                  {(editPaymentMode === 'cash' || editPaymentMode === 'online') && editPartialCreditAmount > 0 ? (
                    <TextField label="Credit Amount" type="text" value={money(editPartialCreditAmount)} sx={{ width: 170, ...noSpinnerSx }} inputProps={{ inputMode: 'decimal' }} disabled />
                  ) : null}
                </Stack>

                <Typography variant="caption" color="text.secondary">Discount Given: +{editEffectiveDiscountPercent.toFixed(2)}%</Typography>
                <Stack direction={{ xs: 'column', md: 'row' }} justifyContent="space-between" alignItems={{ md: 'flex-start' }} gap={2}>
                  <Stack direction={{ xs: 'column', sm: 'row' }} gap={1} flexWrap="wrap" useFlexGap>
                    <TextField
                      label="Original Sale Amount"
                      type="text"
                      value={String(editFinalAmount)}
                      onChange={(e) => {
                        if (e.target.value.trim() === '') {
                          setEditFinalAmount(editFinalByRows)
                          setEditFinalManuallyEdited(false)
                          return
                        }
                        const v = parseNumText(e.target.value)
                        const next = Number(v || 0)
                        setEditFinalAmount(next)
                        if (next <= 0) {
                          setEditCash(0)
                          setEditOnline(0)
                        }
                        setEditFinalManuallyEdited(true)
                      }}
                      onBlur={(e) => {
                        const raw = e.currentTarget.value.trim()
                        if (raw === '') {
                          // Clearing the field means "recalculate from lines";
                          // it must never be committed as a zero-value sale.
                          setEditFinalManuallyEdited(false)
                          setEditFinalAmount(editFinalByRows)
                          return
                        }
                        applyEditFinalAmountToRows(Number(parseNumText(raw) || 0))
                      }}
                      onWheel={blurOnWheel}
                      sx={{ width: 220, ...noSpinnerSx }}
                      inputProps={{ inputMode: 'decimal', pattern: '[0-9]*[.,]?[0-9]*' }}
                    />
                    <Button size="small" onClick={() => { const target = roundNearest10(editChosenFinal); setEditFinalAmount(target); setEditFinalManuallyEdited(true); applyEditFinalAmountToRows(target) }}>Round ±10</Button>
                    <Button size="small" onClick={() => { const target = roundDown10(editChosenFinal); setEditFinalAmount(target); setEditFinalManuallyEdited(true); applyEditFinalAmountToRows(target) }}>Round -10</Button>
                    <Button size="small" onClick={() => { const target = roundUp10(editChosenFinal); setEditFinalAmount(target); setEditFinalManuallyEdited(true); applyEditFinalAmountToRows(target) }}>Round +10</Button>
                  </Stack>
                  <Stack gap={0.5} sx={{ minWidth: 240, textAlign: { xs: 'left', md: 'right' } }}>
                    <Typography variant="body2" color="text.secondary">Subtotal: ₹{money(editSubtotal)}</Typography>
                    <Typography variant="body2" color="text.secondary">Discount: ₹{money(editDiscountAmount)}</Typography>
                    <Typography variant="body2" color="text.secondary">Original Line Total: ₹{money(editFinalByRows)}</Typography>
                    {editCreditReturnTotal > 0.009 ? (
                      <Typography variant="body2" color="text.secondary">Less Credit Returns: ₹{money(editCreditReturnTotal)}</Typography>
                    ) : null}
                    <Typography variant="h6">Current Bill Balance: ₹{money(editSettlementTotal)}</Typography>
                  </Stack>
                </Stack>
              </Stack>
            </Paper>

            <TextField
              label={editPaymentMode === 'credit' ? 'Notes (Required for Credit)' : 'Notes'}
              value={editNotes}
              onChange={(e) => setEditNotes(e.target.value)}
              fullWidth
              multiline
              minRows={2}
              required={editPaymentMode === 'credit'}
              error={editPaymentMode === 'credit' && editEffectiveNotes.trim().length === 0}
            />

            {paymentPanelBill?.id ? (
              <Paper sx={{ p: 2 }}>
                <Stack gap={1.5}>
                  <Stack direction={{ xs: 'column', md: 'row' }} justifyContent="space-between" gap={1}>
                    <Box>
                      <Typography variant="subtitle1">Bill Payments</Typography>
                      <Typography variant="body2" color="text.secondary">
                        Paid Rs.{money(paymentPanelBill.paid_amount)} of Rs.{money(paymentPanelBill.total_amount)}
                      </Typography>
                    </Box>
                    <Typography variant="body2" color="text.secondary">
                      Status: <b>{paymentPanelBill.payment_status || (paymentPanelBill.is_credit ? 'UNPAID' : 'PAID')}</b>
                    </Typography>
                  </Stack>
                  <Divider />
                  <BillPaymentsPanel bill={paymentPanelBill} onBillUpdated={handlePaymentBillUpdated} />
                </Stack>
              </Paper>
            ) : null}
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="contained" onClick={saveEditBill} disabled={mEdit.isPending}>Save</Button>
        </DialogActions>
      </Dialog>

      <Dialog
        open={oldBillPasswordOpen}
        onClose={() => !mEdit.isPending && setOldBillPasswordOpen(false)}
        maxWidth="xs"
        fullWidth
      >
        <DialogTitle>Confirm Old Bill Edit</DialogTitle>
        <DialogContent dividers>
          <Stack gap={1.5} sx={{ pt: 1 }}>
            <Typography color="warning.main">
              This bill belongs to a past financial year. Changing it can affect closed-period records.
            </Typography>
            <TextField
              autoFocus
              label={currentUser?.name ? `Password for ${currentUser.name}` : 'Password'}
              type="password"
              value={oldBillPassword}
              onChange={(e) => setOldBillPassword(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') confirmOldBillEdit()
              }}
              inputProps={{ inputMode: 'numeric', pattern: '[0-9]*', maxLength: 6 }}
              helperText="Enter your user PIN to continue."
              fullWidth
            />
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setOldBillPasswordOpen(false)} disabled={mEdit.isPending}>Cancel</Button>
          <Button variant="contained" color="warning" onClick={confirmOldBillEdit} disabled={mEdit.isPending}>
            Edit Old Bill
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog open={zeroFinalConfirmOpen} onClose={() => setZeroFinalConfirmOpen(false)} maxWidth="xs" fullWidth>
        <DialogTitle>Confirm Zero-Amount Bill</DialogTitle>
        <DialogContent dividers>
          <Typography color="warning.main">
            The final amount is ₹0.00. Do you want to save this bill with a zero total?
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setZeroFinalConfirmOpen(false)}>Go Back</Button>
          <Button variant="contained" color="warning" onClick={confirmZeroFinalEdit} disabled={mEdit.isPending}>
            Save Zero Bill
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog open={Boolean(editOpenLooseDraft)} onClose={() => setEditOpenLooseDraft(null)} maxWidth="xs" fullWidth>
        <DialogTitle>Open {editOpenLooseDraft ? itemUnitLabel(editOpenLooseDraft) || 'Parent Unit' : 'Parent Unit'}</DialogTitle>
        <DialogContent>
          <Box sx={{ pt: 1 }}>
            <TextField
              autoFocus
              fullWidth
              label={`How many ${editOpenLooseDraft ? itemUnitLabel(editOpenLooseDraft) || 'parent units' : 'parent units'}?`}
              type="number"
              value={editOpenLooseQty}
              onChange={(e) => setEditOpenLooseQty(e.target.value)}
              inputProps={{ min: 1, max: Number(editOpenLooseDraft?.stock || 0), step: 1 }}
              helperText={
                editOpenLooseDraft
                  ? `Available ${itemUnitLabel(editOpenLooseDraft) || 'unit(s)'}: ${Number(editOpenLooseDraft.stock || 0)}`
                  : ''
              }
            />
          </Box>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setEditOpenLooseDraft(null)}>Cancel</Button>
          <Button variant="contained" onClick={submitEditOpenLooseDraft} disabled={mEditOpenParentPacks.isPending}>
            {mEditOpenParentPacks.isPending ? 'Opening...' : 'Open'}
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog open={editAddCustomerOpen} onClose={() => setEditAddCustomerOpen(false)} maxWidth="sm" fullWidth>
        <DialogTitle>Add Customer</DialogTitle>
        <DialogContent dividers>
          <Stack gap={2} mt={1}>
            <TextField label="Name" value={editNewCustomerName} onChange={(e) => setEditNewCustomerName(e.target.value)} required fullWidth />
            <TextField
              label="Phone (optional)"
              value={editNewCustomerPhone}
              onChange={(e) => handleEditNewCustomerPhoneChange(e.target.value)}
              type="tel"
              inputProps={{ maxLength: 10, inputMode: 'numeric' }}
              helperText="Up to 10 digits"
              fullWidth
            />
            <TextField label="Address (optional)" value={editNewCustomerAddress} onChange={(e) => setEditNewCustomerAddress(e.target.value)} fullWidth />
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setEditAddCustomerOpen(false)}>Cancel</Button>
          <Button
            variant="contained"
            disabled={mEditAddCustomer.isPending}
            onClick={() => {
              const nm = editNewCustomerName.trim()
              if (!nm) {
                toast.push('Customer name is required.', 'warning')
                return
              }
              mEditAddCustomer.mutate({
                name: nm,
                phone: editNewCustomerPhone.trim() || undefined,
                address_line: editNewCustomerAddress.trim() || undefined,
              })
            }}
          >
            Save
          </Button>
        </DialogActions>
      </Dialog>
    </>
  )
}
