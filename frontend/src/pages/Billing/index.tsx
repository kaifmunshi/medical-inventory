import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import BillPaymentsPanel from '../../components/billing/BillPaymentsPanel'
import { useUserSession } from '../../components/session/UserSessionProvider'
import { editDraft, editLineTotal, billItemsMatchPayload, billIsCreditLike, isPastFinancialYear } from './editDraft'
import { billingGroupKey } from '../../lib/inventoryIdentity'
import { requestError } from '../../lib/requestError'
import type { RequestError } from '../../lib/requestError'
// F:\medical-inventory\frontend\src\pages\Billing\index.tsx
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Box,
  Button,
  Paper,
  Stack,
  TextField,
  Typography,
  IconButton,
  MenuItem,
  Divider,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Alert,
  Chip,
  Autocomplete,
  Tooltip,
} from '@mui/material'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import DeleteIcon from '@mui/icons-material/Delete'
import AddIcon from '@mui/icons-material/Add'
import PaymentsIcon from '@mui/icons-material/Payments'
import WarningAmberIcon from '@mui/icons-material/WarningAmber'

import ItemPicker from '../../components/billing/ItemPicker'
import BillSupplyPrintButton from '../../components/billing/BillSupplyPrintButton'
import { createBill, getBill, mapBillCustomer, updateBill, type Bill } from '../../services/billing'
import { createCustomer, fetchCustomers } from '../../services/customers'
import type { Customer } from '../../lib/types'
import { listBillingItemsPage } from '../../services/inventory'
import { openPack } from '../../services/lots'
import { fetchCategories } from '../../services/products'
import { PRODUCT_SEARCH_DEBOUNCE_MS, PRODUCT_SEARCH_MIN_CHARS, PRODUCT_SEARCH_PROMPT } from '../../lib/constants'
import { useToast } from '../../components/ui/Toaster'
import { invalidateFinancialQueries } from '../../lib/financialQueries'

interface CartRow {
  persisted_quantity?: number
  persisted_unit_price?: number
  persisted_line_total?: number
  item_id: number
  name: string
  category_id?: number | null
  category_filter_id?: number | null
  mrp: number
  quantity: number
  custom_unit_price: number
  item_discount_percent: number
  stock?: number
  expiry_date?: string | null
  brand?: string | null
  inventory_lot_id?: number | null
  opened_from_lot_id?: number | null
  is_loose_stock?: boolean
  stock_unit_label?: string | null
  parent_unit_name?: string | null
  child_unit_name?: string | null
  conversion_qty?: number | null
  loose_sale_enabled?: boolean
}

function formatExpiry(exp?: string | null) {
  if (!exp) return '-'
  const s = String(exp)
  const iso = s.length > 10 ? s.slice(0, 10) : s // "YYYY-MM-DD"
  const [y, m, d] = iso.split('-')
  if (!y || !m || !d) return iso
  return `${d}-${m}-${y}` // "DD-MM-YYYY"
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

// Stock is held per inventory batch. Prefer its lot id so two expiries of the
// same product never reserve each other's stock in the billing UI.
function stockReservationKey(it: any) {
  const lotId = Number(it?.inventory_lot_id || 0)
  if (lotId > 0) return `lot:${lotId}`
  return `item:${Number(it?.item_id ?? it?.id ?? 0)}`
}

function availableStockForRows(rows: CartRow[], option: any, excludedRowIndex?: number) {
  const totalStock = Math.max(0, Number(option?.stock ?? 0))
  const optionKey = stockReservationKey(option)
  const reserved = rows.reduce((total, row, rowIndex) => {
    if (rowIndex === excludedRowIndex || stockReservationKey(row) !== optionKey) return total
    return total + Math.max(0, Number(row.quantity || 0))
  }, 0)
  return Math.max(0, totalStock - reserved)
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
    Number(row?.category_id ?? 0) === Number(parent?.category_id ?? 0) &&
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

function normalizeDateInput(v: string) {
  const s = String(v || '').trim()
  if (!s) return ''
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s
  if (s.length >= 10) return s.slice(0, 10)
  return s
}

// ✅ helper: parse numeric text safely (allows empty while typing)
function parseNumText(v: string): number | '' {
  const s = String(v ?? '').trim()
  if (!s) return ''
  const n = Number(s)
  return Number.isFinite(n) ? n : ''
}

// ✅ helper: prevent mouse-wheel changing numeric-like inputs
function blurOnWheel(e: any) {
  e.currentTarget.blur()
}

const GRID_INPUT_SX = {
  '& .MuiInputBase-root': {
    height: 38,
  },
} as const

// ✅ Helper: create initial empty rows
function createEmptyRows(count: number): CartRow[] {
  return Array.from({ length: count }, () => ({
    item_id: 0,
    name: '',
    mrp: 0,
    quantity: 0,
    custom_unit_price: 0,
    item_discount_percent: 0,
  }))
}

function emptyRow(): CartRow {
  return {
    item_id: 0,
    name: '',
    mrp: 0,
    quantity: 0,
    custom_unit_price: 0,
    item_discount_percent: 0,
  }
}

function normalizeRows(input: CartRow[]): CartRow[] {
  const out = [...input]
  while (out.length < 5) out.push(emptyRow())
  if (out.length >= 5 && out.every((r) => r.item_id > 0)) out.push(emptyRow())
  return out
}

function round2(n: number) {
  return Number(Number(n || 0).toFixed(2))
}

function money(n: number | string | undefined | null) {
  return Number(n || 0).toFixed(2)
}

export default function Billing() {
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const location = useLocation()
  const raw = params.get('edit')
  const id = Number(raw)
  const valid = Number.isSafeInteger(id) && id > 0
  const query = useQuery({
    queryKey: ['billing-edit', id],
    enabled: raw != null && valid,
    queryFn: () => getBill(id),
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    refetchOnMount: 'always',
    retry: false,
  })
  const back = () => location.state?.fromBillDetail ? navigate(-1) : navigate('/billing', { replace: true })
  if (raw == null) return <BillForm key="new" />
  if (valid && query.isFetching) return <Typography>Loading bill…</Typography>
  if (!valid || query.isError || !query.data || query.data.id !== id || query.data.is_deleted) {
    return <Alert severity="error" action={<Button onClick={back}>Back</Button>}>This bill could not be opened for editing.</Alert>
  }
  return <BillForm key={`${id}-${query.dataUpdatedAt}`} bill={query.data} onBack={back} />
}

function BillForm({ bill, onBack }: { bill?: Bill; onBack?: () => void }) {
  const formActive = useRef(true)
  useEffect(() => {
    formActive.current = true
    return () => { formActive.current = false }
  }, [])
  const draft = useMemo(() => bill ? editDraft(bill) : null, [bill])
  const { currentUser } = useUserSession()
  const [oldBillPasswordOpen, setOldBillPasswordOpen] = useState(false)
  const [oldBillPassword, setOldBillPassword] = useState('')
  const returned = Number(bill?.credit_return_total || 0)

  const toast = useToast()
  const queryClient = useQueryClient()

  const initialRows = useMemo(() => normalizeRows(draft?.rows ?? createEmptyRows(5)), [draft])
  const [rows, setRows] = useState<CartRow[]>(initialRows)
  const reservedStockByBatch = useMemo(() => {
    const reserved: Record<string, number> = {}
    for (const row of rows) {
      const itemId = Number(row.item_id || 0)
      if (itemId <= 0) continue
      const key = stockReservationKey(row)
      reserved[key] = Number(reserved[key] || 0) + Math.max(0, Number(row.quantity || 0))
    }
    return reserved
  }, [rows])
  const [priceDraftByRow, setPriceDraftByRow] = useState<Record<number, string>>({})
  const [discountDraftByRow, setDiscountDraftByRow] = useState<Record<number, string>>({})
  const [stockErrorByRow, setStockErrorByRow] = useState<Record<number, string>>({})
  const [gridSearch, setGridSearch] = useState('')
  const [debouncedGridSearch, setDebouncedGridSearch] = useState('')
  const [activeGridSearchRow, setActiveGridSearchRow] = useState<number | null>(null)
  const [pendingQtyFocusRow, setPendingQtyFocusRow] = useState<number | null>(null)
  const qtyInputRefs = useRef<Record<number, HTMLInputElement | null>>({})
  const [pickerOpen, setPickerOpen] = useState(false)
  const [openLooseDraft, setOpenLooseDraft] = useState<{ item: any; rowIndex: number } | null>(null)
  const [openLooseQty, setOpenLooseQty] = useState('1')

  const [tax, setTax] = useState(0)
  const [customerQ, setCustomerQ] = useState('')
  const [selectedCustomer, setSelectedCustomer] = useState<Customer | null>(draft?.customer ?? null)
  const [addCustomerOpen, setAddCustomerOpen] = useState(false)
  const [newCustomerName, setNewCustomerName] = useState('')
  const [newCustomerPhone, setNewCustomerPhone] = useState('')
  const [newCustomerAddress, setNewCustomerAddress] = useState('')

  const [mode, setMode] = useState<'cash' | 'online' | 'split' | 'credit'>(draft?.mode ?? 'cash')
  const [splitCombination, setSplitCombination] = useState<'cash-online' | 'cash-credit' | 'online-credit' | 'cash-online-credit'>(
    draft?.splitCombination ?? 'cash-online'
  )
  const [cash, setCash] = useState<number | ''>(bill?.payment_cash || '')
  const [online, setOnline] = useState<number | ''>(bill?.payment_online || '')

  const [notes, setNotes] = useState(draft?.notes ?? '')
  const [billDateTime, setBillDateTime] = useState<string>(draft?.date ?? nowLocalDateInput())
  const [finalAmount, setFinalAmount] = useState<number>(draft?.total ?? 0)
  const [finalManuallyEdited, setFinalManuallyEdited] = useState(Boolean(bill))
  const manualFinalRowSyncRef = useRef(false)
  const [paymentAutoFilledOnce, setPaymentAutoFilledOnce] = useState(false)
  const [paymentManuallyEdited, setPaymentManuallyEdited] = useState(false)
  const [lastCreatedBill, setLastCreatedBill] = useState<Bill | null>(null)

  // ✅ Beautiful confirm dialog for CASH
  const [cashConfirmOpen, setCashConfirmOpen] = useState(false)
  const [zeroFinalConfirmOpen, setZeroFinalConfirmOpen] = useState(false)
  const gridSearchTerm = gridSearch.trim()
  const debouncedGridSearchTerm = debouncedGridSearch.trim()
  const activeGridCategoryId = activeGridSearchRow === null
    ? null
    : rows[activeGridSearchRow]?.category_filter_id ?? rows[activeGridSearchRow]?.category_id ?? null
  const hasGridCategoryFilter = activeGridCategoryId != null
  const hasReadyGridSearchTerm = (
    gridSearchTerm.length >= PRODUCT_SEARCH_MIN_CHARS &&
    debouncedGridSearchTerm.length >= PRODUCT_SEARCH_MIN_CHARS &&
    gridSearchTerm === debouncedGridSearchTerm
  )
  const canSearchGridItems = (
    activeGridSearchRow !== null &&
    (hasGridCategoryFilter || hasReadyGridSearchTerm)
  )
  const BILLING_ITEM_PAGE_SIZE = 50
  useEffect(() => {
    if (activeGridSearchRow === null || gridSearchTerm.length < PRODUCT_SEARCH_MIN_CHARS) {
      setDebouncedGridSearch('')
      return undefined
    }
    const timer = window.setTimeout(() => {
      setDebouncedGridSearch(gridSearchTerm)
    }, PRODUCT_SEARCH_DEBOUNCE_MS)
    return () => window.clearTimeout(timer)
  }, [activeGridSearchRow, gridSearchTerm])

  const { data: productCategories = [] } = useQuery({
    queryKey: ['billing-product-categories'],
    queryFn: () => fetchCategories({ active_only: true }),
    staleTime: 5 * 60_000,
  })

  const { data: inventoryItemsPage, isFetching: isFetchingGridItems } = useQuery({
    queryKey: ['billing-grid-items', debouncedGridSearchTerm, activeGridCategoryId],
    queryFn: async ({ signal }) => {
      if (
        activeGridSearchRow === null ||
        (!hasGridCategoryFilter && debouncedGridSearchTerm.length < PRODUCT_SEARCH_MIN_CHARS) ||
        (!hasGridCategoryFilter && gridSearchTerm !== debouncedGridSearchTerm)
      ) {
        return { items: [], total: 0, next_offset: null }
      }
      try {
        return await listBillingItemsPage(
          hasReadyGridSearchTerm ? debouncedGridSearchTerm : '',
          BILLING_ITEM_PAGE_SIZE,
          0,
          activeGridCategoryId != null ? { category_id: Number(activeGridCategoryId) } : undefined,
          { signal },
        )
      } catch (caught) {
        const err = requestError(caught)
        if (err?.code === 'ERR_CANCELED' || err?.name === 'CanceledError') throw err
        const msg = err?.response?.data?.detail || err?.message || 'Failed to load products'
        toast.push(String(msg), 'error')
        throw err
      }
    },
    enabled: canSearchGridItems,
    staleTime: 60_000,
    gcTime: 5 * 60_000,
    refetchOnWindowFocus: false,
    retry: false,
  })
  const inventoryItems = canSearchGridItems ? inventoryItemsPage?.items || [] : []
  const { data: customerOptions = [] } = useQuery({
    queryKey: ['billing-customers', customerQ],
    queryFn: () => fetchCustomers({ q: customerQ }),
  })
  const customerOptionsWithSelected = useMemo(() => {
    if (!selectedCustomer) return customerOptions
    const hasSelected = customerOptions.some((c) => Number(c?.id) === Number(selectedCustomer.id))
    return hasSelected ? customerOptions : [selectedCustomer, ...customerOptions]
  }, [customerOptions, selectedCustomer])
  const inventoryItemsSorted = useMemo(() => {
    const all = inventoryItems.map((item) => draft ? { ...item, stock: item.stock + (draft.original[item.id] || 0) } : item)
    const byGroup = new Map<string, any[]>()

    for (const it of all) {
      const key = billingGroupKey(it)
      const arr = byGroup.get(key) ?? []
      arr.push(it)
      byGroup.set(key, arr)
    }

    const out: any[] = []
    for (const group of byGroup.values()) {
      const sorted = [...group].sort((a: any, b: any) => {
        const da = toIsoDateOnly(a?.expiry_date)
        const db = toIsoDateOnly(b?.expiry_date)
        if (!da && !db) return 0
        if (!da) return 1
        if (!db) return -1
        return da.localeCompare(db)
      })
      const inStock = sorted.filter((x: any) => Number(x?.stock ?? 0) > 0)
      const visible = inStock.length > 0 ? inStock : sorted.slice(0, 1)
      out.push(...visible)
    }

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
  }, [inventoryItems, draft])
  const mAddCustomer = useMutation({
    mutationFn: createCustomer,
    onSuccess: (created) => {
      setSelectedCustomer(created)
      setAddCustomerOpen(false)
      setNewCustomerName('')
      setNewCustomerPhone('')
      setNewCustomerAddress('')
      setCustomerQ(String(created.name || ''))
      queryClient.invalidateQueries({ queryKey: ['billing-customers'] })
      queryClient.invalidateQueries({ queryKey: ['customers'] })
      toast.push('Customer added.', 'success')
    },
    onError: (err: RequestError) => {
      const msg = err?.response?.data?.detail || err?.message || 'Failed to add customer'
      toast.push(String(msg), 'error')
    },
  })

  const mOpenParentPacks = useMutation({
    mutationFn: async ({ item, rowIndex, packs }: { item: any; rowIndex: number; packs: number }) => {
      if (!item?.inventory_lot_id && !item?.id) throw new Error('Parent item link is missing')
      const event = await openPack({
        lot_id: item.inventory_lot_id ? Number(item.inventory_lot_id) : undefined,
        item_id: item.inventory_lot_id ? undefined : Number(item.id),
        packs_opened: packs,
        note: 'Opened from billing for loose sale',
      })
      const freshPage = await listBillingItemsPage(String(item.name || ''), BILLING_ITEM_PAGE_SIZE, 0)
      return {
        rowIndex,
        packs,
        loose: findOpenedLooseItem(freshPage.items as any[], item, event.loose_item_id),
      }
    },
    onSuccess: ({ loose, rowIndex, packs }) => {
      queryClient.invalidateQueries({ queryKey: ['billing-grid-items'] })
      queryClient.invalidateQueries({ queryKey: ['billing-items'] })
      queryClient.invalidateQueries({ queryKey: ['lots'] })
      queryClient.invalidateQueries({ queryKey: ['pack-open-events'] })
      queryClient.invalidateQueries({ queryKey: ['inventory-items'] })
      queryClient.invalidateQueries({ queryKey: ['dash-inventory-stats'] })
      setOpenLooseDraft(null)
      setOpenLooseQty('1')
      if (loose) {
        selectItemAtRow(rowIndex, loose)
        toast.push(`Opened ${packs} parent unit(s) and selected loose stock.`, 'success')
      } else {
        toast.push(`Opened ${packs} parent unit(s). Search again and select the loose row.`, 'success')
      }
    },
    onError: (err: RequestError) => {
      const msg = err?.response?.data?.detail || err?.message || 'Could not open parent unit'
      toast.push(String(msg), 'error')
    },
  })

  function submitOpenLooseDraft() {
    if (!openLooseDraft) return
    const packs = Math.floor(Number(openLooseQty || 0))
    const stock = Number(openLooseDraft.item?.stock || 0)
    if (!Number.isFinite(packs) || packs <= 0) {
      toast.push('Enter a valid parent unit count', 'warning')
      return
    }
    if (packs > stock) {
      toast.push(`Only ${stock} ${itemUnitLabel(openLooseDraft.item) || 'unit(s)'} available to open.`, 'warning')
      return
    }
    mOpenParentPacks.mutate({ item: openLooseDraft.item, rowIndex: openLooseDraft.rowIndex, packs })
  }

  function handleNewCustomerPhoneChange(raw: string) {
    const digits = raw.replace(/\D/g, '').slice(0, 10)
    setNewCustomerPhone(digits)
  }

  // ✅ Helper: count rows with actual items (item_id > 0)
  const filledRowCount = rows.filter((r) => r.item_id > 0).length
  const validLineCount = rows.filter((r) => r.item_id > 0 && Number(r.quantity) > 0).length

  function setStockError(i: number, msg?: string) {
    setStockErrorByRow((prev) => {
      const next = { ...prev }
      if (msg) next[i] = msg
      else delete next[i]
      return next
    })
  }

  function clearRowDrafts(i: number) {
    setPriceDraftByRow((prev) => {
      const next = { ...prev }
      delete next[i]
      return next
    })
    setDiscountDraftByRow((prev) => {
      const next = { ...prev }
      delete next[i]
      return next
    })
  }

  useEffect(() => {
    if (pendingQtyFocusRow === null) return
    const input = qtyInputRefs.current[pendingQtyFocusRow]
    if (input) {
      input.focus()
      input.select()
      setPendingQtyFocusRow(null)
    }
  }, [pendingQtyFocusRow, rows])

  const totals = useMemo(() => {
    const subtotal = rows
      .filter((r) => Number(r.item_id) > 0)
      .reduce((s, r) => s + Number(r.quantity || 0) * Number(r.mrp || 0), 0)
    const lineTotal = rows
      .filter((r) => Number(r.item_id) > 0)
      .reduce((s, r) => s + editLineTotal(r), 0)
    const discount = Math.max(0, subtotal - lineTotal)
    const taxAmount = lineTotal * (Number(tax) || 0) / 100
    return {
      subtotal: Number(subtotal.toFixed(2)),
      discount: Number(discount.toFixed(2)),
      tax: Number(taxAmount.toFixed(2)),
      total: Number((lineTotal + taxAmount).toFixed(2)),
    }
  }, [rows, tax])

  const finalByRows = useMemo(
    () =>
      rows
        .filter((r) => Number(r.item_id) > 0)
        .reduce((s, r) => s + editLineTotal(r), 0),
    [rows]
  )

  useEffect(() => {
    if (!finalManuallyEdited) {
      setFinalAmount(Number(finalByRows.toFixed(2)))
    }
  }, [finalByRows, finalManuallyEdited])

  // A product/quantity/line-price change starts a fresh computed total. The
  // manual flag is only meant to protect a final-amount draft while it is being
  // typed; it must not leave later cart changes pinned to an old amount.
  useEffect(() => {
    // Repricing rows is part of committing a manual final amount. Do not treat
    // that internally-triggered row update as a new cart edit: some quantity
    // combinations cannot represent every paise using two-decimal unit prices,
    // while the submitted final amount and backend line allocation still can.
    if (draft && rows === initialRows) return
    if (manualFinalRowSyncRef.current) {
      manualFinalRowSyncRef.current = false
      return
    }
    setFinalManuallyEdited(false)
  }, [rows])

  function applyFinalAmountToRows(targetFinal: number) {
    const safeTarget = round2(Math.max(0, Number(targetFinal || 0)))
    setPriceDraftByRow({})
    setDiscountDraftByRow({})
    setRows((prev) => {
      const active = prev
        .map((r, idx) => ({ r, idx }))
        .filter(({ r }) => Number(r.item_id) > 0 && Number(r.quantity) > 0)
      if (active.length === 0) return prev

      const currentLineTotal = round2(
        active.reduce((s, { r }) => s + editLineTotal(r), 0)
      )
      const mrpLineTotal = round2(
        active.reduce((s, { r }) => s + Number(r.quantity || 0) * Number(r.mrp || 0), 0)
      )
      const baseTotal = currentLineTotal > 0 ? currentLineTotal : mrpLineTotal
      if (baseTotal <= 0) return prev

      const factor = safeTarget / baseTotal
      let running = 0

      const next = prev.map((row, rowIdx) => {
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
        }
      })

      const residual = round2(safeTarget - running)
      if (Math.abs(residual) > 0.0001) {
        // A two-decimal unit price changes a line total in increments of its
        // quantity (for example, a qty-2 row can only move by ₹0.02). Pick a
        // row that can absorb the residual exactly so a requested whole-rupee
        // final does not fall back by one paise after rows are recomputed.
        const adjustmentRow = active
          .map(({ idx }) => {
            const row = next[idx]
            const qty = Math.max(1, Math.floor(Number(row.quantity || 0)))
            const unitDelta = round2(residual / qty)
            const adjustedUnit = round2(Number(row.custom_unit_price || 0) + unitDelta)
            const exact = Math.abs(round2(unitDelta * qty) - residual) < 0.0001
            return { idx, row, qty, adjustedUnit, exact }
          })
          .filter(({ adjustedUnit }) => adjustedUnit >= 0)
          .sort((a, b) => Number(b.exact) - Number(a.exact) || a.qty - b.qty)[0]

        if (!adjustmentRow) return normalizeRows(next)
        const { idx: adjustmentIdx, row: adjustmentBaseRow, adjustedUnit } = adjustmentRow
        const mrp = Number(adjustmentBaseRow.mrp || 0)
        const pct = mrp > 0 ? ((mrp - adjustedUnit) / mrp) * 100 : 0
        const safePct = Math.min(100, Math.max(0, pct))
        next[adjustmentIdx] = {
          ...adjustmentBaseRow,
          custom_unit_price: adjustedUnit,
          item_discount_percent: round2(safePct),
        }
      }

      manualFinalRowSyncRef.current = true
      return normalizeRows(next)
    })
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

  const grossFinal = round2(finalAmount)
  const chosenFinal = round2(Math.max(0, grossFinal - returned))
  const splitCreditAmount = Number(
    (
      splitCombination === 'cash-credit'
        ? chosenFinal - Number(cash || 0)
        : splitCombination === 'online-credit'
          ? chosenFinal - Number(online || 0)
          : splitCombination === 'cash-online-credit'
            ? chosenFinal - Number(cash || 0) - Number(online || 0)
          : 0
    ).toFixed(2)
  )
  const partialCreditAmount = Number(
    (
      mode === 'cash'
        ? Math.max(0, chosenFinal - Number(cash || 0))
        : mode === 'online'
          ? Math.max(0, chosenFinal - Number(online || 0))
          : 0
    ).toFixed(2)
  )
  const effectiveDiscountPercent = totals.subtotal > 0 ? ((totals.discount / totals.subtotal) * 100) : 0
  const customerNote = useMemo(() => {
    if (!selectedCustomer) return ''
    const parts: string[] = [String(selectedCustomer.name || '').trim()]
    if (selectedCustomer.phone) parts.push(String(selectedCustomer.phone).trim())
    if (selectedCustomer.address_line) parts.push(String(selectedCustomer.address_line).trim())
    return `Customer: ${parts.filter(Boolean).join(' | ')}`
  }, [selectedCustomer])
  const effectiveNotes = useMemo(() => {
    if (bill && draft && selectedCustomer === draft.customer && notes === draft.notes) return bill.notes || ''
    const freeText = String(notes || '').trim()
    if (customerNote && freeText) return `${customerNote}\n${freeText}`
    if (customerNote) return customerNote
    return freeText
  }, [customerNote, notes, bill, draft, selectedCustomer])

  const paymentsOk = useMemo(() => {
    const c = Number(cash || 0)
    const o = Number(online || 0)
    if (chosenFinal <= 0) return round2(c) === 0 && round2(o) === 0
    if (mode === 'credit') return true
    if (mode === 'cash') return c > 0 && round2(c) <= chosenFinal
    if (mode === 'online') return o > 0 && round2(o) <= chosenFinal
    if (splitCombination === 'cash-online') {
      return c > 0 && o > 0 && round2(c + o) === chosenFinal
    }
    if (splitCombination === 'cash-credit') {
      return c > 0 && round2(c) < chosenFinal
    }
    if (splitCombination === 'online-credit') {
      return o > 0 && round2(o) < chosenFinal
    }
    if (splitCombination === 'cash-online-credit') {
      return c > 0 && o > 0 && round2(c + o) < chosenFinal
    }
    return false
  }, [mode, cash, online, chosenFinal, splitCombination])

  function handleCashAmountChange(raw: string) {
    const parsed = parseNumText(raw)
    if (mode === 'split' && splitCombination === 'cash-online') {
      if (parsed === '') {
        setCash('')
        setOnline(chosenFinal > 0 ? chosenFinal : '')
        return
      }
      const c = Math.min(chosenFinal, Math.max(0, round2(Number(parsed))))
      setCash(c)
      setOnline(round2(Math.max(0, chosenFinal - c)))
      return
    }
    setCash(parsed as any)
  }

  function handleOnlineAmountChange(raw: string) {
    const parsed = parseNumText(raw)
    if (mode === 'split' && splitCombination === 'cash-online') {
      if (parsed === '') {
        setOnline('')
        setCash(chosenFinal > 0 ? chosenFinal : '')
        return
      }
      const o = Math.min(chosenFinal, Math.max(0, round2(Number(parsed))))
      setOnline(o)
      setCash(round2(Math.max(0, chosenFinal - o)))
      return
    }
    setOnline(parsed as any)
  }

  function handleAmountFocus(kind: 'cash' | 'online') {
    if (paymentAutoFilledOnce) return
    if (chosenFinal <= 0) return
    if (kind === 'cash') {
      if (cash !== '') return
      const suggested = mode === 'split'
        ? round2(chosenFinal / (splitCombination === 'cash-online-credit' ? 3 : 2))
        : chosenFinal
      handleCashAmountChange(String(suggested))
      setPaymentAutoFilledOnce(true)
      setPaymentManuallyEdited(false)
      return
    }
    if (online !== '') return
    const suggested = mode === 'split'
      ? round2(chosenFinal / (splitCombination === 'cash-online-credit' ? 3 : 2))
      : chosenFinal
    handleOnlineAmountChange(String(suggested))
    setPaymentAutoFilledOnce(true)
    setPaymentManuallyEdited(false)
  }

  function syncPaymentFieldsFromFinal(target: number) {
    const next = round2(Math.max(0, Number(target || 0) - returned))
    if (mode === 'cash') {
      setCash(next || '')
      setOnline('')
    } else if (mode === 'online') {
      setCash('')
      setOnline(next || '')
    } else if (mode === 'split' && splitCombination === 'cash-online') {
      const c = Math.min(next, Math.max(0, round2(Number(cash || 0))))
      setCash(c || '')
      setOnline(round2(Math.max(0, next - c)) || '')
    }
  }

  function commitPaymentAmountBlur() {
    let nextFinal: number | null = null
    if (mode === 'split' && splitCombination === 'cash-online') {
      nextFinal = Number(cash || 0) + Number(online || 0)
    }
    if (nextFinal === null || nextFinal <= 0) return
    const safe = round2(nextFinal + returned)
    setFinalAmount(safe)
    setFinalManuallyEdited(true)
    applyFinalAmountToRows(safe)
  }

  function commitFinalAmountBlur(rawValue?: string) {
    // Read from the input on blur instead of relying only on React state. Selecting
    // another product immediately after typing can blur this field before the last
    // state update is visible here; applying that stale value (often 0) would make
    // every existing line a 100% discount.
    if (rawValue !== undefined && rawValue.trim() === '') {
      const computed = round2(finalByRows)
      setFinalAmount(computed)
      setFinalManuallyEdited(false)
      syncPaymentFieldsFromFinal(computed)
      setPaymentManuallyEdited(false)
      return
    }
    const parsed = rawValue === undefined ? finalAmount : parseNumText(rawValue)
    const safe = round2(Math.max(0, Number(parsed || 0)))
    setFinalAmount(safe)
    syncPaymentFieldsFromFinal(safe)
    setPaymentManuallyEdited(false)
    applyFinalAmountToRows(safe)
  }

  useEffect(() => {
    if ((!paymentAutoFilledOnce && !bill) || paymentManuallyEdited || finalManuallyEdited) return
    syncPaymentFieldsFromFinal(finalByRows)
  }, [finalByRows, finalManuallyEdited, paymentAutoFilledOnce, paymentManuallyEdited])

  useEffect(() => {
    if (mode !== 'split' || splitCombination !== 'cash-online') return
    if (cash === '' && online === '') return
    const c = Math.min(chosenFinal, Math.max(0, round2(Number(cash || 0))))
    setCash(c)
    setOnline(round2(Math.max(0, chosenFinal - c)))
  }, [mode, splitCombination, chosenFinal])

  // ✅ Notes compulsory for CREDIT
  const notesOkForCredit = mode !== 'credit' || effectiveNotes.trim().length > 0

  const mBill = useMutation({
    mutationFn: async (pin?: string) => {
      if (draft && draft.mode !== mode && !window.confirm(`Change payment mode from ${draft.mode} to ${mode}?`)) {
        throw new Error('Edit cancelled')
      }
      // ✅ enforce notes for credit also on submit (backend safety)
      if (mode === 'credit' && effectiveNotes.trim().length === 0) {
        toast.push(
          'Credit bill cannot be saved without notes. Please add customer name/phone and credit details, then try again.',
          'warning'
        )
        throw new Error('Notes required for credit')
      }

      const payload: any = {
        items: rows
          .filter((r) => Number(r.item_id) > 0 && Number(r.quantity) > 0)
          .map((r) => ({
            item_id: r.item_id,
            ...(bill ? { line_total: editLineTotal(r) } : {}),
            quantity: Number(r.quantity) || 1,
            mrp: Number(r.mrp) || 0,
            custom_unit_price: Number(r.custom_unit_price ?? r.mrp ?? 0),
          })),
        discount_percent: 0,
        tax_percent: Number(tax) || 0,
        customer_id: selectedCustomer?.id && Number(selectedCustomer.id) > 0 ? Number(selectedCustomer.id) : undefined,
        payment_mode: mode,
        payment_cash: Number(cash || 0),
        payment_online: Number(online || 0),
        final_amount: grossFinal,
        date_time: normalizeDateInput(billDateTime),
        notes: effectiveNotes,
      }

      if (chosenFinal <= 0) {
        payload.payment_mode = 'cash'
        payload.payment_cash = 0
        payload.payment_online = 0
        payload.payment_credit = 0
      } else if (mode === 'credit') {
        payload.payment_cash = 0
        payload.payment_online = 0
      } else if (mode === 'cash') {
        const paidCash = round2(Number(payload.payment_cash || 0))
        if (paidCash > chosenFinal) {
          toast.push('Cash amount cannot be greater than Final Amount.', 'error')
          throw new Error('Invalid cash amount')
        }
        payload.payment_cash = paidCash
        payload.payment_online = 0
        if (paidCash < chosenFinal) {
          payload.payment_mode = 'split'
          payload.payment_credit = round2(chosenFinal - paidCash)
        }
      } else if (mode === 'online') {
        const paidOnline = round2(Number(payload.payment_online || 0))
        if (paidOnline > chosenFinal) {
          toast.push('Online amount cannot be greater than Final Amount.', 'error')
          throw new Error('Invalid online amount')
        }
        payload.payment_cash = 0
        payload.payment_online = paidOnline
        if (paidOnline < chosenFinal) {
          payload.payment_mode = 'split'
          payload.payment_credit = round2(chosenFinal - paidOnline)
        }
      } else {
        if (splitCombination === 'cash-online') {
          const sum = +(
            Number(payload.payment_cash || 0) + Number(payload.payment_online || 0)
          ).toFixed(2)
          if (Number(payload.payment_cash || 0) <= 0 || Number(payload.payment_online || 0) <= 0 || sum !== chosenFinal) {
            toast.push(
              `Split payment mismatch. Cash + Online must equal Final Amount (₹${chosenFinal.toFixed(2)}).`,
              'error'
            )
            throw new Error('Split amounts must equal Final Amount')
          }
        } else if (splitCombination === 'cash-credit') {
          payload.payment_online = 0
          payload.payment_credit = Number((chosenFinal - Number(payload.payment_cash || 0)).toFixed(2))
          if (Number(payload.payment_cash || 0) <= 0 || payload.payment_credit <= 0) {
            toast.push('Cash and Credit must each have a positive amount.', 'error')
            throw new Error('Invalid split amounts')
          }
        } else if (splitCombination === 'online-credit') {
          payload.payment_cash = 0
          payload.payment_credit = Number((chosenFinal - Number(payload.payment_online || 0)).toFixed(2))
          if (Number(payload.payment_online || 0) <= 0 || payload.payment_credit <= 0) {
            toast.push('Online and Credit must each have a positive amount.', 'error')
            throw new Error('Invalid split amounts')
          }
        } else {
          payload.payment_credit = Number((chosenFinal - Number(payload.payment_cash || 0) - Number(payload.payment_online || 0)).toFixed(2))
          if (Number(payload.payment_cash || 0) <= 0 || Number(payload.payment_online || 0) <= 0 || payload.payment_credit <= 0) {
            toast.push('Cash, Online, and Credit must each have a positive amount.', 'error')
            throw new Error('Invalid three-way split amounts')
          }
        }
      }

      if (bill && draft) {
        if (pin) payload.old_bill_password = pin
        if (billDateTime === draft.date) payload.date_time = bill.date_time
        if (!bill.customer_id && !payload.customer_id && bill.party_id) payload.party_id = bill.party_id
        if (payload.customer_id && !bill.customer_id && !bill.party_id && billIsCreditLike(bill)
          && billItemsMatchPayload(bill, payload.items) && grossFinal === draft.total
          && billDateTime === draft.date && mode === draft.mode
          && round2(Number(cash)) === round2(bill.payment_cash) && round2(Number(online)) === round2(bill.payment_online)) {
          return mapBillCustomer(bill.id, { customer_id: payload.customer_id, notes: effectiveNotes })
        }
        return updateBill(bill.id, payload)
      }
      return createBill(payload)
    },
    onSuccess: (created) => {
      void invalidateFinancialQueries(queryClient)
      for (const root of ['inventory-items', 'inventory-group', 'inventory-group-summary', 'stock-card-product-ledger',
        'stock-card-batch-ledger', 'stock-card-reconciliation', 'inventory-autocomplete', 'inventory-dashboard-stats', 'dash-inventory-stats', 'dash-inventory', 'billing-grid-items', 'billing-items', 'lots', 'bill-payments-panel',
        'rpt-stock-items-page', 'rpt-stock-ledger-group', 'dash-cashbook', 'dash-cashbook-history', 'dash-cashbook-history-summary']) {
        void queryClient.invalidateQueries({ queryKey: [root] })
      }
      if (bill) {
        queryClient.setQueryData(['billing-edit', bill.id], created)
        toast.push(`Bill #${created.bill_number || bill.id} updated.`, 'success')
        if (formActive.current) onBack?.()
        return
      }
      setLastCreatedBill(created as Bill)
      setRows(normalizeRows([]))
      setPriceDraftByRow({})
      setDiscountDraftByRow({})
      setStockErrorByRow({})
      setTax(0)
      setMode('cash')
      setSplitCombination('cash-online')
      setCash('')
      setOnline('')
      setNotes('')
      setSelectedCustomer(null)
      setCustomerQ('')
      setBillDateTime(nowLocalDateInput())
      setFinalAmount(0)
      setFinalManuallyEdited(false)
      setPaymentAutoFilledOnce(false)
      setPaymentManuallyEdited(false)
      toast.push('Bill created successfully. Inventory and payment entries were updated.', 'success')
    },
    onError: (err: RequestError) => {
      const msg = err?.response?.data?.detail || err?.message || 'Failed to save bill'
      toast.push(`Could not ${bill ? 'update' : 'create'} bill. Reason: ${msg}`, 'error')
    },
  })

  function addRow(it: any) {
    setRows((prev) => {
      const available = availableStockForRows(prev, it)
      if (available < 1) {
        toast.push('This item has no remaining stock available for this bill.', 'error')
        return prev
      }
      const idx = prev.findIndex((p) => Number(p.item_id) === Number(it.id))
      if (idx >= 0) {
        const next = prev.map((r, i) => {
          if (i !== idx) return r
          const nextQty = Number(r.quantity || 0) + 1
          const stock = Number(r.stock ?? 0)
          if (nextQty > stock) {
            setStockError(
              idx,
              `Only ${stock} unit(s) are available for ${r.name}.`
            )
            toast.push(
              `Only ${stock} unit(s) are available for ${r.name}. Existing quantity was kept.`,
              'warning'
            )
            return r
          }
          setStockError(idx)
          return { ...r, quantity: nextQty }
        })
        setPendingQtyFocusRow(idx)
        toast.push('Item already exists in the grid, so quantity was increased by 1.', 'info')
        return normalizeRows(next)
      }

      // ✅ Try to fill an empty row first
      const emptyIdx = prev.findIndex((p) => p.item_id === 0)
      if (emptyIdx >= 0) {
        const next = prev.map((r, i) =>
          i === emptyIdx
            ? {
                item_id: it.id,
                name: it.name,
                category_id: it.category_id ?? null,
                category_filter_id: it.category_id ?? null,
                mrp: Number(it.mrp) || 0,
                quantity: 1,
                custom_unit_price: Number(it.mrp) || 0,
                item_discount_percent: 0,
                stock: it.stock,
                expiry_date: it.expiry_date ?? null,
                brand: it.brand ?? null,
                inventory_lot_id: it.inventory_lot_id ?? null,
                opened_from_lot_id: it.opened_from_lot_id ?? null,
                is_loose_stock: Boolean(it.is_loose_stock),
                stock_unit_label: it.stock_unit_label ?? null,
                parent_unit_name: it.parent_unit_name ?? null,
                child_unit_name: it.child_unit_name ?? null,
                conversion_qty: it.conversion_qty ?? null,
                loose_sale_enabled: Boolean(it.loose_sale_enabled),
              }
            : r
        )
        setStockError(emptyIdx)
        toast.push('Item added to an empty row in the billing grid.', 'info')
        return normalizeRows(next)
      }

      const next = [
        ...prev,
        {
          item_id: it.id,
          name: it.name,
          category_id: it.category_id ?? null,
          category_filter_id: it.category_id ?? null,
          mrp: Number(it.mrp) || 0,
          quantity: 1,
          custom_unit_price: Number(it.mrp) || 0,
          item_discount_percent: 0,
          stock: it.stock,
          expiry_date: it.expiry_date ?? null,
          brand: it.brand ?? null,
          inventory_lot_id: it.inventory_lot_id ?? null,
          opened_from_lot_id: it.opened_from_lot_id ?? null,
          is_loose_stock: Boolean(it.is_loose_stock),
          stock_unit_label: it.stock_unit_label ?? null,
          parent_unit_name: it.parent_unit_name ?? null,
          child_unit_name: it.child_unit_name ?? null,
          conversion_qty: it.conversion_qty ?? null,
          loose_sale_enabled: Boolean(it.loose_sale_enabled),
        },
      ]
      setStockError(prev.length)
      toast.push('Item added successfully. A new billing row has been created for it.', 'success')
      return normalizeRows(next)
    })
  }

  function rowSelectedOption(row: CartRow) {
    if (Number(row.item_id) <= 0) return null
    return {
      id: row.item_id,
      name: row.name,
      category_id: row.category_id ?? null,
      brand: row.brand ?? '',
      mrp: row.mrp,
      stock: row.stock ?? 0,
      expiry_date: row.expiry_date ?? null,
      inventory_lot_id: row.inventory_lot_id ?? null,
      opened_from_lot_id: row.opened_from_lot_id ?? null,
      is_loose_stock: Boolean(row.is_loose_stock),
      stock_unit_label: row.stock_unit_label ?? null,
      parent_unit_name: row.parent_unit_name ?? null,
      child_unit_name: row.child_unit_name ?? null,
      conversion_qty: row.conversion_qty ?? null,
      loose_sale_enabled: Boolean(row.loose_sale_enabled),
    }
  }

  function availableStockForOption(option: any, targetRowIndex: number) {
    return availableStockForRows(rows, option, targetRowIndex)
  }

  function setQty(i: number, q: number) {
    setRows((prev) => {
      const next = prev.map((r, idx) => {
          if (idx !== i) return r
          if (Number(r.item_id) <= 0) return r
          const raw = Number.isFinite(Number(q)) ? Number(q) : 0
          const normalized = Math.max(0, Math.floor(raw))
          const available = availableStockForRows(prev, r, i)
          if (normalized > available) {
            setStockError(
              i,
              `Only ${available} unit(s) are available for ${r.name}.`
            )
            toast.push(
              `Only ${available} unit(s) are available for ${r.name}. Existing quantity was kept.`,
              'warning'
            )
            return r
          }
          setStockError(i)
          return { ...r, quantity: normalized }
        })
      return normalizeRows(next)
    })
  }

  function normalizeQtyOnBlur(i: number) {
    setRows((prev) =>
      normalizeRows(
        prev.map((r, idx) => {
          if (idx !== i) return r
          if (Number(r.item_id) <= 0) return r
          const qty = Math.max(0, Math.floor(Number(r.quantity || 0)))
          setStockError(i)
          return { ...r, quantity: qty }
        })
      )
    )
  }

  function removeRow(i: number) {
    setRows((prev) => normalizeRows(prev.map((r, idx) => (
      idx === i ? { ...emptyRow(), category_filter_id: r.category_filter_id ?? null } : r
    ))))
    setStockError(i)
    clearRowDrafts(i)
    toast.push('Row cleared successfully. You can now select another item in that row.', 'info')
  }

  function selectItemAtRow(i: number, it: any | null) {
    setRows((prev) => {
      if (!it) {
        setStockError(i)
        clearRowDrafts(i)
        return normalizeRows(prev.map((r, idx) => (
          idx === i ? { ...emptyRow(), category_filter_id: r.category_filter_id ?? null } : r
        )))
      }
      const available = availableStockForRows(prev, it, i)
      if (available <= 0) {
        toast.push('This item is currently out of stock, so it cannot be selected here.', 'error')
        setStockError(i, `Selected item has no stock available.`)
        return prev
      }

      const dup = prev.findIndex((r, idx) => idx !== i && Number(r.item_id) === Number(it.id))
      if (dup >= 0) {
        const next = prev.map((r, idx) => {
          if (idx === dup) {
            const nextQty = Number(r.quantity || 0) + 1
            const stock = Number(r.stock ?? 0)
            if (nextQty > stock) {
              setStockError(
                dup,
                `Only ${stock} unit(s) are available for ${r.name}.`
              )
              toast.push(
                `Only ${stock} unit(s) are available for ${r.name}. Existing quantity was kept.`,
                'warning'
              )
              return r
            }
            setStockError(dup)
            return {
              ...r,
              quantity: nextQty,
            }
          }
          if (idx === i) return { ...emptyRow(), category_filter_id: r.category_filter_id ?? null }
          return r
        })
        setStockError(i)
        clearRowDrafts(i)
        setPendingQtyFocusRow(dup)
        toast.push('This item already exists in another row, so that row quantity was increased by 1.', 'info')
        return normalizeRows(next)
      }

      const next = prev.map((r, idx) =>
        idx === i
          ? {
              item_id: Number(it.id),
              name: String(it.name || ''),
              category_id: it.category_id ?? null,
              category_filter_id: r.category_filter_id ?? it.category_id ?? null,
              mrp: Number(it.mrp || 0),
              quantity: Number(r.quantity || 0) > 0 ? Number(r.quantity) : 1,
              custom_unit_price: Number(it.mrp || 0),
              item_discount_percent: 0,
              stock: Number(it.stock ?? 0),
              expiry_date: it.expiry_date ?? null,
              brand: it.brand ?? null,
              inventory_lot_id: it.inventory_lot_id ?? null,
              opened_from_lot_id: it.opened_from_lot_id ?? null,
              is_loose_stock: Boolean(it.is_loose_stock),
              stock_unit_label: it.stock_unit_label ?? null,
              parent_unit_name: it.parent_unit_name ?? null,
              child_unit_name: it.child_unit_name ?? null,
              conversion_qty: it.conversion_qty ?? null,
              loose_sale_enabled: Boolean(it.loose_sale_enabled),
            }
          : r
      )
      setStockError(i)
      clearRowDrafts(i)
      return normalizeRows(next)
    })
  }

  function setCustomUnitPrice(i: number, v: number) {
    const n = Math.max(0, Number(v) || 0)
    setRows((prev) =>
      normalizeRows(
        prev.map((r, idx) => {
          if (idx !== i) return r
          const nextPrice = Number(n.toFixed(2))
          const mrp = Number(r.mrp || 0)
          const pct = mrp > 0 ? ((mrp - nextPrice) / mrp) * 100 : 0
          const safePct = Math.min(100, Math.max(0, pct))
          return {
            ...r,
            custom_unit_price: nextPrice,
            item_discount_percent: Number(safePct.toFixed(2)),
          }
        })
      )
    )
  }

  function handleCustomPriceChange(i: number, raw: string) {
    setPriceDraftByRow((prev) => ({ ...prev, [i]: raw }))
  }

  function commitCustomPrice(i: number, rawValue?: string) {
    if (Number(rows[i]?.item_id || 0) <= 0) return
    const raw = String(rawValue ?? priceDraftByRow[i] ?? '').trim()
    if (raw === '') {
      setPriceDraftByRow((prev) => {
        const next = { ...prev }
        delete next[i]
        return next
      })
      return
    }
    const parsed = Number(raw)
    if (!Number.isFinite(parsed)) {
      setPriceDraftByRow((prev) => {
        const next = { ...prev }
        delete next[i]
        return next
      })
      return
    }
    const safe = Math.max(0, parsed)
    setCustomUnitPrice(i, safe)
    setPriceDraftByRow((prev) => {
      const next = { ...prev }
      delete next[i]
      return next
    })
  }

  function setItemDiscountPercent(i: number, v: number) {
    setRows((prev) =>
      normalizeRows(
        prev.map((r, idx) => {
          if (idx !== i) return r
          const mrp = Number(r.mrp || 0)
          const safePct = Math.min(100, Math.max(0, Number(v) || 0))
          const price = mrp > 0 ? mrp * (1 - safePct / 100) : 0
          return {
            ...r,
            item_discount_percent: Number(safePct.toFixed(2)),
            custom_unit_price: Number(price.toFixed(2)),
          }
        })
      )
    )
  }

  function handleRowDiscountChange(i: number, raw: string) {
    setDiscountDraftByRow((prev) => ({ ...prev, [i]: raw }))
  }

  function commitRowDiscount(i: number, rawValue?: string) {
    if (Number(rows[i]?.item_id || 0) <= 0) return
    const raw = String(rawValue ?? discountDraftByRow[i] ?? '').trim()
    if (raw === '') {
      setDiscountDraftByRow((prev) => {
        const next = { ...prev }
        delete next[i]
        return next
      })
      return
    }
    const parsed = Number(raw)
    if (!Number.isFinite(parsed)) {
      setDiscountDraftByRow((prev) => {
        const next = { ...prev }
        delete next[i]
        return next
      })
      return
    }
    setItemDiscountPercent(i, parsed)
    setDiscountDraftByRow((prev) => {
      const next = { ...prev }
      delete next[i]
      return next
    })
  }

  // ✅ submit handler with CASH confirm
  function submitBill() {
    if (bill && isPastFinancialYear(bill.date_time)) {
      setOldBillPassword('')
      setOldBillPasswordOpen(true)
    } else mBill.mutate(undefined)
  }

  function confirmOldBillEdit() {
    if (!oldBillPassword.trim() || mBill.isPending) return
    setOldBillPasswordOpen(false)
    mBill.mutate(oldBillPassword.trim())
  }

  const handleCreateBill = () => {
    if (mBill.isPending) return
    if (validLineCount === 0) {
      toast.push('Add at least one item before saving the bill.', 'warning')
      return
    }
    if (!paymentsOk) {
      toast.push('Check payment amounts before saving the bill.', 'warning')
      return
    }

    if (!notesOkForCredit) {
      toast.push(
        'Credit mode requires notes. Please add customer details and credit terms before saving the bill.',
        'warning'
      )
      return
    }

    if (grossFinal === 0) {
      setZeroFinalConfirmOpen(true)
      return
    }

    if (!bill && mode === 'cash' && chosenFinal > 0) {
      setCashConfirmOpen(true)
      return
    }

    submitBill()
  }

  const confirmCashAndSubmit = () => {
    setCashConfirmOpen(false)
    submitBill()
  }

  const confirmZeroFinalAndSubmit = () => {
    setZeroFinalConfirmOpen(false)
    submitBill()
  }

  // ✅ shared sx: removes number spinners (we'll apply to amount fields only)
  const noSpinnerSx = {
    '& input::-webkit-outer-spin-button, & input::-webkit-inner-spin-button': {
      WebkitAppearance: 'none',
      margin: 0,
    },
    '& input[type=number]': {
      MozAppearance: 'textfield',
    },
  } as const

  return (
    <Stack gap={2}>
      {bill ? (
        <Stack direction="row" alignItems="center" gap={2} flexWrap="wrap">
          <Button onClick={onBack} disabled={mBill.isPending}>Back</Button>
          <Typography variant="h5" sx={{ flex: 1 }}>Edit Bill #{bill.bill_number || bill.id}</Typography>
          <BillSupplyPrintButton bill={bill} label="Print Saved Bill" size="medium" disabled={mBill.isPending} />
        </Stack>
      ) : <Typography variant="h5">Billing</Typography>}

      {lastCreatedBill ? (
        <Paper sx={{ p: 1.5, border: '1px solid', borderColor: 'success.light', bgcolor: 'rgba(46, 125, 50, 0.06)' }}>
          <Stack direction={{ xs: 'column', sm: 'row' }} alignItems={{ xs: 'stretch', sm: 'center' }} justifyContent="space-between" gap={1.5}>
            <Stack spacing={0.25}>
              <Typography variant="subtitle2" sx={{ fontWeight: 800 }}>
                Bill #{lastCreatedBill.bill_number || lastCreatedBill.id} created
              </Typography>
              <Typography variant="body2" color="text.secondary">
                Total Rs {money(lastCreatedBill.total_amount)} | {String(lastCreatedBill.payment_status || 'PAID')}
              </Typography>
            </Stack>
            <BillSupplyPrintButton bill={lastCreatedBill} label="Print Bill" size="medium" />
          </Stack>
        </Paper>
      ) : null}

      <Paper sx={{ p: 2 }}>
        <Stack gap={1.5}>
          <Stack direction={{ xs: 'column', md: 'row' }} gap={1.5} alignItems={{ md: 'flex-start' }}>
            <Autocomplete
              size="small"
              options={customerOptionsWithSelected}
              value={selectedCustomer}
              onChange={(_e, val) => setSelectedCustomer(val)}
              onInputChange={(_e, val, reason) => {
                if (reason === 'input') setCustomerQ(val || '')
                if (reason === 'clear' || reason === 'reset') setCustomerQ('')
              }}
              getOptionLabel={(option: any) => option?.name || ''}
              isOptionEqualToValue={(a: any, b: any) => Number(a?.id) === Number(b?.id)}
              filterOptions={(options) => options}
              noOptionsText="No customers found"
              sx={{
                minWidth: 320,
                flex: 1,
                '& .MuiOutlinedInput-root': {
                  borderRadius: 2,
                  bgcolor: 'grey.50',
                },
              }}
              renderOption={(props, option: any) => (
                <li {...props} key={`cust-opt-${option.id}`}>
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
                    selectedCustomer
                      ? [selectedCustomer.phone, selectedCustomer.address_line].filter(Boolean).join(' | ')
                      : 'Select customer for this bill'
                  }
                  FormHelperTextProps={{
                    sx: { color: 'text.secondary', fontSize: '0.74rem', ml: 0.25, mt: 0.25 },
                  }}
                />
              )}
            />
            <Button
              variant="outlined"
              onClick={() => setAddCustomerOpen(true)}
              sx={{ minWidth: { xs: '100%', md: 148 }, height: 40 }}
            >
              Add Customer
            </Button>
          </Stack>
        </Stack>
      </Paper>

      <Paper sx={{ p: 2 }}>
        <Stack direction={{ xs: 'column', sm: 'row' }} justifyContent="space-between" gap={1.5} sx={{ mb: 1.5 }}>
          <Button startIcon={<AddIcon />} variant="contained" onClick={() => setPickerOpen(true)}>
            Add Item
          </Button>
          <TextField
            size="small"
            label="Bill Date"
            type="date"
            value={billDateTime}
            onChange={(e) => setBillDateTime(e.target.value)}
            sx={{ width: { xs: '100%', sm: 220 } }}
            InputLabelProps={{ shrink: true }}
          />
        </Stack>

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
              {rows.map((r, i) => {
                const selectedOptionRaw = rowSelectedOption(r)
                const selectedOption = selectedOptionRaw
                  ? {
                      ...selectedOptionRaw,
                      _availableStock: availableStockForOption(selectedOptionRaw, i),
                    }
                  : null
                const activeOptions = activeGridSearchRow === i
                  ? inventoryItemsSorted
                      .map((item: any) => ({
                        ...item,
                        _availableStock: availableStockForOption(item, i),
                      }))
                      .filter((item: any) => Number(item._availableStock) > 0)
                  : []
                const rowOptions = selectedOption
                  ? [
                      selectedOption,
                      ...activeOptions.filter((it: any) => Number(it.id) !== Number(selectedOption.id)),
                    ]
                  : activeOptions
                return (
                <tr key={i}>
                  <td>
                    <Stack direction="row" gap={1} alignItems="flex-start">
                      <TextField
                        select
                        size="small"
                        label="Category"
                        value={r.category_filter_id ?? r.category_id ?? ''}
                        onChange={(e) => {
                          const nextCategoryId = e.target.value ? Number(e.target.value) : null
                          const clearsSelectedItem = (
                            nextCategoryId != null &&
                            r.category_id != null &&
                            Number(r.category_id) !== Number(nextCategoryId)
                          )
                          setRows((prev) => normalizeRows(prev.map((row, idx) => {
                            if (idx !== i) return row
                            if (
                              nextCategoryId != null &&
                              row.category_id != null &&
                              Number(row.category_id) !== Number(nextCategoryId)
                            ) {
                              return { ...emptyRow(), category_filter_id: nextCategoryId }
                            }
                            return { ...row, category_filter_id: nextCategoryId }
                          })))
                          if (clearsSelectedItem) {
                            setStockError(i)
                            clearRowDrafts(i)
                          }
                          setActiveGridSearchRow(i)
                          setGridSearch('')
                          setDebouncedGridSearch('')
                        }}
                        sx={{ minWidth: 145, ...GRID_INPUT_SX }}
                      >
                        <MenuItem value="">All</MenuItem>
                        {productCategories.map((category) => (
                          <MenuItem key={category.id} value={String(category.id)}>
                            {category.name}
                          </MenuItem>
                        ))}
                      </TextField>
                    <Autocomplete
                      size="small"
                      options={rowOptions}
                      loading={activeGridSearchRow === i && canSearchGridItems && isFetchingGridItems && activeOptions.length === 0}
                      value={
                        rowOptions.find((it: any) => Number(it.id) === Number(r.item_id)) ||
                        selectedOption
                      }
                      getOptionLabel={(it: any) => `${it?.name || ''}`}
                      isOptionEqualToValue={(a: any, b: any) => Number(a?.id) === Number(b?.id)}
                      getOptionDisabled={(option: any) =>
                        Number(option?._availableStock ?? option?.stock ?? 0) <= 0
                      }
                      filterOptions={(options) => options}
                      onOpen={() => setActiveGridSearchRow(i)}
                      onInputChange={(_e, val, reason) => {
                        if (reason === 'clear' || reason === 'reset') {
                          setGridSearch('')
                          setDebouncedGridSearch('')
                          return
                        }
                        if (reason === 'input') {
                          setActiveGridSearchRow(i)
                          setGridSearch(val || '')
                        }
                      }}
                      onChange={(_e, val) => {
                        selectItemAtRow(i, val)
                        setActiveGridSearchRow(null)
                        setGridSearch('')
                        setDebouncedGridSearch('')
                      }}
                      onClose={() => {
                        setActiveGridSearchRow((prev) => (prev === i ? null : prev))
                        setGridSearch('')
                        setDebouncedGridSearch('')
                      }}
                      noOptionsText={activeGridSearchRow === i && canSearchGridItems ? 'No products found' : PRODUCT_SEARCH_PROMPT}
                      ListboxProps={{ style: { maxHeight: 300 } }}
                      renderOption={(props, option: any) => (
                        <li
                          {...props}
                          key={`inv-opt-${option.id}`}
                          style={{
                            ...(props as any).style,
                            backgroundColor:
                              Number(option?._availableStock ?? option?.stock ?? 0) <= 0
                                ? 'rgba(244, 67, 54, 0.12)'
                                : undefined,
                          }}
                        >
                          <Box sx={{ py: 0.5, width: '100%', display: 'flex', alignItems: 'center', gap: 1.5 }}>
                            <Stack sx={{ minWidth: 0, flex: 1 }}>
                              <Typography variant="body2" sx={{ fontWeight: 600 }}>
                                {option.name}
                                {option.brand ? ` (${option.brand})` : ''}
                                {itemKindLabel(option) ? ` - ${itemKindLabel(option)}` : ''}
                              </Typography>
                              <Typography variant="caption" color="text.secondary">
                                #{option.id} | {option.category_name ? `${option.category_name} | ` : ''}{option.brand ? `${option.brand} | ` : ''}MRP ₹{Number(option.mrp || 0).toFixed(2)} | Stock {itemStockText({
                                  ...option,
                                  stock: option?._availableStock ?? option?.stock,
                                })} | Exp {formatExpiry(option.expiry_date)}
                              </Typography>
                            </Stack>
                            {canOpenForLoose(option) ? (
                              <Button
                                type="button"
                                size="small"
                                variant="outlined"
                                disabled={mOpenParentPacks.isPending}
                                onPointerDown={(e) => {
                                  e.stopPropagation()
                                }}
                                onMouseDown={(e) => {
                                  e.preventDefault()
                                  e.stopPropagation()
                                }}
                                onClick={(e) => {
                                  e.preventDefault()
                                  e.stopPropagation()
                                  setOpenLooseDraft({ item: option, rowIndex: i })
                                  setOpenLooseQty('1')
                                }}
                                sx={{ flexShrink: 0, whiteSpace: 'nowrap' }}
                              >
                                {mOpenParentPacks.isPending ? 'Opening...' : `Open ${itemUnitLabel(option)}`}
                              </Button>
                            ) : null}
                          </Box>
                        </li>
                      )}
                      sx={{ ...GRID_INPUT_SX, minWidth: 210, flex: 1 }}
                      renderInput={(params) => (
                        <TextField
                          {...params}
                          size="small"
                          label="Pick Product"
                          placeholder="Type to search..."
                          sx={GRID_INPUT_SX}
                          helperText={
                            Number(r.item_id) > 0
                              ? [
                                  String(r.brand || '').trim(),
                                  `${itemKindLabel(r) ? `${itemKindLabel(r)} ` : ''}available: ${itemStockText({
                                    ...r,
                                    stock: Math.max(0, Number(r.stock || 0) - Number(reservedStockByBatch[stockReservationKey(r)] || 0)),
                                  })}`,
                                ].filter(Boolean).join(' | ')
                              : ''
                          }
                          FormHelperTextProps={{
                            sx: {
                              color: 'text.secondary',
                              fontSize: '0.72rem',
                              lineHeight: 1.1,
                              ml: 0.5,
                              mt: 0.25,
                            },
                          }}
                        />
                      )}
                    />
                    </Stack>
                  </td>
                  <td>{r.mrp}</td>
                  <td>{formatExpiry(r.expiry_date)}</td>
                  <td style={{ textAlign: 'center' }}>
                    <Tooltip
                      title={stockErrorByRow[i] || ''}
                      placement="top"
                      arrow
                      disableHoverListener={!stockErrorByRow[i]}
                    >
                      <span>
                        <TextField
                          size="small"
                          type="number"
                          value={Number(r.item_id) > 0 ? r.quantity : ''}
                          onChange={(e) => setQty(i, Number(e.target.value))}
                          onBlur={() => normalizeQtyOnBlur(i)}
                          onWheel={blurOnWheel}
                          onFocus={(e) => e.target.select()}
                          inputRef={(el) => {
                            qtyInputRefs.current[i] = el
                          }}
                          error={Boolean(stockErrorByRow[i])}
                          inputProps={{ min: 0, max: 9999, step: 1, inputMode: 'numeric' }}
                          sx={{ width: 72, ...GRID_INPUT_SX, ...noSpinnerSx }}
                          disabled={Number(r.item_id) <= 0}
                        />
                      </span>
                    </Tooltip>
                  </td>
                  <td style={{ textAlign: 'center' }}>
                    <TextField
                      size="small"
                      type="text"
                      value={
                        Object.prototype.hasOwnProperty.call(discountDraftByRow, i)
                          ? discountDraftByRow[i]
                          : String(Number(r.item_discount_percent || 0).toFixed(2))
                      }
                      onChange={(e) => handleRowDiscountChange(i, e.target.value)}
                      onBlur={(e) => commitRowDiscount(i, e.currentTarget.value)}
                      onWheel={blurOnWheel}
                      onFocus={(e) => e.target.select()}
                      sx={{ width: 96, ...GRID_INPUT_SX, ...noSpinnerSx }}
                      inputProps={{ inputMode: 'decimal', pattern: '[0-9]*[.,]?[0-9]*' }}
                      disabled={Number(r.item_id) <= 0}
                    />
                  </td>
                  <td style={{ textAlign: 'center' }}>
                    <TextField
                      size="small"
                      type="text"
                      value={
                        Object.prototype.hasOwnProperty.call(priceDraftByRow, i)
                          ? priceDraftByRow[i]
                          : String(Number(r.custom_unit_price || 0).toFixed(2))
                      }
                      onChange={(e) => handleCustomPriceChange(i, e.target.value)}
                      onBlur={(e) => commitCustomPrice(i, e.currentTarget.value)}
                      onWheel={blurOnWheel}
                      onFocus={(e) => e.target.select()}
                      sx={{ width: 108, ...GRID_INPUT_SX, ...noSpinnerSx }}
                      inputProps={{ inputMode: 'decimal', pattern: '[0-9]*[.,]?[0-9]*' }}
                      disabled={Number(r.item_id) <= 0}
                    />
                  </td>
                  <td>{money(editLineTotal(r))}</td>
                  <td>
                    <IconButton color="error" onClick={() => removeRow(i)}>
                      <DeleteIcon />
                    </IconButton>
                  </td>
                </tr>
                )
              })}

              {filledRowCount === 0 && (
                <tr>
                  <td colSpan={8}>
                    <Box p={2} color="text.secondary">
                      No items in cart. Click "Add Item" to start filling rows.
                    </Box>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </Box>
      </Paper>

      <Paper sx={{ p: 2 }}>
        <Stack
          direction={{ xs: 'column', md: 'row' }}
          gap={2}
          alignItems={{ md: 'flex-start' }}
          justifyContent="space-between"
        >
          <Stack gap={1.25} sx={{ flex: 1, minWidth: 0 }}>
            <Stack direction={{ xs: 'column', sm: 'row' }} gap={2} flexWrap="wrap" useFlexGap>
              <TextField
                select
                label="Payment Mode"
                value={mode}
                onChange={(e) => {
                  const v = e.target.value as any
                  setMode(v)
                  setPaymentAutoFilledOnce(false)
                  setPaymentManuallyEdited(false)
                  if (v === 'credit') {
                    setCash('')
                    setOnline('')
                  } else if (v === 'cash') {
                    setCash(chosenFinal || '')
                    setOnline('')
                  } else if (v === 'online') {
                    setCash('')
                    setOnline(chosenFinal || '')
                  } else {
                    const first = round2(chosenFinal / 2)
                    setCash(first || '')
                    setOnline(round2(chosenFinal - first) || '')
                  }
                }}
                sx={{ width: 170 }}
              >
                <MenuItem value="cash">Cash</MenuItem>
                <MenuItem value="online">Online</MenuItem>
                <MenuItem value="split">Split</MenuItem>
                <MenuItem value="credit">Credit</MenuItem>
              </TextField>

              {mode === 'split' && (
                <TextField
                  select
                  label="Split Combination"
                  value={splitCombination}
                  onChange={(e) => {
                    const v = e.target.value as 'cash-online' | 'cash-credit' | 'online-credit' | 'cash-online-credit'
                    setSplitCombination(v)
                    setPaymentAutoFilledOnce(false)
                    setPaymentManuallyEdited(false)
                    if (v === 'cash-online') {
                      const first = round2(chosenFinal / 2)
                      setCash(first || '')
                      setOnline(round2(chosenFinal - first) || '')
                    } else if (v === 'cash-credit') {
                      setCash(round2(chosenFinal / 2) || '')
                      setOnline('')
                    } else if (v === 'online-credit') {
                      setCash('')
                      setOnline(round2(chosenFinal / 2) || '')
                    } else {
                      const third = round2(chosenFinal / 3)
                      setCash(third || '')
                      setOnline(third || '')
                    }
                  }}
                  sx={{ width: 230 }}
                >
                  <MenuItem value="cash-online">Cash + Online</MenuItem>
                  <MenuItem value="cash-credit">Cash + Credit</MenuItem>
                  <MenuItem value="online-credit">Online + Credit</MenuItem>
                  <MenuItem value="cash-online-credit">Cash + Online + Credit</MenuItem>
                </TextField>
              )}
            </Stack>

            <Stack direction={{ xs: 'column', sm: 'row' }} gap={2} flexWrap="wrap" useFlexGap>
              {(mode === 'cash' ||
                (mode === 'split' && splitCombination !== 'online-credit')) && (
                <TextField
                  label="Cash Amount"
                  type="text"
                  value={cash === '' ? '' : String(cash)}
                  onChange={(e) => {
                    setPaymentManuallyEdited(true)
                    handleCashAmountChange(e.target.value)
                  }}
                  onFocus={() => handleAmountFocus('cash')}
                  onBlur={commitPaymentAmountBlur}
                  onWheel={blurOnWheel}
                  sx={{ width: 170, ...noSpinnerSx }}
                  inputProps={{ inputMode: 'decimal', pattern: '[0-9]*[.,]?[0-9]*' }}
                />
              )}

              {(mode === 'online' ||
                (mode === 'split' && splitCombination !== 'cash-credit')) && (
                <TextField
                  label="Online Amount"
                  type="text"
                  value={online === '' ? '' : String(online)}
                  onChange={(e) => {
                    setPaymentManuallyEdited(true)
                    handleOnlineAmountChange(e.target.value)
                  }}
                  onFocus={() => handleAmountFocus('online')}
                  onBlur={commitPaymentAmountBlur}
                  onWheel={blurOnWheel}
                  sx={{ width: 170, ...noSpinnerSx }}
                  inputProps={{ inputMode: 'decimal', pattern: '[0-9]*[.,]?[0-9]*' }}
                />
              )}

              {mode === 'split' && (splitCombination === 'cash-credit' || splitCombination === 'online-credit' || splitCombination === 'cash-online-credit') && (
                <TextField
                  label="Credit Amount"
                  type="text"
                  value={Math.max(0, splitCreditAmount).toFixed(2)}
                  sx={{ width: 170, ...noSpinnerSx }}
                  inputProps={{ inputMode: 'decimal' }}
                  disabled
                />
              )}
              {(mode === 'cash' || mode === 'online') && partialCreditAmount > 0 ? (
                <TextField
                  label="Credit Amount"
                  type="text"
                  value={partialCreditAmount.toFixed(2)}
                  sx={{ width: 170, ...noSpinnerSx }}
                  inputProps={{ inputMode: 'decimal' }}
                  disabled
                />
              ) : null}
            </Stack>
          </Stack>

          <Divider flexItem orientation="vertical" sx={{ display: { xs: 'none', md: 'block' } }} />

          <Stack
            gap={0.5}
            alignItems={{ md: 'flex-end' }}
            sx={{ minWidth: { xs: '100%', md: 280 }, flexShrink: 0 }}
          >
            <Typography variant="body2" color="text.secondary">
              Subtotal: ₹{totals.subtotal.toFixed(2)}
            </Typography>
            <Typography variant="body2" color="text.secondary">
              Discount: ₹{totals.discount.toFixed(2)}
            </Typography>
            <Typography variant="body2" color="text.secondary">
              Tax: ₹{totals.tax.toFixed(2)}
            </Typography>
            <Typography variant="h6">Computed Total: ₹{totals.total.toFixed(2)}</Typography>
            <Typography variant="body2" color="text.secondary">
              Final From Item Prices: ₹{finalByRows.toFixed(2)}
            </Typography>
            <Typography variant="body2" color="text.secondary">
              Total From MRP: ₹{totals.subtotal.toFixed(2)}
            </Typography>
            <Stack gap={0.5} alignItems={{ xs: 'flex-start', sm: 'flex-end' }} sx={{ mt: 1 }}>
              <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} alignItems="center" justifyContent="flex-end">
              <Stack sx={{ width: { xs: '100%', sm: 220 } }} spacing={1.5}>
                <TextField
                  size="small"
                  label="Tax %"
                  type="text"
                  value={String(tax)}
                  onChange={(e) => setTax(Number(parseNumText(e.target.value) || 0))}
                  onWheel={blurOnWheel}
                  sx={{ width: { xs: 110, sm: 90 }, alignSelf: 'flex-start', ...noSpinnerSx }}
                  inputProps={{ inputMode: 'decimal', pattern: '[0-9]*[.,]?[0-9]*' }}
                />
                <TextField
                  label="Final Amount (you charge)"
                    type="text"
                    value={String(finalAmount)}
                    onChange={(e) => {
                      if (e.target.value.trim() === '') {
                        const computed = round2(finalByRows)
                        setFinalAmount(computed)
                        setFinalManuallyEdited(false)
                        syncPaymentFieldsFromFinal(computed)
                        setPaymentManuallyEdited(false)
                        return
                      }
                      const v = parseNumText(e.target.value)
                      const next = Number(v || 0)
                      setFinalAmount(next)
                      if (next <= 0) {
                        setCash('')
                        setOnline('')
                      }
                      setFinalManuallyEdited(true)
                    }}
                    onBlur={(e) => commitFinalAmountBlur(e.currentTarget.value)}
                    onWheel={blurOnWheel}
                    sx={{ ...noSpinnerSx }}
                    inputProps={{ inputMode: 'decimal', pattern: '[0-9]*[.,]?[0-9]*' }}
                  />
                </Stack>
                <Button
                  size="small"
                  onClick={() => {
                    const target = roundNearest10(grossFinal)
                    setFinalAmount(target)
                    setFinalManuallyEdited(true)
                    syncPaymentFieldsFromFinal(target)
                    applyFinalAmountToRows(target)
                  }}
                >
                  Round ±10
                </Button>
                <Button
                  size="small"
                  onClick={() => {
                    const target = roundDown10(grossFinal)
                    setFinalAmount(target)
                    setFinalManuallyEdited(true)
                    syncPaymentFieldsFromFinal(target)
                    applyFinalAmountToRows(target)
                  }}
                >
                  Round -10
                </Button>
                <Button
                  size="small"
                  onClick={() => {
                    const target = roundUp10(grossFinal)
                    setFinalAmount(target)
                    setFinalManuallyEdited(true)
                    syncPaymentFieldsFromFinal(target)
                    applyFinalAmountToRows(target)
                  }}
                >
                  Round +10
                </Button>
              </Stack>
            </Stack>
            <Typography variant="caption" color="text.secondary">
              Discount Given: +{effectiveDiscountPercent.toFixed(2)}%
            </Typography>
          </Stack>
        </Stack>

        <Box mt={2}>
          <TextField
            fullWidth
            multiline
            minRows={2}
            label={mode === 'credit' ? 'Notes (Required for Credit)' : 'Notes'}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            required={mode === 'credit'}
            error={mode === 'credit' && effectiveNotes.trim().length === 0}
            helperText={
              mode === 'credit'
                ? effectiveNotes.trim().length === 0
                  ? 'Please enter customer name / phone / credit details'
                  : 'Credit notes saved in bill'
                : ''
            }
          />
        </Box>

        {returned > 0 && <Alert severity="info">Credit returns ₹{money(returned)} · Amount due ₹{money(chosenFinal)}</Alert>}
        <Box mt={2} textAlign="right">
          <Button
            variant="contained"
            disabled={mBill.isPending}
            onClick={handleCreateBill}
          >
            {bill ? 'Save Changes' : 'Create Bill'}
          </Button>
        </Box>
      </Paper>

      {bill && (
        <Paper sx={{ p: 2 }}>
          <Typography variant="subtitle1">Bill Payments · Paid ₹{money(bill.paid_amount)} of ₹{money(bill.total_amount)}</Typography>
          <BillPaymentsPanel hidePrint bill={bill} onBillUpdated={(updated) => {
            queryClient.setQueryData(['billing-edit', bill.id], updated)
            void invalidateFinancialQueries(queryClient)
          }} />
        </Paper>
      )}

      <Dialog
        open={oldBillPasswordOpen}
        onClose={() => !mBill.isPending && setOldBillPasswordOpen(false)}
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
          <Button onClick={() => setOldBillPasswordOpen(false)} disabled={mBill.isPending}>Cancel</Button>
          <Button variant="contained" color="warning" onClick={confirmOldBillEdit} disabled={mBill.isPending}>
            Edit Old Bill
          </Button>
        </DialogActions>
      </Dialog>

      <ItemPicker
        stockAdjustmentsByItemId={draft?.original}
        open={pickerOpen}
        onClose={() => setPickerOpen(false)}
        onPick={(item) => addRow({
          ...item,
          // The picker already deducted the cart. addRow checks the full batch.
          stock: Number(item.stock) + (reservedStockByBatch[stockReservationKey(item)] || 0),
        })}
        reservedByItemId={reservedStockByBatch}
      />

      <Dialog open={Boolean(openLooseDraft)} onClose={() => setOpenLooseDraft(null)} maxWidth="xs" fullWidth>
        <DialogTitle>Open {openLooseDraft ? itemUnitLabel(openLooseDraft.item) || 'Parent Unit' : 'Parent Unit'}</DialogTitle>
        <DialogContent>
          <Box sx={{ pt: 1 }}>
            <TextField
              autoFocus
              fullWidth
              label={`How many ${openLooseDraft ? itemUnitLabel(openLooseDraft.item) || 'parent units' : 'parent units'}?`}
              type="number"
              value={openLooseQty}
              onChange={(e) => setOpenLooseQty(e.target.value)}
              inputProps={{ min: 1, max: Number(openLooseDraft?.item?.stock || 0), step: 1 }}
              helperText={
                openLooseDraft
                  ? `Available ${itemUnitLabel(openLooseDraft.item) || 'unit(s)'}: ${Number(openLooseDraft.item?.stock || 0)}`
                  : ''
              }
            />
          </Box>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setOpenLooseDraft(null)}>Cancel</Button>
          <Button variant="contained" onClick={submitOpenLooseDraft} disabled={mOpenParentPacks.isPending}>
            {mOpenParentPacks.isPending ? 'Opening...' : 'Open'}
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog open={addCustomerOpen} onClose={() => setAddCustomerOpen(false)} maxWidth="sm" fullWidth>
        <DialogTitle>Add Customer</DialogTitle>
        <DialogContent dividers>
          <Stack gap={2} mt={1}>
            <TextField
              label="Name"
              value={newCustomerName}
              onChange={(e) => setNewCustomerName(e.target.value)}
              required
              fullWidth
            />
            <TextField
              label="Phone (optional)"
              value={newCustomerPhone}
              onChange={(e) => handleNewCustomerPhoneChange(e.target.value)}
              type="tel"
              inputProps={{ maxLength: 10, inputMode: 'numeric' }}
              helperText="Up to 10 digits"
              fullWidth
            />
            <TextField
              label="Address (optional)"
              value={newCustomerAddress}
              onChange={(e) => setNewCustomerAddress(e.target.value)}
              fullWidth
            />
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setAddCustomerOpen(false)}>Cancel</Button>
          <Button
            variant="contained"
            disabled={mAddCustomer.isPending}
            onClick={() => {
              const nm = newCustomerName.trim()
              if (!nm) {
                toast.push('Customer name is required.', 'warning')
                return
              }
              mAddCustomer.mutate({
                name: nm,
                phone: newCustomerPhone.trim() || undefined,
                address_line: newCustomerAddress.trim() || undefined,
              })
            }}
          >
            Save
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog open={zeroFinalConfirmOpen} onClose={() => setZeroFinalConfirmOpen(false)} maxWidth="xs" fullWidth>
        <DialogTitle>Confirm Zero-Amount Bill</DialogTitle>
        <DialogContent dividers>
          <Alert severity="warning">
            The final amount is ₹0.00. The bill will be saved with a zero total.
          </Alert>
          <Typography sx={{ mt: 2 }}>Do you want to continue?</Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setZeroFinalConfirmOpen(false)}>Go Back</Button>
          <Button variant="contained" color="warning" onClick={confirmZeroFinalAndSubmit} disabled={mBill.isPending}>
            Save Zero Bill
          </Button>
        </DialogActions>
      </Dialog>

      {/* Beautiful CASH confirmation dialog */}
      <Dialog
        open={cashConfirmOpen}
        onClose={() => setCashConfirmOpen(false)}
        maxWidth="xs"
        fullWidth
        PaperProps={{
          sx: {
            borderRadius: 3,
            p: 0.5,
          },
        }}
      >
        <DialogTitle sx={{ pb: 1 }}>
          <Stack direction="row" alignItems="center" justifyContent="space-between" gap={1}>
            <Stack direction="row" alignItems="center" gap={1}>
              <WarningAmberIcon color="warning" />
              <Typography variant="h6" sx={{ lineHeight: 1.2 }}>
                Confirm Cash Payment
              </Typography>
            </Stack>
            <Chip
              icon={<PaymentsIcon />}
              label={`₹${money(cash || chosenFinal)}`}
              variant="outlined"
              sx={{ fontWeight: 700 }}
            />
          </Stack>
        </DialogTitle>

        <DialogContent sx={{ pt: 0 }}>
          <Alert severity="warning" sx={{ borderRadius: 2 }}>
            Payment mode is set to <b>CASH</b>. This is a common mistake.
            <br />
            If this bill should be <b>Online</b> or <b>Credit</b>, press <b>Change Mode</b>.
          </Alert>

          <Stack mt={2} spacing={1}>
            <Typography variant="body2" color="text.secondary">
              Cash received
            </Typography>
            <Typography variant="h5" sx={{ fontWeight: 800 }}>
              ₹{money(cash || chosenFinal)}
            </Typography>
            {round2(Number(cash || 0)) < chosenFinal ? (
              <Typography variant="body2" color="text.secondary">
                Balance will stay as credit: <b>₹{money(chosenFinal - Number(cash || 0))}</b>
              </Typography>
            ) : null}
          </Stack>
        </DialogContent>

        <DialogActions sx={{ px: 2, pb: 2, pt: 1 }}>
          <Button variant="outlined" onClick={() => setCashConfirmOpen(false)} sx={{ borderRadius: 2 }}>
            Change Mode
          </Button>
          <Button
            variant="contained"
            onClick={confirmCashAndSubmit}
            sx={{ borderRadius: 2, fontWeight: 700 }}
            disabled={mBill.isPending}
          >
            Confirm & Create
          </Button>
        </DialogActions>
      </Dialog>
    </Stack>
  )
}
