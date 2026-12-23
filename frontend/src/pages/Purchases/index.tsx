import { requestError } from '../../lib/requestError'
import type { RequestError } from '../../lib/requestError'
import { toYMD } from '../../lib/date'
import { useEffect, useMemo, useState, type Dispatch, type SetStateAction } from 'react'
import {
  Autocomplete,
  Box,
  Button,
  Checkbox,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  FormControlLabel,
  Grid,
  Link,
  MenuItem,
  Paper,
  Stack,
  TextField,
  Typography,
} from '@mui/material'
import AddIcon from '@mui/icons-material/Add'
import DeleteIcon from '@mui/icons-material/Delete'
import Inventory2OutlinedIcon from '@mui/icons-material/Inventory2Outlined'
import PaymentsIcon from '@mui/icons-material/Payments'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { createParty, fetchParties } from '../../services/parties'
import { listIncomingStockEntries, type IncomingStockEntry } from '../../services/inventory'
import { createBrand, createCategory, fetchAllProducts, fetchBrands, fetchCategories, fetchProducts } from '../../services/products'
import {
  addPurchasePayment,
  cancelPurchase,
  createFreeStock,
  createPurchase,
  deletePurchasePayment,
  fetchPurchase,
  fetchPurchaseHistory,
  fetchPurchases,
  fetchSupplierLedger,
  replacePurchaseItems,
  restorePurchasePayment,
  fetchSupplierLedgerSummary,
  updatePurchasePayment,
  updatePurchase,
  type PurchaseBankMode,
} from '../../services/purchases'
import type { AuditLog, Category, Party, Product, Purchase, PurchaseItemPayload, PurchasePayment, PurchasePaymentPayload } from '../../lib/types'
import { PRODUCT_SEARCH_MIN_CHARS, PRODUCT_SEARCH_PROMPT } from '../../lib/constants'
import { findSimilarNewProductCandidate, similarProductWarningMessage } from '../../lib/productSimilarity'
import { useToast } from '../../components/ui/Toaster'

type DraftItem = Omit<PurchaseItemPayload, 'rounding_adjustment'> & {
  rounding_adjustment?: number | string
  key: string
  batch_group_key?: string
  existing_stock_movement_id?: number
}
type DraftPayment = PurchasePaymentPayload & { key: string; paid_at: string; is_deleted?: boolean }

const EXISTING_INVENTORY_FROM_DATE = '2026-04-01'
const bankModeOptions: Array<{ value: PurchaseBankMode; label: string }> = [
  { value: 'UPI', label: 'UPI' },
  { value: 'NEFT', label: 'NEFT' },
  { value: 'RTGS', label: 'RTGS' },
  { value: 'IMPS', label: 'IMPS' },
]

function makeEmptyItem(): DraftItem {
  return {
    key: Math.random().toString(36).slice(2),
    product_name: '',
    alias: '',
    brand: '',
    category_id: undefined,
    expiry_date: '',
    rack_number: 0,
    sealed_qty: 1,
    free_qty: 0,
    cost_price: 0,
    mrp: 0,
    gst_percent: 0,
    discount_percent: 0,
    additional_discount_percent: 0,
    scheme_discount_percent: 0,
    other_discount_percent: 0,
    discount_note: '',
    discount_amount: 0,
    rounding_adjustment: 0,
    loose_sale_enabled: false,
    parent_unit_name: '',
    child_unit_name: '',
    conversion_qty: undefined,
  }
}

function makeFreeStockItem(): DraftItem {
  return {
    ...makeEmptyItem(),
    sealed_qty: 0,
    free_qty: 1,
    cost_price: 0,
    discount_amount: 0,
    rounding_adjustment: 0,
  }
}

function cloneItemForNewExpiry(item: DraftItem, copyPrices: boolean): DraftItem {
  return {
    ...item,
    key: Math.random().toString(36).slice(2),
    batch_group_key: item.batch_group_key || item.key,
    purchase_item_id: undefined,
    existing_inventory_item_id: undefined,
    existing_stock_movement_id: undefined,
    expiry_date: '',
    sealed_qty: Math.max(1, Number(item.sealed_qty || 0)),
    free_qty: Number(item.free_qty || 0),
    cost_price: copyPrices ? Number(item.cost_price || 0) : 0,
    mrp: copyPrices ? Number(item.mrp || 0) : 0,
    gst_percent: copyPrices ? Number(item.gst_percent || 0) : 0,
    discount_percent: copyPrices ? Number(item.discount_percent || 0) : 0,
    additional_discount_percent: copyPrices ? Number(item.additional_discount_percent || 0) : 0,
    scheme_discount_percent: copyPrices ? Number(item.scheme_discount_percent || 0) : 0,
    other_discount_percent: copyPrices ? Number(item.other_discount_percent || 0) : 0,
    discount_note: copyPrices ? String(item.discount_note || '') : '',
    discount_amount: 0,
    rounding_adjustment: copyPrices ? safeNumber(item.rounding_adjustment) : 0,
  }
}

function round2(n: number) {
  return Number(Number(n || 0).toFixed(2))
}

function safeNumber(value: unknown) {
  const numeric = Number(value)
  return Number.isFinite(numeric) ? numeric : 0
}

function money(n: number) {
  return round2(n).toFixed(2)
}

function paymentModeLabel(mode?: string | null) {
  const raw = String(mode || '').toLowerCase()
  if (raw === 'online') return 'Online'
  if (raw === 'split') return 'Split'
  if (raw === 'writeoff') return 'Write-off'
  if (raw === 'supplier_credit') return 'Supplier Credit'
  return 'Cash'
}

function bankModeLabel(mode?: string | null) {
  return bankModeOptions.find((option) => option.value === mode)?.label || 'UPI'
}

function lineGrossTotal(item: Pick<DraftItem, 'sealed_qty' | 'cost_price'>) {
  return Number(item.sealed_qty || 0) * Number(item.cost_price || 0)
}

function lineBaseTotal(item: Pick<DraftItem, 'sealed_qty' | 'cost_price' | 'discount_percent' | 'additional_discount_percent' | 'scheme_discount_percent' | 'other_discount_percent' | 'rounding_adjustment'>) {
  // Keep this cent-for-cent identical to the server. Each discount component is
  // rounded before the next one is calculated; rounding only the final result can
  // make the UI's chosen invoice total differ from the value that is persisted.
  const gross = round2(lineGrossTotal(item))
  const percentages = [
    item.discount_percent,
    item.additional_discount_percent,
    item.other_discount_percent,
    item.scheme_discount_percent,
  ].map((value) => Math.min(100, Math.max(0, Number(value || 0))))
  const net = percentages.reduce((remaining, percent) => {
    const component = round2(remaining * percent / 100)
    return round2(Math.max(0, remaining - component))
  }, gross)
  return round2(net + safeNumber(item.rounding_adjustment))
}

function lineGstAmount(item: Pick<DraftItem, 'sealed_qty' | 'cost_price' | 'discount_percent' | 'additional_discount_percent' | 'scheme_discount_percent' | 'other_discount_percent' | 'rounding_adjustment' | 'gst_percent'>) {
  return round2(Math.max(0, lineBaseTotal(item)) * Number(item.gst_percent || 0) / 100)
}

function invoiceGst(
  items: Array<Pick<DraftItem, 'sealed_qty' | 'cost_price' | 'discount_percent' | 'additional_discount_percent' | 'scheme_discount_percent' | 'other_discount_percent' | 'rounding_adjustment' | 'gst_percent'>>,
  discountAmount: number,
) {
  const subtotal = round2(items.reduce((sum, item) => round2(sum + lineBaseTotal(item)), 0))
  if (subtotal <= 0) return 0
  const taxableAfterHeaderDiscount = Math.max(0, round2(subtotal - round2(discountAmount)))
  const factor = taxableAfterHeaderDiscount / subtotal
  return round2(items.reduce(
    (sum, item) => round2(sum + round2(Math.max(0, lineBaseTotal(item)) * Number(item.gst_percent || 0) / 100)),
    0,
  ) * factor)
}

type PurchaseSnapshot = {
  purchase: {
    invoice_number: string
    invoice_date: string
    received_date: string
    subtotal_amount: number
    discount_amount: number
    gst_amount: number
    total_amount: number
    is_deleted: boolean
  }
  items: Array<{ product_name: string; sealed_qty: number; free_qty: number; gst_percent: number; line_total: number }>
}

function purchaseHistoryDetails(entry: AuditLog): { before?: PurchaseSnapshot; after?: PurchaseSnapshot } {
  try {
    return entry.details_json ? JSON.parse(entry.details_json) : {}
  } catch {
    return {}
  }
}

function purchaseSnapshotItems(snapshot?: PurchaseSnapshot) {
  if (!snapshot?.items.length) return 'No item lines'
  return snapshot.items.map((item) => `${item.product_name} ${item.sealed_qty}+${item.free_qty} free, GST ${money(item.gst_percent)}%`).join(', ')
}

function lineTotalQty(item: Pick<DraftItem, 'sealed_qty' | 'free_qty'>) {
  return Number(item.sealed_qty || 0) + Number(item.free_qty || 0)
}

function hasDraftItemContent(item: DraftItem) {
  return Boolean(
    item.product_name?.trim() ||
    item.brand?.trim() ||
    item.alias?.trim() ||
    item.expiry_date?.trim() ||
    item.product_id ||
    item.existing_inventory_item_id ||
    item.existing_stock_movement_id ||
    Number(item.mrp || 0) ||
    Number(item.cost_price || 0) ||
    Number(item.discount_percent || 0) ||
    Number(item.additional_discount_percent || 0) ||
    Number(item.scheme_discount_percent || 0) ||
    Number(item.other_discount_percent || 0) ||
    item.discount_note?.trim() ||
    safeNumber(item.rounding_adjustment),
  )
}

function purchaseItemFinanciallyMatchesDraft(item: DraftItem, purchase?: Purchase | null) {
  if (!purchase || !item.purchase_item_id) return false
  const saved = purchase.items.find((row) => Number(row.id) === Number(item.purchase_item_id))
  if (!saved) return false
  return Number(item.sealed_qty || 0) === Number(saved.sealed_qty || 0)
    && Number(item.free_qty || 0) === Number(saved.free_qty || 0)
    && round2(Number(item.cost_price || 0)) === round2(Number(saved.cost_price || 0))
    && round2(Number(item.mrp || 0)) === round2(Number(saved.mrp || 0))
    && round2(Number(item.gst_percent || 0)) === round2(Number(saved.gst_percent || 0))
    && round2(Number(item.discount_percent || 0)) === round2(Number(saved.discount_percent || 0))
    && round2(Number(item.additional_discount_percent || 0)) === round2(Number(saved.additional_discount_percent || 0))
    && round2(Number(item.other_discount_percent || 0)) === round2(Number(saved.other_discount_percent || 0))
    && round2(Number(item.scheme_discount_percent || 0)) === round2(Number(saved.scheme_discount_percent || 0))
    && round2(safeNumber(item.rounding_adjustment)) === round2(Number(saved.rounding_adjustment || 0))
}

function purchaseEditPreview(draftItems: DraftItem[], purchase?: Purchase | null) {
  const active = draftItems.filter(hasDraftItemContent)
  const bases = active.map((item) => {
    if (purchaseItemFinanciallyMatchesDraft(item, purchase)) {
      return round2(Number(purchase?.items.find((row) => Number(row.id) === Number(item.purchase_item_id))?.line_total || 0))
    }
    return lineBaseTotal(item)
  })
  const subtotal = bases.reduce((sum, amount) => round2(sum + amount), 0)
  const financialChanged = !purchase
    || active.length !== purchase.items.length
    || active.some((item) => !purchaseItemFinanciallyMatchesDraft(item, purchase))
  const discount = Number(purchase?.discount_amount || 0)
  let gst = Number(purchase?.gst_amount || 0)
  if (financialChanged && subtotal > 0) {
    const factor = Math.max(0, round2(subtotal - round2(discount))) / subtotal
    const rawGst = active.reduce(
      (sum, item, index) => round2(sum + round2(Math.max(0, bases[index]) * Number(item.gst_percent || 0) / 100)),
      0,
    )
    gst = round2(rawGst * factor)
  }
  const total = round2(subtotal - round2(discount) + round2(gst) + round2(Number(purchase?.rounding_adjustment || 0)))
  return { subtotal, gst, total, financialChanged }
}

function withSingleTrailingEmptyPurchaseRow(rows: DraftItem[]) {
  const populated = rows.filter(hasDraftItemContent)
  const existingTrailingEmpty = rows.length > 0 && !hasDraftItemContent(rows[rows.length - 1])
    ? rows[rows.length - 1]
    : null
  const trailingEmpty = existingTrailingEmpty || makeEmptyItem()
  const next = [...populated, trailingEmpty]
  const unchanged = next.length === rows.length && next.every((row, index) => row.key === rows[index]?.key)
  return unchanged ? rows : next
}

function fmtDate(value?: string | null) {
  const raw = String(value || '')
  if (!raw) return '-'
  try {
    return new Date(raw).toLocaleDateString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    })
  } catch {
    return raw.slice(0, 10)
  }
}

function movementReasonLabel(reason?: string | null) {
  const key = String(reason || '').toUpperCase()
  const labels: Record<string, string> = {
    INVENTORY_ADD: 'Inventory Add',
    OPENING: 'Opening',
    PURCHASE: 'Purchase',
    ADJUST: 'Stock Adjust',
    RETURN: 'Sales Return',
    EXCHANGE_IN: 'Exchange Return',
    PACK_OPEN_IN: 'Pack Open In',
  }
  return labels[key] || key || '-'
}

function incomingEntryLabel(entry: IncomingStockEntry) {
  const parts = [
    `#${entry.item_id}`,
    `Incoming ${fmtDate(entry.incoming_at)}`,
    `+${Number(entry.delta || 0)}`,
    entry.name,
    entry.brand || '',
    entry.expiry_date ? `Exp ${entry.expiry_date}` : '',
    `MRP ${money(entry.mrp)}`,
    `Current ${Number(entry.stock || 0)}`,
    movementReasonLabel(entry.reason),
  ].filter(Boolean)
  return parts.join(' | ')
}

function fmtDateTime(v?: string | null) {
  if (!v) return '-'
  try {
    return new Date(v).toLocaleString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    })
  } catch {
    return String(v)
  }
}

export default function PurchasesPage() {
  const navigate = useNavigate()
  const toast = useToast()
  const queryClient = useQueryClient()
  const [searchParams, setSearchParams] = useSearchParams()
  const today = toYMD(new Date())

  const [filterPartyId, setFilterPartyId] = useState<number | null>(null)
  const [filterFromDate, setFilterFromDate] = useState('')
  const [filterToDate, setFilterToDate] = useState('')

  const [addOpen, setAddOpen] = useState(false)
  const [freeStockOpen, setFreeStockOpen] = useState(false)
  const [partyId, setPartyId] = useState<number | null>(null)
  const [invoiceNumber, setInvoiceNumber] = useState('')
  const [invoiceDate, setInvoiceDate] = useState(today)
  const [receivedDate, setReceivedDate] = useState(today)
  const [notes, setNotes] = useState('')
  const [discountAmount, setDiscountAmount] = useState('0')
  const [roundingAdjustment, setRoundingAdjustment] = useState('0')
  const [items, setItems] = useState<DraftItem[]>([makeEmptyItem()])
  const [draftPayments, setDraftPayments] = useState<DraftPayment[]>([])
  const [draftSupplierCredit, setDraftSupplierCredit] = useState('0')
  const [editingDraftPaymentKey, setEditingDraftPaymentKey] = useState<string | null>(null)
  const [paymentContext, setPaymentContext] = useState<'saved' | 'draft'>('saved')
  const [expandedDraftLines, setExpandedDraftLines] = useState<Record<string, boolean>>({})
  const [supplierContextOpen, setSupplierContextOpen] = useState(false)
  const [purchaseExtrasOpen, setPurchaseExtrasOpen] = useState(false)
  const [copyExpiryPrices, setCopyExpiryPrices] = useState(true)
  const [freeStockPartyId, setFreeStockPartyId] = useState<number | null>(null)
  const [freeStockInvoiceNumber, setFreeStockInvoiceNumber] = useState('')
  const [freeStockDate, setFreeStockDate] = useState(today)
  const [freeStockNotes, setFreeStockNotes] = useState('')
  const [freeStockItems, setFreeStockItems] = useState<DraftItem[]>([makeFreeStockItem()])
  const [expandedFreeStockLines, setExpandedFreeStockLines] = useState<Record<string, boolean>>({})
  const [expandedEditLines, setExpandedEditLines] = useState<Record<string, boolean>>({})

  const [productSearch, setProductSearch] = useState('')
  const [productSearchCategoryId, setProductSearchCategoryId] = useState<number | null>(null)
  const [inventorySearch, setInventorySearch] = useState('')
  const [inventorySearchCategoryId, setInventorySearchCategoryId] = useState<number | null>(null)
  const [selectedPurchaseId, setSelectedPurchaseId] = useState<number | null>(null)
  const [purchaseHistoryOpen, setPurchaseHistoryOpen] = useState(false)
  const [editHeaderOpen, setEditHeaderOpen] = useState(false)
  const [editItemsOpen, setEditItemsOpen] = useState(false)
  const [editItems, setEditItems] = useState<DraftItem[]>([makeEmptyItem()])
  const [paymentOpen, setPaymentOpen] = useState(false)
  const [paymentPurchaseId, setPaymentPurchaseId] = useState<number | null>(null)
  const [paymentHistoryPurchaseId, setPaymentHistoryPurchaseId] = useState<number | null>(null)
  const [highlightedPaymentId, setHighlightedPaymentId] = useState<number | null>(null)
  const [editingPayment, setEditingPayment] = useState<PurchasePayment | null>(null)
  const [deletePaymentTarget, setDeletePaymentTarget] = useState<{ purchase: Purchase; payment: PurchasePayment } | null>(null)
  const [paymentAmount, setPaymentAmount] = useState('0')
  const [paymentMode, setPaymentMode] = useState<'cash' | 'online' | 'split'>('cash')
  const [paymentCash, setPaymentCash] = useState('0')
  const [paymentOnline, setPaymentOnline] = useState('0')
  const [paymentBankMode, setPaymentBankMode] = useState<PurchaseBankMode>('UPI')
  const [paymentTransactionId, setPaymentTransactionId] = useState('')
  const [paymentTxnCharges, setPaymentTxnCharges] = useState('0')
  const [paymentDate, setPaymentDate] = useState(today)
  const [paymentNote, setPaymentNote] = useState('')
  const [paymentType, setPaymentType] = useState<'payment' | 'writeoff'>('payment')
  const [cancelConfirmOpen, setCancelConfirmOpen] = useState(false)
  const productSearchTerm = productSearch.trim()
  const canSearchProducts = productSearchTerm.length >= PRODUCT_SEARCH_MIN_CHARS || productSearchCategoryId !== null

  // Add Purchase always keeps exactly one ready row at the end. Completing that
  // row creates the next one automatically; abandoned/duplicate empty rows are
  // removed so they can never leak into validation or the saved payload.
  useEffect(() => {
    if (!addOpen) return
    setItems((current) => withSingleTrailingEmptyPurchaseRow(current))
  }, [addOpen, items])

  useEffect(() => {
    if (!addOpen) return
    const trailing = items[items.length - 1]
    if (!trailing || hasDraftItemContent(trailing)) return
    setExpandedDraftLines((current) => current[trailing.key]
      ? current
      : { ...current, [trailing.key]: true })
  }, [addOpen, items])
  const inventorySearchTerm = inventorySearch.trim()
  const canSearchInventoryBatches = inventorySearchTerm.length >= PRODUCT_SEARCH_MIN_CHARS || inventorySearchCategoryId !== null

  const [editPartyId, setEditPartyId] = useState<number | null>(null)
  const [editInvoiceNumber, setEditInvoiceNumber] = useState('')
  const [editInvoiceDate, setEditInvoiceDate] = useState(today)
  const [editReceivedDate, setEditReceivedDate] = useState(today)
  const [editNotes, setEditNotes] = useState('')
  const [editDiscountAmount, setEditDiscountAmount] = useState('0')
  const [editRoundingAdjustment, setEditRoundingAdjustment] = useState('0')

  const [supplierDialogOpen, setSupplierDialogOpen] = useState(false)
  const [newSupplierName, setNewSupplierName] = useState('')
  const [newSupplierPhone, setNewSupplierPhone] = useState('')
  const [newSupplierGst, setNewSupplierGst] = useState('')
  const [categoryDialogOpen, setCategoryDialogOpen] = useState(false)
  const [categoryTargetKey, setCategoryTargetKey] = useState<string | null>(null)
  const [newCategoryName, setNewCategoryName] = useState('')
  const [brandDialogOpen, setBrandDialogOpen] = useState(false)
  const [brandTargetKey, setBrandTargetKey] = useState<string | null>(null)
  const [newBrandName, setNewBrandName] = useState('')

  const suppliersQ = useQuery<Party[], Error>({
    queryKey: ['suppliers-select'],
    queryFn: () => fetchParties({ party_group: 'SUNDRY_CREDITOR', is_active: true }),
  })

  const categoriesQ = useQuery<Category[], Error>({
    queryKey: ['purchase-categories'],
    queryFn: () => fetchCategories(),
  })
  const brandsQ = useQuery({
    queryKey: ['purchase-brands'],
    queryFn: () => fetchBrands({ active_only: true }),
  })

  const productsQ = useQuery<Product[], Error>({
    queryKey: ['purchase-products', productSearchTerm, productSearchCategoryId],
    queryFn: () => fetchProducts({ q: productSearchTerm, category_id: productSearchCategoryId ?? undefined }),
    enabled: canSearchProducts,
  })

  const inventoryBatchesQ = useQuery<IncomingStockEntry[], Error>({
    queryKey: ['purchase-existing-inventory', inventorySearchTerm, inventorySearchCategoryId, EXISTING_INVENTORY_FROM_DATE],
    queryFn: ({ signal }) => listIncomingStockEntries(inventorySearchTerm, {
      include_archived: true,
      incoming_from: EXISTING_INVENTORY_FROM_DATE,
      category_id: inventorySearchCategoryId ?? undefined,
    }, { signal }),
    enabled: canSearchInventoryBatches,
  })

  const purchasesQ = useQuery<Purchase[], Error>({
    queryKey: ['purchases-list', filterPartyId, filterFromDate, filterToDate],
    queryFn: () => fetchPurchases({
      party_id: filterPartyId || undefined,
      from_date: filterFromDate || undefined,
      to_date: filterToDate || undefined,
    }),
  })

  const selectedPurchaseQ = useQuery<Purchase, Error>({
    queryKey: ['purchase-detail', selectedPurchaseId],
    queryFn: () => fetchPurchase(Number(selectedPurchaseId)),
    enabled: Boolean(selectedPurchaseId),
  })
  const purchaseHistoryQ = useQuery({
    queryKey: ['purchase-history', selectedPurchaseId],
    queryFn: () => fetchPurchaseHistory(Number(selectedPurchaseId)),
    enabled: Boolean(selectedPurchaseId && purchaseHistoryOpen),
  })

  const ledgerQ = useQuery({
    queryKey: ['supplier-ledger-summary', partyId],
    queryFn: () => fetchSupplierLedgerSummary(Number(partyId)),
    enabled: Boolean(partyId),
  })

  const supplierLedgerQ = useQuery({
    queryKey: ['supplier-ledger-quick', partyId],
    queryFn: () => fetchSupplierLedger(Number(partyId)),
    enabled: Boolean(partyId),
  })

  useEffect(() => {
    const supplierId = Number(searchParams.get('supplier_id') || 0)
    const purchaseId = Number(searchParams.get('purchase_id') || 0)
    const paymentId = Number(searchParams.get('payment_id') || 0)
    const shouldAdd = searchParams.get('new') === '1'
    if (purchaseId > 0) {
      setSelectedPurchaseId(purchaseId)
      setHighlightedPaymentId(paymentId > 0 ? paymentId : null)
    }
    if (supplierId > 0) {
      setPartyId(supplierId)
      setFilterPartyId(supplierId)
    }
    if (shouldAdd) setAddOpen(true)
    if (supplierId > 0 || shouldAdd) {
      const next = new URLSearchParams(searchParams)
      next.delete('supplier_id')
      next.delete('new')
      setSearchParams(next, { replace: true })
    }
  }, [searchParams, setSearchParams])

  const createM = useMutation({
    mutationFn: createPurchase,
    onSuccess: (purchase, variables) => {
      toast.push(variables.club_duplicate ? 'Purchases clubbed successfully' : 'Purchase saved', 'success')
      if (variables.club_duplicate) {
        // Clubbing affects stock ledgers, supplier/payments, accounting books,
        // reports, and purchase-return selectors. Refresh every active view.
        queryClient.invalidateQueries()
      }
      queryClient.invalidateQueries({ queryKey: ['purchases-list'] })
      queryClient.invalidateQueries({ queryKey: ['purchase-detail', purchase.id] })
      queryClient.invalidateQueries({ queryKey: ['lots'] })
      queryClient.invalidateQueries({ queryKey: ['inventory-items'] })
      queryClient.invalidateQueries({ queryKey: ['dash-inventory-stats'] })
      queryClient.invalidateQueries({ queryKey: ['dash-inventory'] })
      if (partyId) queryClient.invalidateQueries({ queryKey: ['supplier-ledger-summary', partyId] })
      resetForm()
      setAddOpen(false)
    },
    onError: (err: any, variables) => {
      const detail = err?.response?.data?.detail
      if (
        !variables.club_duplicate
        && err?.response?.status === 409
        && detail?.code === 'DUPLICATE_PURCHASE_INVOICE'
      ) {
        const confirmed = window.confirm(
          `Invoice ${detail.invoice_number} already exists for this supplier (dated ${detail.invoice_date}).\n\n`
          + 'Club this purchase into the existing bill? The items entered now will be added once; existing stock and sales will not be reversed. '
          + 'Both sets of item quantities will be retained, so do not include units that were already entered in the earlier purchase.',
        )
        if (confirmed) createM.mutate({ ...variables, club_duplicate: true })
        return
      }
      toast.push(String(detail?.message || err?.message || 'Failed to save purchase'), 'error')
    },
  })

  const createFreeStockM = useMutation({
    mutationFn: createFreeStock,
    onSuccess: (purchase) => {
      toast.push('Free stock added', 'success')
      queryClient.invalidateQueries({ queryKey: ['purchases-list'] })
      queryClient.invalidateQueries({ queryKey: ['purchase-detail', purchase.id] })
      queryClient.invalidateQueries({ queryKey: ['purchase-products'] })
      queryClient.invalidateQueries({ queryKey: ['lots'] })
      queryClient.invalidateQueries({ queryKey: ['inventory-items'] })
      queryClient.invalidateQueries({ queryKey: ['dash-inventory-stats'] })
      queryClient.invalidateQueries({ queryKey: ['dash-inventory'] })
      if (freeStockPartyId) queryClient.invalidateQueries({ queryKey: ['supplier-ledger-summary', freeStockPartyId] })
      resetFreeStockForm()
      setFreeStockOpen(false)
    },
    onError: (err: RequestError) => toast.push(String(err?.message || 'Failed to add free stock'), 'error'),
  })

  const updateM = useMutation({
    mutationFn: ({ id, payload }: { id: number; payload: any }) => updatePurchase(id, payload),
    onSuccess: (purchase, variables) => {
      toast.push(variables.payload?.club_duplicate ? 'Purchases clubbed successfully' : 'Purchase updated', 'success')
      setSelectedPurchaseId(purchase.id)
      if (variables.payload?.club_duplicate) {
        queryClient.invalidateQueries()
      }
      queryClient.invalidateQueries({ queryKey: ['purchases-list'] })
      queryClient.invalidateQueries({ queryKey: ['purchase-detail', purchase.id] })
      queryClient.invalidateQueries({ queryKey: ['supplier-ledger-summary'] })
      queryClient.invalidateQueries({ queryKey: ['stock-card-product-ledger'] })
      queryClient.invalidateQueries({ queryKey: ['stock-card-batch-ledger'] })
      setEditHeaderOpen(false)
    },
    onError: (err: any, variables) => {
      const detail = err?.response?.data?.detail
      if (
        !variables.payload?.club_duplicate
        && err?.response?.status === 409
        && detail?.code === 'DUPLICATE_PURCHASE_INVOICE'
      ) {
        const confirmed = window.confirm(
          `Invoice ${detail.invoice_number} already exists for this supplier (dated ${detail.invoice_date}).\n\n`
          + 'Club these two purchases? Stock and completed sales will remain unchanged, and both sets of items and payments will move into the existing bill. '
          + 'Both item quantities are retained; if the same physical units were entered in both purchases, correct those duplicate lines before clubbing.',
        )
        if (confirmed) {
          updateM.mutate({
            ...variables,
            payload: { ...variables.payload, club_duplicate: true },
          })
        }
        return
      }
      toast.push(String(detail?.message || err?.message || 'Failed to update purchase'), 'error')
    },
  })

  const addPaymentM = useMutation({
    mutationFn: ({ id, payload }: { id: number; payload: any }) => addPurchasePayment(id, payload),
    onSuccess: (purchase) => {
      toast.push(paymentType === 'writeoff' ? 'Write-off added' : 'Payment added', 'success')
      queryClient.invalidateQueries({ queryKey: ['purchases-list'] })
      queryClient.invalidateQueries({ queryKey: ['purchase-detail', purchase.id] })
      queryClient.invalidateQueries({ queryKey: ['supplier-ledger-summary'] })
      queryClient.invalidateQueries({ queryKey: ['cashbook-summary'] })
      queryClient.invalidateQueries({ queryKey: ['bankbook-summary'] })
      queryClient.invalidateQueries({ queryKey: ['cashbook-purchase-payments-day'] })
      queryClient.invalidateQueries({ queryKey: ['cashbook-all-purchase-payments'] })
      queryClient.invalidateQueries({ queryKey: ['bankbook-purchase-payments-day'] })
      queryClient.invalidateQueries({ queryKey: ['bankbook-all-purchase-payments'] })
      resetPaymentForm()
    },
    onError: (err: RequestError) => toast.push(String(err?.message || 'Failed to save payment'), 'error'),
  })

  const updatePaymentM = useMutation({
    mutationFn: ({ id, paymentId, payload }: { id: number; paymentId: number; payload: any }) => updatePurchasePayment(id, paymentId, payload),
    onSuccess: (purchase) => {
      toast.push('Payment updated', 'success')
      queryClient.invalidateQueries({ queryKey: ['purchases-list'] })
      queryClient.invalidateQueries({ queryKey: ['purchase-detail', purchase.id] })
      queryClient.invalidateQueries({ queryKey: ['supplier-ledger-summary'] })
      queryClient.invalidateQueries({ queryKey: ['cashbook-summary'] })
      queryClient.invalidateQueries({ queryKey: ['bankbook-summary'] })
      queryClient.invalidateQueries({ queryKey: ['cashbook-purchase-payments-day'] })
      queryClient.invalidateQueries({ queryKey: ['cashbook-all-purchase-payments'] })
      queryClient.invalidateQueries({ queryKey: ['bankbook-purchase-payments-day'] })
      queryClient.invalidateQueries({ queryKey: ['bankbook-all-purchase-payments'] })
      resetPaymentForm()
    },
    onError: (err: RequestError) => toast.push(String(err?.message || 'Failed to update payment'), 'error'),
  })

  const deletePaymentM = useMutation({
    mutationFn: ({ id, paymentId }: { id: number; paymentId: number }) => deletePurchasePayment(id, paymentId),
    onSuccess: (purchase) => {
      toast.push('Payment deleted', 'success')
      queryClient.invalidateQueries({ queryKey: ['purchases-list'] })
      queryClient.invalidateQueries({ queryKey: ['purchase-detail', purchase.id] })
      queryClient.invalidateQueries({ queryKey: ['supplier-ledger-summary'] })
      queryClient.invalidateQueries({ queryKey: ['cashbook-summary'] })
      queryClient.invalidateQueries({ queryKey: ['bankbook-summary'] })
      queryClient.invalidateQueries({ queryKey: ['cashbook-purchase-payments-day'] })
      queryClient.invalidateQueries({ queryKey: ['cashbook-all-purchase-payments'] })
      queryClient.invalidateQueries({ queryKey: ['bankbook-purchase-payments-day'] })
      queryClient.invalidateQueries({ queryKey: ['bankbook-all-purchase-payments'] })
      setDeletePaymentTarget(null)
    },
    onError: (err: RequestError) => toast.push(String(err?.message || 'Failed to delete payment'), 'error'),
  })

  const restorePaymentM = useMutation({
    mutationFn: ({ id, paymentId }: { id: number; paymentId: number }) => restorePurchasePayment(id, paymentId),
    onSuccess: (purchase) => {
      toast.push('Payment restored', 'success')
      queryClient.invalidateQueries({ queryKey: ['purchases-list'] })
      queryClient.invalidateQueries({ queryKey: ['purchase-detail', purchase.id] })
      queryClient.invalidateQueries({ queryKey: ['supplier-ledger-summary'] })
      queryClient.invalidateQueries({ queryKey: ['cashbook-summary'] })
      queryClient.invalidateQueries({ queryKey: ['bankbook-summary'] })
      queryClient.invalidateQueries({ queryKey: ['cashbook-purchase-payments-day'] })
      queryClient.invalidateQueries({ queryKey: ['cashbook-all-purchase-payments'] })
      queryClient.invalidateQueries({ queryKey: ['bankbook-purchase-payments-day'] })
      queryClient.invalidateQueries({ queryKey: ['bankbook-all-purchase-payments'] })
    },
    onError: (err: RequestError) => toast.push(String(err?.message || 'Failed to restore payment'), 'error'),
  })

  const cancelM = useMutation({
    mutationFn: (id: number) => cancelPurchase(id),
    onSuccess: (purchase) => {
      toast.push('Purchase cancelled', 'success')
      queryClient.invalidateQueries({ queryKey: ['purchases-list'] })
      queryClient.invalidateQueries({ queryKey: ['purchase-detail', purchase.id] })
      queryClient.invalidateQueries({ queryKey: ['supplier-ledger-summary'] })
      queryClient.invalidateQueries({ queryKey: ['lots'] })
      queryClient.invalidateQueries({ queryKey: ['inventory-items'] })
      queryClient.invalidateQueries({ queryKey: ['dash-inventory-stats'] })
      queryClient.invalidateQueries({ queryKey: ['dash-inventory'] })
      setCancelConfirmOpen(false)
      setSelectedPurchaseId(null)
    },
    onError: (err: RequestError) => toast.push(String(err?.message || 'Failed to cancel purchase'), 'error'),
  })

  const replaceItemsM = useMutation({
    mutationFn: ({ id, items }: { id: number; items: PurchaseItemPayload[] }) => replacePurchaseItems(id, items),
    onSuccess: (purchase) => {
      toast.push('Purchase items replaced', 'success')
      queryClient.invalidateQueries({ queryKey: ['purchases-list'] })
      queryClient.invalidateQueries({ queryKey: ['purchase-detail', purchase.id] })
      queryClient.invalidateQueries({ queryKey: ['supplier-ledger-summary'] })
      queryClient.invalidateQueries({ queryKey: ['lots'] })
      queryClient.invalidateQueries({ queryKey: ['inventory-items'] })
      queryClient.invalidateQueries({ queryKey: ['dash-inventory-stats'] })
      queryClient.invalidateQueries({ queryKey: ['dash-inventory'] })
      setEditItemsOpen(false)
    },
    onError: (err: RequestError) => toast.push(String(err?.message || 'Failed to replace purchase items'), 'error'),
  })

  const createSupplierM = useMutation({
    mutationFn: createParty,
    onSuccess: (supplier) => {
      toast.push('Supplier added', 'success')
      queryClient.invalidateQueries({ queryKey: ['suppliers'] })
      queryClient.invalidateQueries({ queryKey: ['suppliers-select'] })
      if (freeStockOpen) setFreeStockPartyId(Number(supplier.id))
      else setPartyId(Number(supplier.id))
      setSupplierDialogOpen(false)
      setNewSupplierName('')
      setNewSupplierPhone('')
      setNewSupplierGst('')
    },
    onError: (err: RequestError) => toast.push(String(err?.message || 'Failed to add supplier'), 'error'),
  })

  const createCategoryM = useMutation({
    mutationFn: createCategory,
    onSuccess: (category) => {
      toast.push('Category added', 'success')
      queryClient.invalidateQueries({ queryKey: ['purchase-categories'] })
      queryClient.invalidateQueries({ queryKey: ['product-categories-master'] })
      if (categoryTargetKey) {
        updateItemGroup(categoryTargetKey, { category_id: Number(category.id) })
        updateEditItemGroup(categoryTargetKey, { category_id: Number(category.id) })
      }
      setCategoryDialogOpen(false)
      setCategoryTargetKey(null)
      setNewCategoryName('')
    },
    onError: (err: RequestError) => toast.push(String(err?.message || 'Failed to add category'), 'error'),
  })

  const createBrandM = useMutation({
    mutationFn: createBrand,
    onSuccess: (brand) => {
      toast.push('Brand added', 'success')
      queryClient.invalidateQueries({ queryKey: ['purchase-brands'] })
      queryClient.invalidateQueries({ queryKey: ['brand-master'] })
      if (brandTargetKey) {
        updateItemGroup(brandTargetKey, { brand: brand.name, product_id: undefined, existing_inventory_item_id: undefined, existing_stock_movement_id: undefined })
        updateEditItemGroup(brandTargetKey, { brand: brand.name, product_id: undefined, existing_inventory_item_id: undefined, existing_stock_movement_id: undefined })
      }
      setBrandDialogOpen(false)
      setBrandTargetKey(null)
      setNewBrandName('')
    },
    onError: (err: RequestError) => toast.push(String(err?.message || 'Failed to add brand'), 'error'),
  })

  const subtotal = useMemo(
    () => round2(items.reduce((sum, item) => round2(sum + lineBaseTotal(item)), 0)),
    [items],
  )
  const freeStockTotalQty = freeStockItems.reduce((sum, item) => sum + Number(item.free_qty || 0), 0)

  const total = useMemo(
    () => round2(
      round2(subtotal)
      - round2(Number(discountAmount || 0))
      + round2(invoiceGst(items, Number(discountAmount || 0)))
      + round2(Number(roundingAdjustment || 0)),
    ),
    [subtotal, discountAmount, items, roundingAdjustment],
  )
  const gstTotal = useMemo(() => invoiceGst(items, Number(discountAmount || 0)), [discountAmount, items])
  const draftPaymentTotal = round2(draftPayments.reduce((sum, payment) => round2(sum + Number(payment.amount || 0)), 0))
  const draftSupplierCreditAmount = round2(Number(draftSupplierCredit || 0))
  const draftSettlementTotal = round2(draftPaymentTotal + draftSupplierCreditAmount)
  const draftPaidTotal = round2(draftPayments.reduce((sum, payment) => round2(sum + (payment.is_writeoff ? 0 : Number(payment.amount || 0))), 0))
  const draftWriteoffTotal = round2(draftPayments.reduce((sum, payment) => round2(sum + (payment.is_writeoff ? Number(payment.amount || 0) : 0)), 0))
  const editingDraftPayment = editingDraftPaymentKey
    ? draftPayments.find((payment) => payment.key === editingDraftPaymentKey) || null
    : null
  const draftPaymentAvailableAmount = round2(Math.max(0, total - draftSettlementTotal) + (editingDraftPayment ? Number(editingDraftPayment.amount || 0) : 0))

  const suppliers = suppliersQ.data || []
  const categories = categoriesQ.data || []
  const brandNames = (brandsQ.data || []).map((brand) => brand.name)
  const products = canSearchProducts ? productsQ.data || [] : []
  const inventoryBatches = canSearchInventoryBatches ? inventoryBatchesQ.data || [] : []
  const categoryNameById = useMemo(
    () => new Map(categories.map((category) => [Number(category.id), category.name])),
    [categories],
  )
  const purchases = purchasesQ.data || []
  const selectedPurchase = selectedPurchaseQ.data || null
  const editSubtotal = Number(selectedPurchase?.subtotal_amount || 0)
  const editDiscountValue = Number(editDiscountAmount || 0)
  const editDiscountChanged = round2(editDiscountValue) !== round2(Number(selectedPurchase?.discount_amount || 0))
  const editGstAmount = editDiscountChanged
    ? invoiceGst(selectedPurchase?.items || [], editDiscountValue)
    : Number(selectedPurchase?.gst_amount || 0)
  const editRoundingValue = Number(editRoundingAdjustment || 0)
  const editBillAmount = round2(editSubtotal - editDiscountValue + editGstAmount + editRoundingValue)
  const editPaidAmount = Number(selectedPurchase?.paid_amount || 0)
  const editWriteoffAmount = Number(selectedPurchase?.writeoff_amount || 0)
  const editCoveredAmount = round2(editPaidAmount + editWriteoffAmount)
  const editOutstandingAmount = round2(editBillAmount - editCoveredAmount)
  const selectedSupplierName = selectedPurchase
    ? suppliers.find((s) => Number(s.id) === Number(selectedPurchase.party_id))?.name || `Supplier #${selectedPurchase.party_id}`
    : ''
  const paymentTargetPurchase = paymentPurchaseId
    ? (Number(selectedPurchase?.id || 0) === Number(paymentPurchaseId) ? selectedPurchase : purchases.find((row) => Number(row.id) === Number(paymentPurchaseId)) || null)
    : selectedPurchase
  const paymentHistoryPurchase = paymentHistoryPurchaseId
    ? purchases.find((row) => Number(row.id) === Number(paymentHistoryPurchaseId))
      || (Number(selectedPurchase?.id || 0) === Number(paymentHistoryPurchaseId) ? selectedPurchase : null)
    : null
  const paymentTargetOutstanding = paymentTargetPurchase
    ? round2(Math.max(0, Number(paymentTargetPurchase.net_amount ?? paymentTargetPurchase.total_amount ?? 0) - Number(paymentTargetPurchase.paid_amount || 0) - Number(paymentTargetPurchase.writeoff_amount || 0)))
    : 0
  const paymentAvailableAmount = round2(paymentContext === 'draft'
    ? draftPaymentAvailableAmount
    : paymentTargetOutstanding + (editingPayment && !editingPayment.is_deleted ? Number(editingPayment.amount || 0) : 0))
  const purchasePaymentCash = paymentType === 'writeoff' || paymentMode === 'online' ? 0 : round2(Number(paymentCash || 0))
  const purchasePaymentOnline = paymentType === 'writeoff' || paymentMode === 'cash' ? 0 : round2(Number(paymentOnline || 0))
  const purchasePaymentTxnCharges = paymentType === 'payment' && purchasePaymentOnline > 0 ? round2(Number(paymentTxnCharges || 0)) : 0
  const purchasePaymentAmount = paymentType === 'writeoff'
    ? round2(Number(paymentAmount || 0))
    : round2(purchasePaymentCash + purchasePaymentOnline)
  const purchasePaymentPartsInvalid = paymentType === 'writeoff'
    ? Number.isNaN(purchasePaymentAmount) || purchasePaymentAmount < 0
    : Number.isNaN(purchasePaymentCash) || Number.isNaN(purchasePaymentOnline) || purchasePaymentCash < 0 || purchasePaymentOnline < 0
  const purchasePaymentChargesInvalid =
    paymentType === 'payment' &&
    (Number.isNaN(purchasePaymentTxnCharges) || purchasePaymentTxnCharges < 0)
  const purchasePaymentError =
    purchasePaymentPartsInvalid
      ? 'Invalid amount'
      : purchasePaymentChargesInvalid
        ? 'Invalid bank charges'
      : purchasePaymentAmount <= 0
      ? 'Amount must be greater than 0'
      : (paymentType === 'writeoff' || paymentContext === 'draft') && purchasePaymentAmount > paymentAvailableAmount + 0.01
        ? `Max ${money(paymentAvailableAmount)}`
        : ''
  const supplierNameFor = (id: number) => suppliers.find((supplier) => Number(supplier.id) === Number(id))?.name || `Supplier #${id}`

  useEffect(() => {
    if (!paymentOpen || paymentType !== 'payment' || purchasePaymentOnline > 0) return
    setPaymentTransactionId((prev) => (prev === '' ? prev : ''))
    setPaymentTxnCharges((prev) => (prev === '0' ? prev : '0'))
  }, [paymentOpen, paymentType, purchasePaymentOnline])

  useEffect(() => {
    if (!paymentOpen || paymentBankMode === 'UPI') return
    setPaymentTransactionId((prev) => (prev === '' ? prev : ''))
  }, [paymentBankMode, paymentOpen])

  function resetForm() {
    setPartyId(null)
    setInvoiceNumber('')
    setInvoiceDate(today)
    setReceivedDate(today)
    setNotes('')
    setDiscountAmount('0')
    setRoundingAdjustment('0')
    const firstItem = makeEmptyItem()
    setItems([firstItem])
    setDraftPayments([])
    setDraftSupplierCredit('0')
    setEditingDraftPaymentKey(null)
    setExpandedDraftLines({ [firstItem.key]: true })
    setSupplierContextOpen(false)
    setPurchaseExtrasOpen(false)
  }

  function resetFreeStockForm() {
    setFreeStockPartyId(null)
    setFreeStockInvoiceNumber('')
    setFreeStockDate(today)
    setFreeStockNotes('')
    const firstItem = makeFreeStockItem()
    setFreeStockItems([firstItem])
    setExpandedFreeStockLines({ [firstItem.key]: true })
  }

  function resetFilters() {
    setFilterPartyId(null)
    setFilterFromDate('')
    setFilterToDate('')
  }

  function openAddPurchase() {
    resetForm()
    setFreeStockOpen(false)
    setAddOpen(true)
  }

  function openFreeStock() {
    resetFreeStockForm()
    setAddOpen(false)
    setFreeStockOpen(true)
  }

  function updateItem(key: string, patch: Partial<DraftItem>) {
    setItems((prev) => prev.map((item) => (item.key === key ? { ...item, ...patch } : item)))
  }

  function updateItemGroup(key: string, patch: Partial<DraftItem>) {
    setItems((prev) => {
      const source = prev.find((item) => item.key === key)
      if (!source) return prev
      const groupKey = source.batch_group_key || source.key
      return prev.map((item) => ((item.batch_group_key || item.key) === groupKey ? { ...item, ...patch } : item))
    })
  }

  function updateFreeStockItem(key: string, patch: Partial<DraftItem>) {
    setFreeStockItems((prev) => prev.map((item) => (item.key === key ? {
      ...item,
      ...patch,
      sealed_qty: 0,
      cost_price: 0,
      discount_amount: 0,
      rounding_adjustment: 0,
      existing_inventory_item_id: undefined,
      existing_stock_movement_id: undefined,
    } : item)))
  }

  function updateEditItem(key: string, patch: Partial<DraftItem>) {
    setEditItems((prev) => prev.map((item) => (item.key === key ? { ...item, ...patch } : item)))
  }

  function updateEditItemGroup(key: string, patch: Partial<DraftItem>) {
    setEditItems((prev) => {
      const source = prev.find((item) => item.key === key)
      if (!source) return prev
      const groupKey = source.batch_group_key || source.key
      return prev.map((item) => ((item.batch_group_key || item.key) === groupKey ? { ...item, ...patch } : item))
    })
  }

  function applyExistingInventory(itemKey: string, incomingEntry: IncomingStockEntry | null, editMode = false) {
    if (!incomingEntry) return
    const incomingProduct = incomingEntry.product_id
      ? products.find((product) => Number(product.id) === Number(incomingEntry.product_id))
      : null
    const patch = {
      existing_stock_movement_id: incomingEntry.movement_id,
      existing_inventory_item_id: incomingEntry.item_id,
      product_id: incomingEntry.product_id ?? undefined,
      product_name: incomingEntry.name,
      brand: incomingEntry.brand || '',
      category_id: incomingEntry.category_id ?? incomingProduct?.category_id ?? undefined,
      expiry_date: incomingEntry.expiry_date || '',
      rack_number: incomingEntry.rack_number || 0,
      sealed_qty: Math.max(1, Number(incomingEntry.delta || 0)),
      cost_price: Number(incomingEntry.cost_price || 0),
      mrp: Number(incomingEntry.mrp || 0),
      rounding_adjustment: 0,
    }
    if (editMode) updateEditItem(itemKey, patch)
    else updateItem(itemKey, patch)
  }

  function openDetail(purchaseId: number) {
    setHighlightedPaymentId(null)
    setSelectedPurchaseId(purchaseId)
  }

  function closeDetail() {
    setSelectedPurchaseId(null)
    setHighlightedPaymentId(null)
    const returnTo = searchParams.get('returnTo')
    if (returnTo && (returnTo === '/inventory' || returnTo.startsWith('/inventory?') || returnTo.startsWith('/inventory/stock-card?'))) {
      navigate(returnTo, { replace: true })
      return
    }
    if (searchParams.has('purchase_id')) {
      const next = new URLSearchParams(searchParams)
      next.delete('purchase_id')
      next.delete('payment_id')
      setSearchParams(next, { replace: true })
    }
  }

  function openPaymentInPurchasePopup(purchaseId: number, paymentId: number) {
    setPaymentHistoryPurchaseId(null)
    setSelectedPurchaseId(purchaseId)
    setHighlightedPaymentId(paymentId)
  }

  function resetPaymentForm() {
    setPaymentOpen(false)
    setPaymentPurchaseId(null)
    setEditingPayment(null)
    setEditingDraftPaymentKey(null)
    setPaymentContext('saved')
    setPaymentAmount('0')
    setPaymentMode('cash')
    setPaymentCash('0')
    setPaymentOnline('0')
    setPaymentBankMode('UPI')
    setPaymentTransactionId('')
    setPaymentTxnCharges('0')
    setPaymentNote('')
    setPaymentType('payment')
    setPaymentDate(today)
  }

  function openPaymentDialog(purchase?: Purchase) {
    const target = purchase || selectedPurchase
    if (!target) return
    const outstanding = money(Math.max(0, Number(target.net_amount ?? target.total_amount ?? 0) - Number(target.paid_amount || 0) - Number(target.writeoff_amount || 0)))
    setPaymentContext('saved')
    setPaymentPurchaseId(Number(target.id))
    setEditingPayment(null)
    setEditingDraftPaymentKey(null)
    setPaymentType('payment')
    setPaymentMode('cash')
    setPaymentCash(outstanding)
    setPaymentOnline('0')
    setPaymentBankMode('UPI')
    setPaymentTransactionId('')
    setPaymentTxnCharges('0')
    setPaymentAmount(outstanding)
    setPaymentDate(today)
    setPaymentNote('')
    setPaymentOpen(true)
  }

  function openEditPaymentDialog(purchase: Purchase, payment: PurchasePayment) {
    setPaymentContext('saved')
    setPaymentPurchaseId(Number(purchase.id))
    setEditingPayment(payment)
    setEditingDraftPaymentKey(null)
    setPaymentType(payment.is_writeoff ? 'writeoff' : 'payment')
    setPaymentMode(payment.is_writeoff ? 'cash' : (payment.mode as 'cash' | 'online' | 'split') || 'cash')
    setPaymentCash(String(Number(payment.cash_amount || 0)))
    setPaymentOnline(String(Number(payment.online_amount || 0)))
    setPaymentBankMode((payment.bank_mode || 'UPI') as PurchaseBankMode)
    setPaymentTransactionId(payment.transaction_id || '')
    setPaymentTxnCharges(String(Number(payment.txn_charges || 0)))
    setPaymentAmount(String(Number(payment.amount || 0)))
    setPaymentDate(String(payment.paid_at || '').slice(0, 10) || today)
    setPaymentNote(payment.note || '')
    setPaymentOpen(true)
  }

  function openDraftPaymentDialog() {
    const available = money(round2(Math.max(0, total - draftPaymentTotal)))
    setPaymentContext('draft')
    setPaymentPurchaseId(null)
    setEditingPayment(null)
    setEditingDraftPaymentKey(null)
    setPaymentType('payment')
    setPaymentMode('cash')
    setPaymentCash(available)
    setPaymentOnline('0')
    setPaymentBankMode('UPI')
    setPaymentTransactionId('')
    setPaymentTxnCharges('0')
    setPaymentAmount(available)
    setPaymentDate(invoiceDate || today)
    setPaymentNote('')
    setPaymentOpen(true)
  }

  function openEditDraftPaymentDialog(payment: DraftPayment) {
    setPaymentContext('draft')
    setPaymentPurchaseId(null)
    setEditingPayment(null)
    setEditingDraftPaymentKey(payment.key)
    setPaymentType(payment.is_writeoff ? 'writeoff' : 'payment')
    setPaymentMode(payment.is_writeoff ? 'cash' : (payment.mode as 'cash' | 'online' | 'split') || 'cash')
    setPaymentCash(String(Number(payment.cash_amount || 0)))
    setPaymentOnline(String(Number(payment.online_amount || 0)))
    setPaymentBankMode((payment.bank_mode || 'UPI') as PurchaseBankMode)
    setPaymentTransactionId(payment.transaction_id || '')
    setPaymentTxnCharges(String(Number(payment.txn_charges || 0)))
    setPaymentAmount(String(Number(payment.amount || 0)))
    setPaymentDate(String(payment.paid_at || '').slice(0, 10) || invoiceDate || today)
    setPaymentNote(payment.note || '')
    setPaymentOpen(true)
  }

  function setPaymentModeAndAmounts(next: 'cash' | 'online' | 'split') {
    setPaymentMode(next)
    const outstanding = money(paymentAvailableAmount)
    if (next === 'cash') {
      setPaymentCash(outstanding)
      setPaymentOnline('0')
      setPaymentTransactionId('')
      setPaymentTxnCharges('0')
    }
    if (next === 'online') {
      setPaymentCash('0')
      setPaymentOnline(outstanding)
    }
    if (next === 'split') {
      setPaymentCash(outstanding)
      setPaymentOnline('0')
    }
  }

  function setPaymentSplitCashAmount(value: string) {
    setPaymentCash(value)
  }

  function setPaymentSplitOnlineAmount(value: string) {
    setPaymentOnline(value)
  }

  function openEditHeader() {
    const purchase = selectedPurchaseQ.data
    if (!purchase) return
    setEditPartyId(purchase.party_id)
    setEditInvoiceNumber(purchase.invoice_number)
    setEditInvoiceDate(purchase.invoice_date)
    setEditReceivedDate(purchase.received_date || purchase.invoice_date)
    setEditNotes(purchase.notes || '')
    setEditDiscountAmount(String(purchase.discount_amount || 0))
    setEditRoundingAdjustment(String(purchase.rounding_adjustment || 0))
    setEditHeaderOpen(true)
  }

  function openEditItems() {
    const purchase = selectedPurchaseQ.data
    if (!purchase) return
    const groupKeyByProduct = new Map<string, string>()
    const expandedGroups: Record<string, boolean> = {}
    const nextItems = purchase.items.map((item) => {
      const key = Math.random().toString(36).slice(2)
      const productGroupKey = [
        item.product_id ? `id:${item.product_id}` : `name:${String(item.product_name || '').trim().toLowerCase()}`,
        String(item.brand || '').trim().toLowerCase(),
      ].join('|')
      const batchGroupKey = groupKeyByProduct.get(productGroupKey) || key
      groupKeyByProduct.set(productGroupKey, batchGroupKey)
      expandedGroups[batchGroupKey] = true
      return {
        key,
        batch_group_key: batchGroupKey,
        purchase_item_id: item.id,
        existing_inventory_item_id: item.stock_source === 'ATTACHED' && item.inventory_item_id ? item.inventory_item_id : undefined,
        product_id: item.product_id,
        product_name: item.product_name,
        alias: '',
        brand: item.brand || '',
        category_id: undefined,
        expiry_date: item.expiry_date || '',
        rack_number: item.rack_number,
        sealed_qty: item.sealed_qty,
        free_qty: item.free_qty,
        cost_price: item.cost_price,
        mrp: item.mrp,
        gst_percent: item.gst_percent,
        discount_percent: item.discount_percent,
        additional_discount_percent: item.additional_discount_percent,
        scheme_discount_percent: item.scheme_discount_percent,
        other_discount_percent: item.other_discount_percent,
        discount_note: item.discount_note || '',
        discount_amount: 0,
        rounding_adjustment: item.rounding_adjustment || 0,
        loose_sale_enabled: false,
        parent_unit_name: '',
        child_unit_name: '',
        conversion_qty: undefined,
      }
    })
    setEditItems(nextItems)
    setExpandedEditLines(expandedGroups)
    setEditItemsOpen(true)
  }

  function cleanItems(draftItems: DraftItem[]) {
    return draftItems.map((item) => ({
      ...item,
      product_name: item.product_name.trim(),
      alias: item.alias?.trim() || undefined,
      brand: item.brand?.trim() || undefined,
      discount_note: item.discount_note?.trim() || undefined,
      expiry_date: item.expiry_date?.trim() || undefined,
      gst_percent: Number(item.gst_percent || 0),
      rounding_adjustment: safeNumber(item.rounding_adjustment),
      parent_unit_name: item.parent_unit_name?.trim() || undefined,
      child_unit_name: item.child_unit_name?.trim() || undefined,
    }))
  }

  function filledDraftItems(draftItems: DraftItem[]) {
    return draftItems.filter(hasDraftItemContent)
  }

  function missingExpiryMessage(item: Pick<DraftItem, 'product_name'>, index: number) {
    const label = item.product_name?.trim() || `Item ${index + 1}`
    return `${label} needs an expiry date`
  }

  function purchasePayloadItems(draftItems: DraftItem[]): PurchaseItemPayload[] {
    return cleanItems(draftItems).map(({ key, batch_group_key, existing_stock_movement_id, ...rest }) => rest)
  }

  function freeStockPayloadItems(draftItems: DraftItem[]): PurchaseItemPayload[] {
    return cleanItems(draftItems).map(({
      key,
      batch_group_key,
      existing_stock_movement_id,
      purchase_item_id,
      existing_inventory_item_id,
      ...rest
    }) => ({
      ...rest,
      sealed_qty: 0,
      free_qty: Number(rest.free_qty || 0),
      cost_price: 0,
      gst_percent: 0,
      discount_percent: 0,
      additional_discount_percent: 0,
      scheme_discount_percent: 0,
      other_discount_percent: 0,
      discount_amount: 0,
      rounding_adjustment: 0,
    }))
  }

  async function confirmNewProductNames(draftItems: DraftItem[]) {
    const candidates = cleanItems(filledDraftItems(draftItems))
    const similar = findSimilarNewProductCandidate(
      await fetchAllProducts({ active_only: false }),
      candidates,
    )
    if (!similar) return true
    return window.confirm(similarProductWarningMessage(similar.name, similar.match))
  }

  async function submit() {
    if (!partyId) {
      toast.push('Select a supplier first', 'error')
      return
    }
    if (!invoiceNumber.trim()) {
      toast.push('Invoice number is required', 'error')
      return
    }
    if (!receivedDate) {
      toast.push('Received date is required', 'error')
      return
    }
    const activeItems = filledDraftItems(items)
    if (activeItems.length === 0) {
      toast.push('Add at least one purchase item', 'error')
      return
    }
    const availableSupplierCredit = Number(ledgerQ.data?.supplier_credit || 0)
    if (draftSupplierCreditAmount < 0 || draftSupplierCreditAmount > availableSupplierCredit + 0.01) {
      toast.push(`Supplier credit cannot exceed Rs ${money(availableSupplierCredit)}`, 'error')
      return
    }
    if (draftSettlementTotal > total + 0.01) {
      toast.push('Payments, write-offs, and supplier credit cannot exceed the purchase total', 'error')
      return
    }
    const cleanedItems = cleanItems(activeItems)
    if (cleanedItems.some((item) => !item.product_name)) {
      toast.push('Every purchase item needs a product name', 'error')
      return
    }
    const missingExpiryIndex = cleanedItems.findIndex((item) => !item.expiry_date)
    if (missingExpiryIndex >= 0) {
      const missingItem = cleanedItems[missingExpiryIndex]
      setExpandedDraftLines((prev) => ({ ...prev, [missingItem.key]: true }))
      toast.push(missingExpiryMessage(missingItem, missingExpiryIndex), 'error')
      return
    }
    if (cleanedItems.some((item) => Number(item.sealed_qty || 0) < 0 || Number(item.free_qty || 0) < 0)) {
      toast.push('Qty and free qty cannot be negative', 'error')
      return
    }
    if (cleanedItems.some((item) => lineTotalQty(item) <= 0)) {
      toast.push('Each purchase item needs paid qty or free qty greater than 0', 'error')
      return
    }
    try {
      const ok = await confirmNewProductNames(activeItems)
      if (!ok) return
    } catch (caught) {
      const err = requestError(caught)
      toast.push(String(err?.response?.data?.detail || err?.message || 'Could not check similar products'), 'error')
      return
    }
    createM.mutate({
      party_id: partyId,
      invoice_number: invoiceNumber.trim(),
      invoice_date: invoiceDate,
      received_date: receivedDate,
      notes: notes.trim() || undefined,
      discount_amount: round2(Number(discountAmount || 0)),
      gst_amount: round2(gstTotal),
      rounding_adjustment: round2(Number(roundingAdjustment || 0)),
      items: purchasePayloadItems(activeItems),
      payments: [
        ...draftPayments.map((payment) => ({
        amount: round2(Number(payment.amount || 0)),
        mode: payment.mode,
        bank_mode: Number(payment.online_amount || 0) > 0 ? payment.bank_mode : undefined,
        transaction_id: Number(payment.online_amount || 0) > 0 && payment.bank_mode === 'UPI' ? payment.transaction_id?.trim() || undefined : undefined,
        cash_amount: round2(Number(payment.cash_amount || 0)),
        online_amount: round2(Number(payment.online_amount || 0)),
        txn_charges: round2(Number(payment.txn_charges || 0)),
        note: payment.note?.trim() || undefined,
        paid_at: payment.paid_at || invoiceDate,
        is_writeoff: Boolean(payment.is_writeoff),
        is_supplier_credit: false,
      })),
        ...(draftSupplierCreditAmount > 0 ? [{
          amount: draftSupplierCreditAmount,
          mode: 'supplier_credit' as const,
          cash_amount: 0,
          online_amount: 0,
          txn_charges: 0,
          note: 'Supplier credit applied while creating purchase',
          paid_at: invoiceDate,
          is_writeoff: false,
          is_supplier_credit: true,
        }] : []),
      ],
    })
  }

  async function submitFreeStock() {
    if (!freeStockDate) {
      toast.push('Select a free stock date', 'error')
      return
    }
    const activeItems = filledDraftItems(freeStockItems)
    if (activeItems.length === 0) {
      toast.push('Add at least one free stock item', 'error')
      return
    }
    const cleanedItems = cleanItems(activeItems)
    if (cleanedItems.some((item) => !item.product_name)) {
      toast.push('Every free stock item needs a product name', 'error')
      return
    }
    const missingExpiryIndex = cleanedItems.findIndex((item) => !item.expiry_date)
    if (missingExpiryIndex >= 0) {
      const missingItem = cleanedItems[missingExpiryIndex]
      setExpandedFreeStockLines((prev) => ({ ...prev, [missingItem.key]: true }))
      toast.push(missingExpiryMessage(missingItem, missingExpiryIndex), 'error')
      return
    }
    if (cleanedItems.some((item) => Number(item.free_qty || 0) <= 0)) {
      toast.push('Free stock qty must be greater than 0', 'error')
      return
    }
    try {
      const ok = await confirmNewProductNames(activeItems)
      if (!ok) return
    } catch (caught) {
      const err = requestError(caught)
      toast.push(String(err?.response?.data?.detail || err?.message || 'Could not check similar products'), 'error')
      return
    }
    createFreeStockM.mutate({
      party_id: freeStockPartyId || undefined,
      invoice_number: freeStockInvoiceNumber.trim() || undefined,
      invoice_date: freeStockDate,
      notes: freeStockNotes.trim() || undefined,
      items: freeStockPayloadItems(activeItems),
    })
  }

  function saveHeaderEdit() {
    if (!selectedPurchaseId || !editPartyId) return
    if (!editReceivedDate) {
      toast.push('Received date is required', 'error')
      return
    }
    if (editBillAmount + 0.0001 < editCoveredAmount) {
      toast.push(`Cannot save: new bill total Rs ${money(editBillAmount)} is below settled amount Rs ${money(editCoveredAmount)}. Edit or remove the payment first.`, 'error')
      return
    }
    updateM.mutate({
      id: selectedPurchaseId,
      payload: {
        party_id: editPartyId,
        invoice_number: editInvoiceNumber.trim(),
        invoice_date: editInvoiceDate,
        received_date: editReceivedDate,
        notes: editNotes.trim() || undefined,
        discount_amount: Number(editDiscountAmount || 0),
        gst_amount: Number(selectedPurchase?.gst_amount || 0),
        rounding_adjustment: Number(editRoundingAdjustment || 0),
      },
    })
  }

  function savePayment() {
    if (paymentContext !== 'draft' && !paymentPurchaseId) return
    if (purchasePaymentError) {
      toast.push(purchasePaymentError, 'error')
      return
    }
    const payload = {
      amount: purchasePaymentAmount,
      mode: paymentMode,
      bank_mode: purchasePaymentOnline > 0 ? paymentBankMode : undefined,
      transaction_id: purchasePaymentOnline > 0 && paymentBankMode === 'UPI' ? paymentTransactionId.trim() || undefined : undefined,
      cash_amount: purchasePaymentCash,
      online_amount: purchasePaymentOnline,
      txn_charges: purchasePaymentTxnCharges,
      note: paymentNote.trim(),
      paid_at: paymentDate,
      is_writeoff: paymentType === 'writeoff',
    }
    if (paymentContext === 'draft') {
      const draft: DraftPayment = {
        key: editingDraftPaymentKey || Math.random().toString(36).slice(2),
        ...payload,
        paid_at: paymentDate,
      }
      setDraftPayments((prev) => (
        editingDraftPaymentKey
          ? prev.map((payment) => (payment.key === editingDraftPaymentKey ? draft : payment))
          : [...prev, draft]
      ))
      resetPaymentForm()
      return
    }
    const supplierCreditCreated = paymentType === 'payment'
      ? round2(Math.max(0, purchasePaymentAmount - paymentAvailableAmount))
      : 0
    if (supplierCreditCreated > 0.01 && !window.confirm(
      `Bill outstanding is Rs ${money(paymentAvailableAmount)} and payment is Rs ${money(purchasePaymentAmount)}. ` +
      `Rs ${money(supplierCreditCreated)} will be saved as supplier credit from this bill. Continue?`,
    )) return
    const targetPaymentPurchaseId = Number(paymentPurchaseId)
    if (editingPayment) {
      updatePaymentM.mutate({ id: targetPaymentPurchaseId, paymentId: Number(editingPayment.id), payload })
    } else {
      addPaymentM.mutate({ id: targetPaymentPurchaseId, payload })
    }
  }

  async function saveItemReplacement() {
    if (!selectedPurchaseId) return
    const activeItems = filledDraftItems(editItems)
    if (activeItems.length === 0) {
      toast.push('Add at least one replacement purchase item', 'error')
      return
    }
    const cleanedItems = cleanItems(activeItems)
    if (cleanedItems.some((item) => !item.product_name)) {
      toast.push('Every replacement purchase item needs a product name', 'error')
      return
    }
    const missingExpiryIndex = cleanedItems.findIndex((item) => !item.expiry_date)
    if (missingExpiryIndex >= 0) {
      const missingItem = cleanedItems[missingExpiryIndex]
      setExpandedEditLines((prev) => ({ ...prev, [missingItem.key]: true }))
      toast.push(missingExpiryMessage(missingItem, missingExpiryIndex), 'error')
      return
    }
    if (cleanedItems.some((item) => Number(item.sealed_qty || 0) < 0 || Number(item.free_qty || 0) < 0)) {
      toast.push('Qty and free qty cannot be negative', 'error')
      return
    }
    if (cleanedItems.some((item) => lineTotalQty(item) <= 0)) {
      toast.push('Each replacement purchase item needs paid qty or free qty greater than 0', 'error')
      return
    }
    const preview = purchaseEditPreview(activeItems, selectedPurchase)
    const settled = round2(Number(selectedPurchase?.paid_amount || 0) + Number(selectedPurchase?.writeoff_amount || 0))
    if (preview.total + 0.0001 < settled) {
      toast.push(`Cannot save: new bill total Rs ${money(preview.total)} is below settled amount Rs ${money(settled)}. Edit or remove the payment first.`, 'error')
      return
    }
    try {
      const ok = await confirmNewProductNames(activeItems)
      if (!ok) return
    } catch (caught) {
      const err = requestError(caught)
      toast.push(String(err?.response?.data?.detail || err?.message || 'Could not check similar products'), 'error')
      return
    }
    replaceItemsM.mutate({
      id: selectedPurchaseId,
      items: purchasePayloadItems(activeItems),
    })
  }

  function saveQuickSupplier() {
    const cleanName = newSupplierName.trim()
    if (!cleanName) {
      toast.push('Supplier name is required', 'error')
      return
    }
    createSupplierM.mutate({
      name: cleanName,
      party_group: 'SUNDRY_CREDITOR',
      phone: newSupplierPhone.trim() || undefined,
      gst_number: newSupplierGst.trim() || undefined,
      opening_balance: 0,
      opening_balance_type: 'CR',
    })
  }

  function saveQuickCategory() {
    const cleanName = newCategoryName.trim()
    if (!cleanName) {
      toast.push('Category name is required', 'error')
      return
    }
    createCategoryM.mutate(cleanName)
  }

  function saveQuickBrand() {
    const cleanName = newBrandName.trim()
    if (!cleanName) {
      toast.push('Brand name is required', 'error')
      return
    }
    createBrandM.mutate(cleanName)
  }

  function openCategoryDialog(itemKey: string) {
    setCategoryTargetKey(itemKey)
    setNewCategoryName('')
    setCategoryDialogOpen(true)
  }

  function openBrandDialog(itemKey: string) {
    setBrandTargetKey(itemKey)
    setNewBrandName('')
    setBrandDialogOpen(true)
  }

  function itemEditor(
    draftItems: DraftItem[],
    setDraftItems: Dispatch<SetStateAction<DraftItem[]>>,
    editMode = false,
    options?: { freeOnly?: boolean },
  ) {
    const freeOnly = Boolean(options?.freeOnly)
    const savedRowCount = draftItems.filter(hasDraftItemContent).length
    const patchItem = freeOnly ? updateFreeStockItem : (editMode ? updateEditItem : updateItem)
    const expandedLines = freeOnly ? expandedFreeStockLines : (editMode ? expandedEditLines : expandedDraftLines)
    const setExpandedLines = freeOnly ? setExpandedFreeStockLines : (editMode ? setExpandedEditLines : setExpandedDraftLines)
    const editPreview = editMode ? purchaseEditPreview(draftItems, selectedPurchase) : null
    const draftSubtotal = editPreview?.subtotal ?? draftItems.reduce(
      (sum, item) => round2(sum + lineBaseTotal(item)),
      0,
    )
    const headerDiscount = editMode ? Number(selectedPurchase?.discount_amount || 0) : 0
    const headerGst = freeOnly ? 0 : (editPreview?.gst ?? invoiceGst(draftItems, headerDiscount))
    const headerRoundOff = editMode ? Number(selectedPurchase?.rounding_adjustment || 0) : 0
    const draftBillTotal = editPreview?.total ?? round2(draftSubtotal - headerDiscount + headerGst + headerRoundOff)
    const draftCovered = editMode ? Number(selectedPurchase?.paid_amount || 0) + Number(selectedPurchase?.writeoff_amount || 0) : 0
    const setActiveSearchCategory = (item: DraftItem) => {
      const categoryId = item.category_id ? Number(item.category_id) : null
      setProductSearchCategoryId(categoryId)
      setInventorySearchCategoryId(categoryId)
    }
    const optionMetaText = (showCategory: boolean, categoryId?: number | null, rackNumber?: number | null, mrp?: number | null) => {
      const parts = []
      if (showCategory) {
        parts.push(categoryId ? categoryNameById.get(Number(categoryId)) || `Category #${categoryId}` : 'Uncategorized')
      }
      parts.push(`Rack ${Number(rackNumber || 0)}`)
      if (mrp !== undefined && mrp !== null) parts.push(`MRP ${money(Number(mrp || 0))}`)
      return parts.join(' | ')
    }
    const patchSharedProductFields = (itemKey: string, patch: Partial<DraftItem>) => {
      setDraftItems((prev) => {
        const source = prev.find((row) => row.key === itemKey)
        if (!source) return prev
        const groupKey = source.batch_group_key || source.key
        return prev.map((row) => ((row.batch_group_key || row.key) === groupKey ? { ...row, ...patch } : row))
      })
    }
    const applyPickedProduct = (itemKey: string, product: Product | null) => {
      if (!product) return
      patchSharedProductFields(itemKey, {
        existing_inventory_item_id: undefined,
        existing_stock_movement_id: undefined,
        product_id: product.id,
        product_name: product.name,
        alias: product.alias || '',
        brand: product.brand || '',
        category_id: product.category_id ?? undefined,
        rack_number: product.default_rack_number || 0,
        loose_sale_enabled: product.loose_sale_enabled,
        parent_unit_name: product.parent_unit_name || '',
        child_unit_name: product.child_unit_name || '',
        conversion_qty: product.default_conversion_qty ?? undefined,
      })
      if (!editMode && !freeOnly) setInventorySearch(product.name)
    }
    const addExpiryBatch = (source: DraftItem) => {
      const next = cloneItemForNewExpiry(source, copyExpiryPrices)
      const groupKey = source.batch_group_key || source.key
      setDraftItems((prev) => {
        const sourceIndex = prev.findIndex((row) => row.key === source.key)
        if (sourceIndex < 0) return [...prev, next]
        const grouped = prev.map((row) => (row.key === source.key ? { ...row, batch_group_key: groupKey } : row))
        return [
          ...grouped.slice(0, sourceIndex + 1),
          next,
          ...grouped.slice(sourceIndex + 1),
        ]
      })
      setExpandedLines((prev) => ({ ...prev, [source.key]: true, [groupKey]: true, [next.key]: true }))
    }
    const batchTotals = (row: DraftItem) => {
      const subtotal = lineBaseTotal(row)
      const gst = lineGstAmount(row)
      return {
        subtotal,
        gst,
        total: round2(subtotal + gst),
        inward: lineTotalQty(row),
      }
    }
    const batchSummaryPills = (row: DraftItem) => {
      const totals = batchTotals(row)
      const pillSx = {
        borderRadius: 1,
        bgcolor: 'background.paper',
        '& .MuiChip-label': { px: 1 },
      }
      return (
        <Stack direction="row" gap={0.75} flexWrap="wrap" sx={{ mt: 1 }}>
          <Chip size="small" label={`Subtotal ${money(totals.subtotal)}`} variant="outlined" sx={{ ...pillSx, borderColor: '#cfd8d3' }} />
          <Chip size="small" label={`GST ${money(totals.gst)}`} variant="outlined" sx={{ ...pillSx, color: '#1d4f91', borderColor: '#9ec5f8', bgcolor: '#f4f8ff' }} />
          <Chip size="small" label={`Total ${money(totals.total)}`} variant="outlined" sx={{ ...pillSx, color: '#1f6b4a', borderColor: '#9bc3ad', bgcolor: '#f4faf6' }} />
          <Chip size="small" label={`Inward ${totals.inward}`} variant="outlined" sx={{ ...pillSx, borderColor: '#d4d4d4', bgcolor: '#fafafa' }} />
        </Stack>
      )
    }
    const removeBatch = (batchKey: string) => {
      const fallback = freeOnly ? makeFreeStockItem() : makeEmptyItem()
      setDraftItems((prev) => {
        const next = prev.filter((row) => row.key !== batchKey)
        if (next.length > 0) return next
        return [fallback]
      })
      setExpandedLines((expanded) => ({ ...expanded, [fallback.key]: true }))
    }
    const removeProductGroup = (removeGroupKey: string) => {
      const fallback = freeOnly ? makeFreeStockItem() : makeEmptyItem()
      setDraftItems((prev) => {
        const next = prev.filter((row) => (row.batch_group_key || row.key) !== removeGroupKey)
        if (next.length > 0) return next
        return [fallback]
      })
      setExpandedLines((expanded) => ({ ...expanded, [fallback.key]: true }))
    }
    const renderBatchBlock = (batch: DraftItem, batchIndex: number, groupCount: number) => (
      <Grid item xs={12} key={batch.key}>
        <Box sx={{ p: 1, border: '1px solid', borderColor: '#e2e9e5', borderRadius: 1, bgcolor: '#fcfdfc' }}>
          <Stack direction="row" justifyContent="space-between" alignItems="center" gap={1} sx={{ mb: 0.75 }}>
            <Typography variant="caption" color="text.secondary" fontWeight={800}>
              Batch {batchIndex + 1}
            </Typography>
            <Button
              color="error"
              size="small"
              variant="text"
              onClick={() => removeBatch(batch.key)}
              sx={{ minHeight: 24, py: 0, px: 0.5 }}
            >
              {groupCount > 1 ? 'Remove Expiry' : 'Remove'}
            </Button>
          </Stack>
          <Grid container spacing={0.75} alignItems="center">
            <Grid item xs={6} md={1.6}>
              <TextField size="small" label="Expiry" type="date" value={batch.expiry_date || ''} onChange={(e) => patchItem(batch.key, { expiry_date: e.target.value })} InputLabelProps={{ shrink: true }} required fullWidth />
            </Grid>
            <Grid item xs={6} md={1}>
              <TextField size="small" label="Rack" type="number" value={batch.rack_number ?? 0} onChange={(e) => patchItem(batch.key, { rack_number: Number(e.target.value) })} fullWidth />
            </Grid>
            {!freeOnly ? (
              <Grid item xs={6} md={1}>
                <TextField size="small" label="Paid Qty" type="number" value={batch.sealed_qty} onChange={(e) => patchItem(batch.key, { sealed_qty: Number(e.target.value) })} fullWidth />
              </Grid>
            ) : null}
            <Grid item xs={6} md={1}>
              <TextField size="small" label={freeOnly ? 'Free Qty' : 'Free'} type="number" value={batch.free_qty || 0} onChange={(e) => patchItem(batch.key, { free_qty: Number(e.target.value) })} fullWidth />
            </Grid>
            <Grid item xs={6} md={1.2}>
              <TextField size="small" label="MRP" type="number" value={batch.mrp} onChange={(e) => patchItem(batch.key, { mrp: Number(e.target.value) })} fullWidth />
            </Grid>
            {!freeOnly ? (
              <>
                <Grid item xs={6} md={1.2}>
                  <TextField size="small" label="Rate" type="number" value={batch.cost_price} onChange={(e) => patchItem(batch.key, { cost_price: Number(e.target.value) })} fullWidth />
                </Grid>
                <Grid item xs={6} md={1.2}>
                  <TextField size="small" label="Discount 1 %" type="number" value={batch.discount_percent || 0} inputProps={{ min: 0, max: 100, step: 0.01 }} onChange={(e) => patchItem(batch.key, { discount_percent: Number(e.target.value) })} fullWidth />
                </Grid>
                <Grid item xs={6} md={1.2}>
                  <TextField size="small" label="Discount 2 %" type="number" value={batch.additional_discount_percent || 0} inputProps={{ min: 0, max: 100, step: 0.01 }} onChange={(e) => patchItem(batch.key, { additional_discount_percent: Number(e.target.value) })} fullWidth />
                </Grid>
                <Grid item xs={6} md={1.2}>
                  <TextField size="small" label="Discount 3 %" type="number" value={batch.other_discount_percent || 0} inputProps={{ min: 0, max: 100, step: 0.01 }} onChange={(e) => patchItem(batch.key, { other_discount_percent: Number(e.target.value) })} fullWidth />
                </Grid>
                <Grid item xs={6} md={1.2}>
                  <TextField size="small" label="Scheme Discount %" type="number" value={batch.scheme_discount_percent || 0} inputProps={{ min: 0, max: 100, step: 0.01 }} onChange={(e) => patchItem(batch.key, { scheme_discount_percent: Number(e.target.value) })} fullWidth />
                </Grid>
                <Grid item xs={6} md={1.5}>
                  <TextField size="small" label="Scheme Note" placeholder="e.g. 5+1" value={batch.discount_note || ''} onChange={(e) => patchItem(batch.key, { discount_note: e.target.value })} inputProps={{ maxLength: 80 }} fullWidth />
                </Grid>
                <Grid item xs={6} md={1.2}>
                  <TextField size="small" label="GST %" type="number" value={batch.gst_percent || 0} inputProps={{ min: 0, max: 100, step: 0.01 }} onChange={(e) => patchItem(batch.key, { gst_percent: Number(e.target.value) })} fullWidth />
                </Grid>
                <Grid item xs={6} md={1.2}>
                  <TextField size="small" label="Round Off (+/-)" type="number" value={batch.rounding_adjustment ?? 0} onChange={(e) => patchItem(batch.key, { rounding_adjustment: e.target.value })} fullWidth />
                </Grid>
              </>
            ) : null}
            <Grid item xs={12} md={freeOnly ? 2 : 12}>
              {freeOnly ? (
                <Typography variant="caption" color="text.secondary">Inward {Number(batch.sealed_qty || 0) + Number(batch.free_qty || 0)}</Typography>
              ) : batchSummaryPills(batch)}
            </Grid>
          </Grid>
        </Box>
      </Grid>
    )
    return (
      <Paper variant="outlined" sx={{ overflow: 'hidden', borderRadius: 1, borderColor: '#dce6df', boxShadow: 'none' }}>
        <Stack
          direction={{ xs: 'column', md: 'row' }}
          justifyContent="space-between"
          alignItems={{ md: 'center' }}
          gap={1}
          sx={{ px: 1.25, py: 0.85, bgcolor: '#f7faf8', borderBottom: '1px solid', borderColor: '#dce6df' }}
        >
          <Box>
            <Typography variant="subtitle1" fontWeight={700}>{freeOnly ? 'Free Stock Items' : 'Purchase Items'}</Typography>
            <Typography variant="caption" color="text.secondary">
              {freeOnly
                ? `${draftItems.length} item${draftItems.length === 1 ? '' : 's'} · Pure free stock · No supplier balance`
                : `${savedRowCount} batch${savedRowCount === 1 ? '' : 'es'} · Items net ${money(draftSubtotal)} · Free qty reduces average rate`}
            </Typography>
          </Box>
          <Stack direction="row" gap={1} alignItems="center" flexWrap="wrap">
            {!editMode && !freeOnly ? (
              <>
                <Button
                  size="small"
                  onClick={() => setExpandedLines({})}
                >
                  Collapse all
                </Button>
                <Button
                  size="small"
                  onClick={() => setExpandedLines(Object.fromEntries(draftItems.map((row) => [row.batch_group_key || row.key, true])))}
                >
                  Expand all
                </Button>
              </>
            ) : null}
            {!freeOnly ? (
              <FormControlLabel
                control={<Checkbox size="small" checked={copyExpiryPrices} onChange={(e) => setCopyExpiryPrices(e.target.checked)} />}
                label="Copy prices"
                sx={{ m: 0 }}
              />
            ) : null}
            {editMode || freeOnly ? (
              <Button
                variant="outlined"
                startIcon={<AddIcon />}
                onClick={() => {
                  const next = freeOnly ? makeFreeStockItem() : makeEmptyItem()
                  setDraftItems((prev) => [...prev, next])
                  setExpandedLines((prev) => ({ ...prev, [next.key]: true }))
                }}
              >
                Add Product
              </Button>
            ) : (
              <Chip size="small" variant="outlined" label="Auto rows" />
            )}
          </Stack>
        </Stack>

        <Stack divider={<Divider flexItem sx={{ borderColor: '#e6ece8' }} />} sx={{ p: 0 }}>
          {draftItems.map((item, index) => {
            const groupKey = item.batch_group_key || item.key
            const firstGroupIndex = draftItems.findIndex((row) => (row.batch_group_key || row.key) === groupKey)
            if (firstGroupIndex !== index) return null
            const groupItems = draftItems.filter((row) => (row.batch_group_key || row.key) === groupKey)
            const groupPaidQty = groupItems.reduce((sum, row) => sum + Number(row.sealed_qty || 0), 0)
            const groupFreeQty = groupItems.reduce((sum, row) => sum + Number(row.free_qty || 0), 0)
            const groupTotal = groupItems.reduce((sum, row) => round2(sum + lineBaseTotal(row)), 0)
            const groupGst = groupItems.reduce((sum, row) => round2(sum + lineGstAmount(row)), 0)
            const groupGrandTotal = round2(groupTotal + groupGst)
            const isExpanded = Boolean(expandedLines[groupKey] || groupItems.some((row) => expandedLines[row.key]))
            return (
            <Box key={item.key} sx={{ bgcolor: isExpanded ? '#ffffff' : '#fafafa' }}>
              <Stack gap={1.25}>
                <Stack
                  direction="row"
                  justifyContent="space-between"
                  alignItems="center"
                  gap={0.75}
                  sx={{ px: 1, py: 0.5, minHeight: 42, bgcolor: '#fbfdfb', borderLeft: '3px solid', borderLeftColor: 'primary.main' }}
                >
                  <Stack gap={0.25} sx={{ minWidth: 0, flex: 1 }}>
                    <Typography variant="subtitle2" fontWeight={800} sx={{ lineHeight: 1.25 }}>
                      Item {index + 1} · {item.product_name || 'New purchase item'}
                    </Typography>
                    <Typography variant="caption" color="text.secondary">
                      {[
                        `${groupItems.length} ${groupItems.length === 1 ? 'expiry' : 'expiries'}`,
                        !freeOnly ? `Paid ${groupPaidQty}` : '',
                        `Free ${groupFreeQty}`,
                        item.existing_inventory_item_id
                          ? `Linked stock #${item.existing_inventory_item_id}${item.existing_stock_movement_id ? ` / In #${item.existing_stock_movement_id}` : ''}`
                          : '',
                      ].filter(Boolean).join(' · ')}
                    </Typography>
                  </Stack>
                  {!freeOnly ? (
                    <Stack
                      direction="row"
                      gap={1.5}
                      flexShrink={0}
                      sx={{ px: 1, py: 0.5, color: 'text.secondary', bgcolor: '#ffffff', border: '1px solid', borderColor: '#e0e8e3', borderRadius: 1 }}
                    >
                      <Box>
                        <Typography variant="caption" display="block">Subtotal</Typography>
                        <Typography variant="body2" color="text.primary" fontWeight={700}>{money(groupTotal)}</Typography>
                      </Box>
                      <Box>
                        <Typography variant="caption" display="block">GST</Typography>
                        <Typography variant="body2" color="text.primary" fontWeight={700}>{money(groupGst)}</Typography>
                      </Box>
                      <Box>
                        <Typography variant="caption" display="block">Total</Typography>
                        <Typography variant="body2" color="text.primary" fontWeight={800}>{money(groupGrandTotal)}</Typography>
                      </Box>
                    </Stack>
                  ) : null}
                  <Stack direction="row" gap={0.5} flexShrink={0}>
                    <Button
                      size="small"
                      variant="text"
                      onClick={() => setExpandedLines((prev) => ({ ...prev, [groupKey]: !(prev[groupKey] || prev[item.key]) }))}
                      sx={{ minWidth: 30, px: 0.5 }}
                    >
                      {isExpanded ? '−' : '+'}
                    </Button>
                    {!freeOnly ? (
                      <Button size="small" variant="text" onClick={() => addExpiryBatch(item)} sx={{ px: 0.75, minWidth: 0 }}>
                        + Expiry
                      </Button>
                    ) : null}
                    <Button
                      color="error"
                      size="small"
                      variant="text"
                      onClick={() => removeProductGroup(groupKey)}
                      aria-label={`Remove item ${index + 1}`}
                      sx={{ minWidth: 30, px: 0.5 }}
                    >
                      <DeleteIcon fontSize="small" />
                    </Button>
                  </Stack>
                </Stack>
                {isExpanded ? (
                <Box sx={{ px: 1, pb: 0.9 }}>
                <Grid container spacing={0.9} alignItems="center">
                  <Grid item xs={12} md={3}>
                    <Stack direction="row" gap={1}>
                      <TextField size="small" select label="Category" value={item.category_id ?? ''} onChange={(e) => patchSharedProductFields(item.key, { category_id: e.target.value ? Number(e.target.value) : undefined })} fullWidth>
                        <MenuItem value="">All Categories</MenuItem>
                        {categories.map((category) => (
                          <MenuItem key={category.id} value={category.id}>{category.name}</MenuItem>
                        ))}
                      </TextField>
                      <Button
                          size="small"
                          variant="outlined"
                          onClick={() => openCategoryDialog(item.key)}
                          sx={{ minWidth: 0, px: 1 }}
                        >
                          New
                        </Button>
                    </Stack>
                  </Grid>
                  
                  <Grid item xs={12} md={3.5}>
                    <Autocomplete
                      size="small"
                      options={products}
                      loading={canSearchProducts && productsQ.isLoading}
                      getOptionLabel={(option) => {
                        return `${option.name}${option.brand ? ` | ${option.brand}` : ''}`
                      }}
                      filterOptions={(options) => options}
                      noOptionsText={canSearchProducts ? 'No products found' : PRODUCT_SEARCH_PROMPT}
                      onOpen={() => setActiveSearchCategory(item)}
                      onFocus={() => setActiveSearchCategory(item)}
                      onInputChange={(_, value, reason) => {
                        if (reason === 'input') {
                          setActiveSearchCategory(item)
                          setProductSearch(value)
                        }
                        if (reason === 'clear' || reason === 'reset') {
                          setActiveSearchCategory(item)
                          setProductSearch('')
                        }
                      }}
                      onChange={(_, value) => applyPickedProduct(item.key, value)}
                      renderOption={(props, option) => {
                        return (
                          <li {...props} key={option.id}>
                            <Stack gap={0.25} sx={{ width: '100%' }}>
                              <Stack direction="row" gap={1} alignItems="center" flexWrap="wrap">
                                <Typography variant="body2" fontWeight={700}>{option.name}</Typography>
                                {option.brand ? <Chip size="small" label={option.brand} variant="outlined" /> : null}
                              </Stack>
                              <Typography variant="caption" color="text.secondary">
                                {optionMetaText(!item.category_id, option.category_id, option.default_rack_number, option.printed_price)}
                              </Typography>
                            </Stack>
                          </li>
                        )
                      }}
                      renderInput={(params) => <TextField {...params} label="Pick Product" fullWidth />}
                    />
                  </Grid>
                  {!freeOnly ? (
                    <Grid item xs={12} md={4}>
                      <Autocomplete
                        size="small"
                        options={inventoryBatches}
                        loading={canSearchInventoryBatches && inventoryBatchesQ.isLoading}
                        filterOptions={(options) => options}
                        value={
                          inventoryBatches.find((entry) => Number(entry.movement_id) === Number(item.existing_stock_movement_id)) ||
                          inventoryBatches.find((entry) => Number(entry.item_id) === Number(item.existing_inventory_item_id)) ||
                          null
                        }
                        isOptionEqualToValue={(option, value) => Number(option.movement_id) === Number(value.movement_id)}
                        getOptionLabel={incomingEntryLabel}
                        noOptionsText={canSearchInventoryBatches ? 'No batches found' : PRODUCT_SEARCH_PROMPT}
                        onOpen={() => setActiveSearchCategory(item)}
                        onFocus={() => setActiveSearchCategory(item)}
                        onInputChange={(_, value, reason) => {
                          if (reason === 'input') {
                            setActiveSearchCategory(item)
                            setInventorySearch(value)
                          }
                          if (reason === 'clear') {
                            setActiveSearchCategory(item)
                            setInventorySearch('')
                          }
                        }}
                        onChange={(_, value) => {
                          if (value) applyExistingInventory(item.key, value, editMode)
                          else patchItem(item.key, { existing_inventory_item_id: undefined, existing_stock_movement_id: undefined })
                        }}
                        renderOption={(props, option) => (
                          <li {...props} key={option.movement_id}>
                            <Stack gap={0.25} sx={{ width: '100%' }}>
                              <Stack direction="row" gap={1} alignItems="center" flexWrap="wrap">
                                <Typography variant="body2" fontWeight={700}>#{option.item_id}</Typography>
                                <Chip size="small" color="success" label={`+${Number(option.delta || 0)}`} />
                                <Typography variant="body2">{option.name}{option.brand ? ` | ${option.brand}` : ''}</Typography>
                              </Stack>
                              <Typography variant="caption" color="text.secondary">
                                {[
                                  !item.category_id ? categoryNameById.get(Number(option.category_id || 0)) || (option.category_id ? `Category #${option.category_id}` : 'Uncategorized') : '',
                                  `Rack ${Number(option.rack_number || 0)}`,
                                  `Incoming ${fmtDate(option.incoming_at)}`,
                                  `Exp ${option.expiry_date || '-'}`,
                                  `MRP ${money(option.mrp)}`,
                                  `Current ${Number(option.stock || 0)}`,
                                  movementReasonLabel(option.reason),
                                ].filter(Boolean).join(' | ')}
                              </Typography>
                            </Stack>
                          </li>
                        )}
                        renderInput={(params) => (
                        <TextField
                          {...params}
                          label="Link Existing Stock"
                          fullWidth
                          sx={{
                            "& .MuiInputLabel-root": {
                              color: "#b45309",
                            },
                            "& .MuiInputLabel-root.Mui-focused": {
                              color: "#b45309",
                            },
                          }}
                        />
                      )}
                      />
                    </Grid>
                  ) : null}
                  <Grid item xs={12} md={3.5}>
                    <TextField size="small" label="Product Name" value={item.product_name} onChange={(e) => patchSharedProductFields(item.key, { product_name: e.target.value, product_id: undefined, existing_inventory_item_id: undefined, existing_stock_movement_id: undefined })} fullWidth />
                  </Grid>
                  <Grid item xs={12} md={2}>
                    <Stack direction="row" gap={1}>
                      <Autocomplete
                        freeSolo
                        size="small"
                        options={brandNames}
                        value={item.brand || ''}
                        onChange={(_, value) => patchSharedProductFields(item.key, { brand: typeof value === 'string' ? value : value || '', product_id: undefined, existing_inventory_item_id: undefined, existing_stock_movement_id: undefined })}
                        onInputChange={(_, value, reason) => {
                          if (reason === 'input' || reason === 'clear') {
                            patchSharedProductFields(item.key, { brand: value, product_id: undefined, existing_inventory_item_id: undefined, existing_stock_movement_id: undefined })
                          }
                        }}
                        renderInput={(params) => <TextField {...params} label="Brand" fullWidth />}
                        sx={{ flex: 1 }}
                      />
                      <Button size="small" variant="outlined" onClick={() => openBrandDialog(item.key)} sx={{ minWidth: 0, px: 1 }}>
                        New
                      </Button>
                    </Stack>
                  </Grid>
                  <Grid item xs={12} md={1.5}>
                    <TextField size="small" label="Alias" value={item.alias || ''} onChange={(e) => patchSharedProductFields(item.key, { alias: e.target.value })} fullWidth />
                  </Grid>

                  <Grid item xs={12}>
                    <Stack gap={0.75}>
                      <FormControlLabel
                        control={<Checkbox size="small" checked={Boolean(item.loose_sale_enabled)} onChange={(e) => patchSharedProductFields(item.key, { loose_sale_enabled: e.target.checked })} />}
                        label="Loose sale"
                        sx={{ m: 0, minHeight: 28, '& .MuiFormControlLabel-label': { fontSize: '0.8rem' } }}
                      />
                      {item.loose_sale_enabled && (
                        <Grid container spacing={0.75}>
                          <Grid item xs={12} md={4}>
                            <TextField size="small" label="Parent Unit" value={item.parent_unit_name || ''} onChange={(e) => patchSharedProductFields(item.key, { parent_unit_name: e.target.value })} fullWidth />
                          </Grid>
                          <Grid item xs={12} md={4}>
                            <TextField size="small" label="Child Unit" value={item.child_unit_name || ''} onChange={(e) => patchSharedProductFields(item.key, { child_unit_name: e.target.value })} fullWidth />
                          </Grid>
                          <Grid item xs={12} md={4}>
                            <TextField size="small" label="Conversion Qty" type="number" value={item.conversion_qty || ''} onChange={(e) => patchSharedProductFields(item.key, { conversion_qty: e.target.value ? Number(e.target.value) : undefined })} fullWidth />
                          </Grid>
                        </Grid>
                      )}
                    </Stack>
                  </Grid>
                  {groupItems.map((batch, batchIndex) => renderBatchBlock(batch, batchIndex, groupItems.length))}
                </Grid>
                </Box>
                ) : null}
              </Stack>
            </Box>
            )
          })}
        </Stack>
        {editMode ? (
          <Box sx={{ p: 2, borderTop: '1px solid', borderColor: 'divider', bgcolor: 'rgba(31,107,74,0.03)' }}>
            <Grid container spacing={2} alignItems="center">
              <Grid item xs={6} md={2}>
                <Typography variant="caption" color="text.secondary">Items Net</Typography>
                <Typography fontWeight={800}>{money(draftSubtotal)}</Typography>
              </Grid>
              <Grid item xs={6} md={2}>
                <Typography variant="caption" color="text.secondary">Header Discount (Rs)</Typography>
                <Typography fontWeight={800}>{money(headerDiscount)}</Typography>
              </Grid>
              <Grid item xs={6} md={2}>
                <Typography variant="caption" color="text.secondary">GST</Typography>
                <Typography fontWeight={800}>{money(headerGst)}</Typography>
              </Grid>
              <Grid item xs={6} md={2}>
                <Typography variant="caption" color="text.secondary">Round Off (+/-)</Typography>
                <Typography fontWeight={800}>{money(headerRoundOff)}</Typography>
              </Grid>
              <Grid item xs={6} md={2}>
                <Typography variant="caption" color="text.secondary">Bill Amount</Typography>
                <Typography variant="h6" fontWeight={900}>{money(draftBillTotal)}</Typography>
              </Grid>
              <Grid item xs={6} md={2}>
                <Typography variant="caption" color="text.secondary">Outstanding</Typography>
                <Typography fontWeight={900} color={draftBillTotal < draftCovered - 0.0001 ? 'error.main' : 'text.primary'}>
                  {money(draftBillTotal - draftCovered)}
                </Typography>
              </Grid>
            </Grid>
          </Box>
        ) : null}
      </Paper>
    )
  }

  return (
    <Stack
      gap={2}
      onFocusCapture={(event) => {
        const input = event.target as HTMLInputElement
        if (input.type !== 'number' || input.value.trim() === '' || Number(input.value) !== 0) return
        window.requestAnimationFrame(() => input.select())
      }}
    >
      {!addOpen && !freeStockOpen && !editItemsOpen ? (
      <>
      <Stack direction={{ xs: 'column', md: 'row' }} justifyContent="space-between" gap={2}>
        <Box>
          <Typography variant="h5">Purchase Desk</Typography>
          <Typography variant="body2" color="text.secondary">
            Supplier purchases, inward stock, free-item cost averaging, and settlement in one place.
          </Typography>
        </Box>
        <Stack direction="row" gap={1} flexWrap="wrap" justifyContent={{ md: 'flex-end' }}>
          <Button variant="outlined" startIcon={<Inventory2OutlinedIcon />} onClick={openFreeStock}>Add Free Stock</Button>
          <Button variant="contained" onClick={openAddPurchase}>Add Purchase</Button>
        </Stack>
      </Stack>

      <Paper sx={{ p: 2 }}>
        <Grid container spacing={2}>
          <Grid item xs={12} md={4}>
            <TextField select label="Supplier" value={filterPartyId ?? ''} onChange={(e) => setFilterPartyId(e.target.value ? Number(e.target.value) : null)} fullWidth>
              <MenuItem value="">All</MenuItem>
              {suppliers.map((supplier) => (
                <MenuItem key={supplier.id} value={supplier.id}>{supplier.name}</MenuItem>
              ))}
            </TextField>
          </Grid>
          <Grid item xs={12} md={2.5}>
            <TextField label="From" type="date" value={filterFromDate} onChange={(e) => setFilterFromDate(e.target.value)} InputLabelProps={{ shrink: true }} fullWidth />
          </Grid>
          <Grid item xs={12} md={2.5}>
            <TextField label="To" type="date" value={filterToDate} onChange={(e) => setFilterToDate(e.target.value)} InputLabelProps={{ shrink: true }} fullWidth />
          </Grid>
          <Grid item xs={12} md={3}>
            <Stack direction="row" gap={1} justifyContent={{ md: 'flex-end' }}>
              <Button variant="outlined" onClick={resetFilters}>Reset Filters</Button>
              <Button variant="outlined" startIcon={<Inventory2OutlinedIcon />} onClick={openFreeStock}>Free Stock</Button>
              <Button variant="contained" onClick={openAddPurchase}>Add</Button>
            </Stack>
          </Grid>
        </Grid>
      </Paper>

      <Paper sx={{ p: 2 }}>
        <Stack direction={{ xs: 'column', md: 'row' }} justifyContent="space-between" gap={1} sx={{ mb: 1.5 }}>
          <Typography variant="subtitle1" fontWeight={700}>Purchase List</Typography>
          <Typography variant="body2" color="text.secondary">{purchases.length} entries</Typography>
        </Stack>
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} flexWrap="wrap" useFlexGap sx={{ mb: 1.5 }}>
          <Chip label={`Purchase Value ${money(purchases.reduce((sum, row) => sum + Number(row.total_amount || 0), 0))}`} />
          <Chip label={`Returns ${money(purchases.reduce((sum, row) => sum + Number(row.return_total || 0), 0))}`} color="secondary" />
          <Chip label={`Cash Paid ${money(purchases.reduce((sum, row) => sum + Number(row.cash_paid_amount || 0), 0))}`} color="success" />
          <Chip label={`Credit Applied ${money(purchases.reduce((sum, row) => sum + Number(row.supplier_credit_applied || 0), 0))}`} color="info" variant="outlined" />
          <Chip label={`Outstanding ${money(purchases.reduce((sum, row) => sum + Math.max(0, Number(row.net_amount ?? row.total_amount ?? 0) - Number(row.paid_amount || 0) - Number(row.writeoff_amount || 0)), 0))}`} color="warning" />
        </Stack>
        <Box sx={{ overflowX: 'auto' }}>
          <table className="table">
            <thead>
              <tr>
                <th>ID</th>
                <th>Supplier</th>
                <th>Invoice</th>
                <th>Invoice Date</th>
                <th>Received Date</th>
                <th>Total</th>
                <th>Returns</th>
                <th>Net</th>
                <th>Settled</th>
                <th>Write-off</th>
                <th>Status</th>
                <th>Payments</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {purchases.map((purchase) => {
                const activePayments = (purchase.payments || []).filter((payment) => !payment.is_deleted)
                return (
                  <tr key={purchase.id} onDoubleClick={() => openDetail(Number(purchase.id))} style={{ cursor: 'pointer' }}>
                    <td>{purchase.id}</td>
                    <td>{supplierNameFor(Number(purchase.party_id))}</td>
                    <td>{purchase.invoice_number}</td>
                    <td>{purchase.invoice_date}</td>
                    <td>{purchase.received_date || purchase.invoice_date}</td>
                    <td>{money(purchase.total_amount)}</td>
                    <td>{money(purchase.return_total || 0)}</td>
                    <td>{money(purchase.net_amount ?? purchase.total_amount)}</td>
                    <td>{money(purchase.paid_amount)}</td>
                    <td>{money(purchase.writeoff_amount)}</td>
                    <td>{purchase.payment_status}</td>
                    <td>
                      <Button size="small" startIcon={<PaymentsIcon />} onClick={() => setPaymentHistoryPurchaseId(Number(purchase.id))}>
                        History ({activePayments.length})
                      </Button>
                    </td>
                    <td>
                      <Button size="small" onClick={() => openDetail(Number(purchase.id))}>Open</Button>
                    </td>
                  </tr>
                )
              })}
              {purchases.length === 0 && (
                <tr>
                  <td colSpan={10}>
                    <Box p={2} color="text.secondary">No purchases found.</Box>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </Box>
      </Paper>
      </>
      ) : null}

      <Dialog open={Boolean(paymentHistoryPurchaseId)} onClose={() => setPaymentHistoryPurchaseId(null)} fullWidth maxWidth="lg">
        <DialogTitle>
          <Stack direction={{ xs: 'column', md: 'row' }} justifyContent="space-between" alignItems={{ md: 'center' }} gap={1}>
            <Box>
              <Typography variant="h6">Payment / Write-off History</Typography>
              <Typography variant="body2" color="text.secondary">
                {paymentHistoryPurchase
                  ? `${supplierNameFor(Number(paymentHistoryPurchase.party_id))} | Invoice ${paymentHistoryPurchase.invoice_number}`
                  : 'Purchase payment records'}
              </Typography>
            </Box>
            {paymentHistoryPurchase ? (
              <Stack direction="row" gap={1} alignItems="center">
                <Chip label={`Outstanding ${money(Math.max(0, Number(paymentHistoryPurchase.net_amount ?? paymentHistoryPurchase.total_amount ?? 0) - Number(paymentHistoryPurchase.paid_amount || 0) - Number(paymentHistoryPurchase.writeoff_amount || 0)))}`} color="warning" variant="outlined" />
                <Button
                  variant="contained"
                  size="small"
	                  startIcon={<PaymentsIcon />}
	                  onClick={() => openPaymentDialog(paymentHistoryPurchase)}
	                >
	                  Add Payment / Overpayment / Write-off
                </Button>
              </Stack>
            ) : null}
          </Stack>
        </DialogTitle>
        <DialogContent dividers>
          <Box sx={{ overflowX: 'auto' }}>
            <table className="table">
              <thead>
                <tr>
                  <th>When</th>
                  <th>Type</th>
                  <th>Mode</th>
                  <th>Cash</th>
                  <th>Online</th>
                  <th>Bank</th>
                  <th>Txn ID</th>
                  <th>Charges</th>
                  <th>Amount</th>
                  <th>Note</th>
                  <th>Status</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {(paymentHistoryPurchase?.payments || []).map((payment) => (
                  <tr key={payment.id} style={{ opacity: payment.is_deleted ? 0.6 : 1 }}>
                    <td>{fmtDateTime(payment.paid_at)}</td>
                    <td>
                      {paymentHistoryPurchase ? (
                        <Link
                          component="button"
                          underline="hover"
                          onClick={() => openPaymentInPurchasePopup(Number(paymentHistoryPurchase.id), Number(payment.id))}
                          sx={{ fontWeight: 700 }}
                        >
                          {payment.is_writeoff ? `Write-off #${payment.id}` : payment.is_supplier_credit ? `Supplier Credit #${payment.id}` : `Payment #${payment.id}`}
                        </Link>
                      ) : payment.is_writeoff ? `Write-off #${payment.id}` : payment.is_supplier_credit ? `Supplier Credit #${payment.id}` : `Payment #${payment.id}`}
                    </td>
                    <td>{payment.is_writeoff ? '-' : paymentModeLabel(payment.mode)}</td>
                    <td>{payment.is_writeoff ? '-' : money(payment.cash_amount || 0)}</td>
                    <td>{payment.is_writeoff ? '-' : money(payment.online_amount || 0)}</td>
                    <td>{!payment.is_writeoff && Number(payment.online_amount || 0) > 0 ? bankModeLabel(payment.bank_mode || 'UPI') : '-'}</td>
                    <td>{!payment.is_writeoff && payment.transaction_id ? payment.transaction_id : '-'}</td>
                    <td>{!payment.is_writeoff && Number(payment.txn_charges || 0) > 0 ? money(payment.txn_charges) : '-'}</td>
                    <td>{money(payment.amount)}</td>
                    <td>{payment.note || '-'}</td>
                    <td>{payment.is_deleted ? <Chip size="small" label="Deleted" /> : <Chip size="small" color="success" variant="outlined" label="Active" />}</td>
                    <td>
                      <Stack direction="row" gap={1}>
                        {payment.is_deleted ? (
                          <Button
                            size="small"
                            variant="outlined"
                            disabled={!paymentHistoryPurchase || restorePaymentM.isPending}
                            onClick={() => paymentHistoryPurchase && restorePaymentM.mutate({ id: Number(paymentHistoryPurchase.id), paymentId: Number(payment.id) })}
                          >
                            Restore
                          </Button>
                        ) : (
                          <>
                            <Button size="small" variant="outlined" disabled={!paymentHistoryPurchase || payment.is_supplier_credit} onClick={() => paymentHistoryPurchase && openEditPaymentDialog(paymentHistoryPurchase, payment)}>
                              Edit
                            </Button>
                            <Button
                              size="small"
                              color="error"
                              variant="outlined"
                              disabled={!paymentHistoryPurchase}
                              onClick={() => paymentHistoryPurchase && setDeletePaymentTarget({ purchase: paymentHistoryPurchase, payment })}
                            >
                              Delete
                            </Button>
                          </>
                        )}
                      </Stack>
                    </td>
                  </tr>
                ))}
                {(paymentHistoryPurchase?.payments || []).length === 0 ? (
                  <tr>
                    <td colSpan={12}>
                      <Box p={2} color="text.secondary">No payments yet.</Box>
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </Box>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setPaymentHistoryPurchaseId(null)}>Close</Button>
        </DialogActions>
      </Dialog>

      {addOpen ? (
      <Paper variant="outlined" sx={{ overflow: 'visible' }}>
        <Box sx={{ px: 1.5, py: 1, position: 'sticky', top: 0, zIndex: 5, bgcolor: 'background.paper', borderBottom: '1px solid', borderColor: 'divider' }}>
          <Stack direction={{ xs: 'column', md: 'row' }} justifyContent="space-between" alignItems={{ md: 'center' }} gap={1}>
            <Box>
              <Typography variant="h6">Add Purchase</Typography>
              <Typography variant="body2" color="text.secondary">
                {partyId ? supplierNameFor(partyId) : 'Select supplier'} | {invoiceDate || 'No date'}
              </Typography>
            </Box>
            <Stack direction="row" gap={1} alignItems="center">
              <Button variant="outlined" onClick={() => setAddOpen(false)}>Back to Purchases</Button>
              <Chip label={`Total ${money(total)}`} color="primary" />
            </Stack>
          </Stack>
        </Box>
        <Box sx={{ p: { xs: 1, md: 1.5 } }}>
          <Stack gap={1.25}>
            {partyId && (
              <Paper variant="outlined" sx={{ px: 1.25, py: 0.9, bgcolor: 'rgba(31,107,74,0.04)' }}>
                <Stack gap={1}>
                  <Stack direction={{ xs: 'column', md: 'row' }} justifyContent="space-between" gap={1}>
                    <Box>
                      <Typography variant="body2" fontWeight={800}>{supplierNameFor(partyId)}</Typography>
                      <Typography variant="caption" color="text.secondary">Supplier balance</Typography>
                    </Box>
                    {ledgerQ.data ? (
                      <Stack direction="row" gap={0.75} flexWrap="wrap" useFlexGap alignItems="center">
                        <Chip size="small" label={`Outstanding ${money(Math.max(0, ledgerQ.data.outstanding_amount))}`} color="warning" />
                        {Number(ledgerQ.data.supplier_credit || 0) > 0 ? <Chip size="small" label={`Credit available ${money(ledgerQ.data.supplier_credit)}`} color="info" /> : null}
                        <Chip size="small" label={`Paid ${money(ledgerQ.data.total_paid)}`} color="success" variant="outlined" />
                        <Button size="small" onClick={() => setSupplierContextOpen((open) => !open)}>
                          {supplierContextOpen ? 'Hide history' : 'History'}
                        </Button>
                      </Stack>
                    ) : (
                      <Typography variant="body2" color="text.secondary">Loading supplier summary...</Typography>
                    )}
                  </Stack>

                  {supplierContextOpen && (supplierLedgerQ.data || []).length > 0 ? (
                    <Box sx={{ overflowX: 'auto' }}>
                      <table className="table">
                        <thead>
                          <tr>
                            <th>Recent Invoice</th>
                            <th>Invoice Date</th>
                            <th>Received Date</th>
                            <th>Total</th>
                            <th>Returns</th>
                            <th>Net</th>
                            <th>Paid</th>
                            <th>Outstanding</th>
                            <th>Status</th>
                          </tr>
                        </thead>
                        <tbody>
                          {(supplierLedgerQ.data || []).slice(0, 4).map((row) => (
                            <tr key={row.purchase_id}>
                              <td>{row.invoice_number}</td>
                              <td>{row.invoice_date}</td>
                              <td>{row.received_date || row.invoice_date}</td>
                              <td>{money(row.total_amount)}</td>
                              <td>{money(row.return_amount || 0)}</td>
                              <td>{money(row.net_amount ?? row.total_amount)}</td>
                              <td>{money(row.paid_amount + row.writeoff_amount)}</td>
                              <td>{money(row.outstanding_amount)}</td>
                              <td>{row.payment_status}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </Box>
                  ) : supplierContextOpen ? (
                    <Typography variant="body2" color="text.secondary">
                      {supplierLedgerQ.isLoading ? 'Loading recent ledger...' : 'No previous purchases for this supplier.'}
                    </Typography>
                  ) : null}
                </Stack>
              </Paper>
            )}

            <Paper variant="outlined" sx={{ p: 1.25 }}>
              <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ mb: 1 }}>
                <Typography variant="subtitle2" fontWeight={800}>Invoice</Typography>
                <Button size="small" onClick={() => setPurchaseExtrasOpen((open) => !open)}>
                  {purchaseExtrasOpen ? 'Hide notes' : notes.trim() ? 'Edit notes' : 'Add notes'}
                </Button>
              </Stack>
              <Grid container spacing={1}>
                <Grid item xs={12} md={3}>
                  <Stack direction="row" gap={1}>
                    <TextField size="small" select label="Supplier" value={partyId ?? ''} onChange={(e) => { setPartyId(e.target.value ? Number(e.target.value) : null); setDraftSupplierCredit('0') }} fullWidth>
                      {suppliers.map((supplier) => (
                        <MenuItem key={supplier.id} value={supplier.id}>{supplier.name}</MenuItem>
                      ))}
                    </TextField>
                    <Button size="small" variant="outlined" onClick={() => setSupplierDialogOpen(true)} sx={{ whiteSpace: 'nowrap' }}>New</Button>
                  </Stack>
                </Grid>
                <Grid item xs={12} md={3}>
                  <TextField size="small" label="Invoice Number" value={invoiceNumber} onChange={(e) => setInvoiceNumber(e.target.value)} fullWidth />
                </Grid>
                <Grid item xs={12} md={3}>
                  <TextField size="small" label="Invoice Date" type="date" value={invoiceDate} onChange={(e) => setInvoiceDate(e.target.value)} InputLabelProps={{ shrink: true }} fullWidth />
                </Grid>
                <Grid item xs={12} md={3}>
                  <TextField size="small" label="Received Date" type="date" value={receivedDate} onChange={(e) => setReceivedDate(e.target.value)} InputLabelProps={{ shrink: true }} required fullWidth />
                </Grid>
                {purchaseExtrasOpen ? (
                  <Grid item xs={12}>
                    <TextField size="small" label="Notes" value={notes} onChange={(e) => setNotes(e.target.value)} multiline minRows={1} fullWidth />
                  </Grid>
                ) : null}
              </Grid>
            </Paper>

            {itemEditor(items, setItems)}

            <Paper variant="outlined" sx={{ p: 1.25 }}>
              <Typography variant="subtitle2" fontWeight={800} sx={{ mb: 1 }}>Totals & Settlement</Typography>
              <Grid container spacing={1} alignItems="center">
                <Grid item xs={6} md={2}>
                  <Typography variant="caption" color="text.secondary">Items Net Total</Typography>
                  <Typography variant="body1" fontWeight={800}>{money(subtotal)}</Typography>
                </Grid>
                <Grid item xs={6} md={2}>
                  <TextField size="small" label="Invoice Discount (Rs)" type="number" value={discountAmount} onChange={(e) => setDiscountAmount(e.target.value)} fullWidth />
                </Grid>
                <Grid item xs={6} md={2}>
                  <Typography variant="caption" color="text.secondary">Input GST</Typography>
                  <Typography variant="body1" fontWeight={800}>{money(gstTotal)}</Typography>
                </Grid>
                <Grid item xs={6} md={2}>
                  <TextField size="small" label="Final Round Off (+/-)" type="number" value={roundingAdjustment} onChange={(e) => setRoundingAdjustment(e.target.value)} fullWidth />
                </Grid>
                <Grid item xs={6} md={2}>
                  <Typography variant="caption" color="text.secondary">Total</Typography>
                  <Typography variant="h6" color="primary.main" fontWeight={900}>{money(total)}</Typography>
                </Grid>
                {partyId && Number(ledgerQ.data?.supplier_credit || 0) > 0 ? (
                  <Grid item xs={12} md={4}>
                    <Paper variant="outlined" sx={{ p: 1, bgcolor: 'rgba(2, 136, 209, 0.06)' }}>
                      <Stack direction={{ xs: 'column', sm: 'row' }} gap={1} alignItems={{ sm: 'center' }}>
                        <Box sx={{ flex: 1 }}>
                          <Typography variant="body2" fontWeight={800}>Supplier credit available: Rs {money(ledgerQ.data?.supplier_credit || 0)}</Typography>
                          <Typography variant="caption" color="text.secondary">Apply it to this new purchase without a cash/bank payment.</Typography>
                        </Box>
                        <TextField
                          size="small"
                          label="Credit to Adjust"
                          type="number"
                          value={draftSupplierCredit}
                          onChange={(e) => setDraftSupplierCredit(e.target.value)}
                          inputProps={{ min: 0, max: Math.min(Number(ledgerQ.data?.supplier_credit || 0), Math.max(0, total - draftPaymentTotal)), step: '0.01' }}
                          error={draftSupplierCreditAmount < 0 || draftSupplierCreditAmount > Number(ledgerQ.data?.supplier_credit || 0) + 0.01 || draftSettlementTotal > total + 0.01}
                          sx={{ minWidth: 170 }}
                        />
                      </Stack>
                    </Paper>
                  </Grid>
                ) : null}
                <Grid item xs={6} md={2}>
                  <Button
                    size="small"
                    fullWidth
                    variant="outlined"
                    startIcon={<PaymentsIcon />}
                    onClick={openDraftPaymentDialog}
                  >
                    Payment
                  </Button>
                </Grid>
                {draftPayments.length > 0 || draftSupplierCreditAmount > 0 ? (
                <Grid item xs={12}>
                  <Stack direction={{ xs: 'column', md: 'row' }} justifyContent="space-between" alignItems={{ md: 'center' }} gap={1} sx={{ mb: 0.5 }}>
                    <Stack direction={{ xs: 'column', sm: 'row' }} gap={1} flexWrap="wrap" useFlexGap>
                      <Chip label={`Payments ${money(draftPaidTotal)}`} color="success" variant="outlined" />
                      <Chip label={`Write-off ${money(draftWriteoffTotal)}`} variant="outlined" />
                      {draftSupplierCreditAmount > 0 ? <Chip label={`Supplier Credit ${money(draftSupplierCreditAmount)}`} color="info" variant="outlined" /> : null}
                      <Chip label={`Outstanding ${money(round2(Math.max(0, total - draftSettlementTotal)))}`} color="warning" variant="outlined" />
                    </Stack>
                  </Stack>
                  <Box sx={{ overflowX: 'auto' }}>
                    <table className="table">
                      <thead>
                        <tr>
                          <th>Date</th>
                          <th>Type</th>
                          <th>Mode</th>
                          <th>Cash</th>
                          <th>Online</th>
                          <th>Bank</th>
                          <th>Txn ID</th>
                          <th>Charges</th>
                          <th>Amount</th>
                          <th>Note</th>
                          <th></th>
                        </tr>
                      </thead>
                      <tbody>
                        {draftSupplierCreditAmount > 0 ? (
                          <tr>
                            <td>{invoiceDate}</td>
                            <td>Supplier Credit</td>
                            <td>Credit Adjustment</td>
                            <td>-</td><td>-</td><td>-</td><td>-</td><td>-</td>
                            <td>{money(draftSupplierCreditAmount)}</td>
                            <td>Applied from supplier credit balance</td>
                            <td><Button size="small" color="error" onClick={() => setDraftSupplierCredit('0')}>Remove</Button></td>
                          </tr>
                        ) : null}
                        {draftPayments.map((payment) => (
                          <tr key={payment.key}>
                            <td>{payment.paid_at || '-'}</td>
                            <td>{payment.is_writeoff ? 'Write-off' : 'Payment'}</td>
                            <td>{payment.is_writeoff ? '-' : paymentModeLabel(payment.mode)}</td>
                            <td>{payment.is_writeoff ? '-' : money(Number(payment.cash_amount || 0))}</td>
                            <td>{payment.is_writeoff ? '-' : money(Number(payment.online_amount || 0))}</td>
                            <td>{!payment.is_writeoff && Number(payment.online_amount || 0) > 0 ? bankModeLabel(payment.bank_mode || 'UPI') : '-'}</td>
                            <td>{!payment.is_writeoff && payment.transaction_id ? payment.transaction_id : '-'}</td>
                            <td>{!payment.is_writeoff && Number(payment.txn_charges || 0) > 0 ? money(Number(payment.txn_charges || 0)) : '-'}</td>
                            <td>{money(Number(payment.amount || 0))}</td>
                            <td>{payment.note || '-'}</td>
                            <td>
                              <Stack direction="row" gap={1}>
                                <Button size="small" variant="outlined" onClick={() => openEditDraftPaymentDialog(payment)}>Edit</Button>
                                <Button size="small" color="error" variant="outlined" onClick={() => setDraftPayments((prev) => prev.filter((row) => row.key !== payment.key))}>Delete</Button>
                              </Stack>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </Box>
                </Grid>
                ) : null}
              </Grid>
            </Paper>
          </Stack>
        </Box>
        <Stack direction="row" justifyContent="space-between" alignItems="center" gap={1} sx={{ px: 1.5, py: 1, position: 'sticky', bottom: 0, zIndex: 5, borderTop: '1px solid', borderColor: 'divider', bgcolor: 'background.paper' }}>
          <Typography variant="body1" fontWeight={900}>Total {money(total)}</Typography>
          <Stack direction="row" gap={1}>
          <Button onClick={() => setAddOpen(false)}>Back to Purchases</Button>
          <Button variant="contained" onClick={submit} disabled={createM.isPending}>Save Purchase</Button>
          </Stack>
        </Stack>
      </Paper>
      ) : null}

      {freeStockOpen ? (
      <Paper variant="outlined" sx={{ overflow: 'hidden' }}>
        <Box sx={{ p: 2 }}>
          <Stack direction={{ xs: 'column', md: 'row' }} justifyContent="space-between" alignItems={{ md: 'center' }} gap={1}>
            <Box>
              <Typography variant="h6">Add Free Stock</Typography>
              <Typography variant="body2" color="text.secondary">
                {freeStockPartyId ? supplierNameFor(freeStockPartyId) : 'No supplier'} | {freeStockDate || 'No date'}
              </Typography>
            </Box>
            <Stack direction="row" gap={1} alignItems="center">
              <Button variant="outlined" onClick={() => setFreeStockOpen(false)}>Back to Purchases</Button>
              <Chip label={`Free Qty ${freeStockTotalQty}`} color="success" />
              <Chip label="Value 0.00" variant="outlined" />
            </Stack>
          </Stack>
        </Box>
        <Divider />
        <Box sx={{ p: 2 }}>
          <Stack gap={2}>
            <Paper variant="outlined" sx={{ p: 2 }}>
              <Typography variant="subtitle1" fontWeight={700} sx={{ mb: 1.5 }}>Source</Typography>
              <Grid container spacing={2}>
                <Grid item xs={12} md={4}>
                  <Stack direction="row" gap={1}>
                    <TextField
                      select
                      label="Supplier"
                      value={freeStockPartyId ?? ''}
                      onChange={(e) => setFreeStockPartyId(e.target.value ? Number(e.target.value) : null)}
                      fullWidth
                    >
                      <MenuItem value="">No supplier</MenuItem>
                      {suppliers.map((supplier) => (
                        <MenuItem key={supplier.id} value={supplier.id}>{supplier.name}</MenuItem>
                      ))}
                    </TextField>
                    <Button variant="outlined" onClick={() => setSupplierDialogOpen(true)} sx={{ whiteSpace: 'nowrap' }}>New</Button>
                  </Stack>
                </Grid>
                <Grid item xs={12} md={4}>
                  <TextField label="Reference Number" value={freeStockInvoiceNumber} onChange={(e) => setFreeStockInvoiceNumber(e.target.value)} fullWidth />
                </Grid>
                <Grid item xs={12} md={4}>
                  <TextField label="Date" type="date" value={freeStockDate} onChange={(e) => setFreeStockDate(e.target.value)} InputLabelProps={{ shrink: true }} fullWidth />
                </Grid>
                <Grid item xs={12}>
                  <TextField label="Notes" value={freeStockNotes} onChange={(e) => setFreeStockNotes(e.target.value)} multiline minRows={2} fullWidth />
                </Grid>
              </Grid>
            </Paper>

            {itemEditor(freeStockItems, setFreeStockItems, false, { freeOnly: true })}
          </Stack>
        </Box>
        <Stack direction="row" justifyContent="flex-end" gap={1} sx={{ p: 2, borderTop: '1px solid', borderColor: 'divider', bgcolor: 'grey.50' }}>
          <Button onClick={() => setFreeStockOpen(false)}>Back to Purchases</Button>
          <Button variant="contained" onClick={submitFreeStock} disabled={createFreeStockM.isPending}>Save Free Stock</Button>
        </Stack>
      </Paper>
      ) : null}

      <Dialog open={supplierDialogOpen} onClose={() => setSupplierDialogOpen(false)} fullWidth maxWidth="sm">
        <DialogTitle>Add Supplier</DialogTitle>
        <DialogContent dividers>
          <Stack gap={2} mt={1}>
            <TextField label="Supplier Name" value={newSupplierName} onChange={(e) => setNewSupplierName(e.target.value)} required autoFocus />
            <TextField label="Phone" value={newSupplierPhone} onChange={(e) => setNewSupplierPhone(e.target.value.replace(/\D/g, '').slice(0, 10))} />
            <TextField label="GST Number" value={newSupplierGst} onChange={(e) => setNewSupplierGst(e.target.value)} />
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setSupplierDialogOpen(false)}>Cancel</Button>
          <Button variant="contained" onClick={saveQuickSupplier} disabled={createSupplierM.isPending}>Save Supplier</Button>
        </DialogActions>
      </Dialog>

      <Dialog open={categoryDialogOpen} onClose={() => setCategoryDialogOpen(false)} fullWidth maxWidth="xs">
        <DialogTitle>Add Product Category</DialogTitle>
        <DialogContent dividers>
          <TextField label="Category Name" value={newCategoryName} onChange={(e) => setNewCategoryName(e.target.value)} required autoFocus fullWidth sx={{ mt: 1 }} />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setCategoryDialogOpen(false)}>Cancel</Button>
          <Button variant="contained" onClick={saveQuickCategory} disabled={createCategoryM.isPending}>Save Category</Button>
        </DialogActions>
      </Dialog>

      <Dialog open={brandDialogOpen} onClose={() => setBrandDialogOpen(false)} fullWidth maxWidth="xs">
        <DialogTitle>Add Product Brand</DialogTitle>
        <DialogContent dividers>
          <TextField label="Brand Name" value={newBrandName} onChange={(e) => setNewBrandName(e.target.value)} required autoFocus fullWidth sx={{ mt: 1 }} />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setBrandDialogOpen(false)}>Cancel</Button>
          <Button variant="contained" onClick={saveQuickBrand} disabled={createBrandM.isPending}>Save Brand</Button>
        </DialogActions>
      </Dialog>

      <Dialog open={Boolean(selectedPurchaseId) && !editItemsOpen} onClose={closeDetail} fullWidth maxWidth="lg">
        <DialogTitle>Purchase Detail</DialogTitle>
        <DialogContent dividers>
          {!selectedPurchase && <Typography>Loading...</Typography>}
          {selectedPurchase && (
            <Stack gap={2}>
              <Stack direction={{ xs: 'column', md: 'row' }} justifyContent="space-between" gap={2}>
                <Box>
                  <Typography variant="h6">{selectedPurchase.invoice_number}</Typography>
                  <Typography color="text.secondary">{selectedSupplierName} | Invoice {selectedPurchase.invoice_date} | Received {selectedPurchase.received_date || selectedPurchase.invoice_date}</Typography>
                </Box>
                <Stack direction="row" gap={1}>
                  <Button variant="outlined" disabled={selectedPurchase.return_total > 0} onClick={openEditHeader}>Edit Header</Button>
                  <Button variant="outlined" disabled={selectedPurchase.return_total > 0} onClick={openEditItems}>Edit Items</Button>
                  <Button variant="outlined" onClick={() => setPurchaseHistoryOpen(true)}>History</Button>
	                  <Button
                    variant="contained"
                    startIcon={<PaymentsIcon />}
                    onClick={() => openPaymentDialog()}
                  >
                    Add Payment / Overpayment / Write-off
                  </Button>
                  <Button color="error" variant="outlined" disabled={selectedPurchase.return_total > 0} onClick={() => setCancelConfirmOpen(true)}>Cancel Purchase</Button>
                  <Button component="a" href={`/purchase-returns`} variant="outlined" color="secondary">Purchase Returns</Button>
                </Stack>
              </Stack>

              <Paper variant="outlined" sx={{ p: 2 }}>
                <Stack direction={{ xs: 'column', md: 'row' }} gap={3}>
                  <Typography>Total: {money(selectedPurchase.total_amount)}</Typography>
                  <Typography>GST: {money(selectedPurchase.gst_amount)}</Typography>
                  <Typography color="secondary.main">Returns: {money(selectedPurchase.return_total || 0)}</Typography>
                  <Typography>Net: {money(selectedPurchase.net_amount ?? selectedPurchase.total_amount)}</Typography>
                  <Typography>Cash Paid: {money(selectedPurchase.cash_paid_amount || 0)}</Typography>
                  <Typography color="info.main">Supplier Credit: {money(selectedPurchase.supplier_credit_applied || 0)}</Typography>
                  <Typography>Write-off: {money(selectedPurchase.writeoff_amount)}</Typography>
                  <Typography fontWeight={700}>Outstanding: {money(Math.max(0, (selectedPurchase.net_amount ?? selectedPurchase.total_amount) - selectedPurchase.paid_amount - selectedPurchase.writeoff_amount))}</Typography>
                  <Typography>Status: {selectedPurchase.payment_status}</Typography>
                </Stack>
                {selectedPurchase.notes ? <Typography mt={2} color="text.secondary">Notes: {selectedPurchase.notes}</Typography> : null}
              </Paper>

              <Typography variant="h6">Items</Typography>
              <Box sx={{ overflowX: 'auto' }}>
                <table className="table">
                  <thead>
                    <tr>
                      <th>Product</th>
                      <th>Source</th>
                      <th>Brand</th>
                      <th>Expiry</th>
                      <th>Rack</th>
                      <th>Paid Qty</th>
                      <th>Free</th>
                      <th>Rate</th>
                      <th>Avg Rate</th>
                      <th>MRP</th>
                      <th>Discount 1 %</th>
                      <th>Discount 2 %</th>
                      <th>Discount 3 %</th>
                      <th>Scheme Discount %</th>
                      <th>Scheme Note</th>
                      <th>GST %</th>
                      <th>Round Off (+/-)</th>
                      <th>Item Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {selectedPurchase.items.map((item) => (
                      <tr key={item.id}>
                        <td>{item.product_name}</td>
                        <td>
                          {item.stock_source === 'ATTACHED'
                            ? <Chip size="small" label={`Linked Stock #${item.inventory_item_id || '-'}`} variant="outlined" color="info" />
                            : <Chip size="small" label="New" variant="outlined" />}
                        </td>
                        <td>{item.brand || '-'}</td>
                        <td>{item.expiry_date || '-'}</td>
                        <td>{item.rack_number}</td>
                        <td>{item.sealed_qty}</td>
                        <td>{item.free_qty}</td>
                        <td>{money(item.cost_price)}</td>
                        <td>{money(item.effective_cost_price)}</td>
                        <td>{money(item.mrp)}</td>
                        <td>{money(item.discount_percent)}</td>
                        <td>{money(item.additional_discount_percent)}</td>
                        <td>{money(item.other_discount_percent)}</td>
                        <td>{money(item.scheme_discount_percent)}</td>
                        <td>{item.discount_note || '-'}</td>
                        <td>{money(item.gst_percent)}</td>
                        <td>{money(item.rounding_adjustment || 0)}</td>
                        <td>{money(item.line_total)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </Box>

              <Typography variant="h6">Payments & Write-offs</Typography>
              <Box sx={{ overflowX: 'auto' }}>
                <table className="table">
                  <thead>
	                    <tr>
	                      <th>When</th>
	                      <th>Type</th>
	                      <th>Mode</th>
	                      <th>Cash</th>
	                      <th>Online</th>
	                      <th>Bank</th>
	                      <th>Txn ID</th>
	                      <th>Charges</th>
	                      <th>Amount</th>
	                      <th>Note</th>
	                      <th>Status</th>
	                      <th></th>
	                    </tr>
                  </thead>
                  <tbody>
                    {selectedPurchase.payments.map((payment) => (
	                      <tr
                          key={payment.id}
                          style={{
                            opacity: payment.is_deleted ? 0.6 : 1,
                            backgroundColor: Number(highlightedPaymentId || 0) === Number(payment.id) ? '#fff8e1' : undefined,
                          }}
                        >
	                        <td>{fmtDateTime(payment.paid_at)}</td>
	                        <td>{payment.is_writeoff ? `Write-off #${payment.id}` : payment.is_supplier_credit ? `Supplier Credit #${payment.id}` : `Payment #${payment.id}`}</td>
	                        <td>{payment.is_writeoff ? '-' : paymentModeLabel(payment.mode)}</td>
	                        <td>{payment.is_writeoff ? '-' : money(payment.cash_amount || 0)}</td>
	                        <td>{payment.is_writeoff ? '-' : money(payment.online_amount || 0)}</td>
	                        <td>{!payment.is_writeoff && Number(payment.online_amount || 0) > 0 ? bankModeLabel(payment.bank_mode || 'UPI') : '-'}</td>
	                        <td>{!payment.is_writeoff && payment.transaction_id ? payment.transaction_id : '-'}</td>
	                        <td>{!payment.is_writeoff && Number(payment.txn_charges || 0) > 0 ? money(payment.txn_charges) : '-'}</td>
	                        <td>{money(payment.amount)}</td>
	                        <td>{payment.note || '-'}</td>
	                        <td>{payment.is_deleted ? <Chip size="small" label="Deleted" /> : <Chip size="small" color="success" variant="outlined" label="Active" />}</td>
	                        <td>
	                          <Stack direction="row" gap={1}>
	                            {payment.is_deleted ? (
	                              <Button
	                                size="small"
	                                variant="outlined"
	                                disabled={restorePaymentM.isPending}
	                                onClick={() => restorePaymentM.mutate({ id: Number(selectedPurchase.id), paymentId: Number(payment.id) })}
	                              >
	                                Restore
	                              </Button>
	                            ) : (
	                              <>
	                                <Button size="small" variant="outlined" disabled={payment.is_supplier_credit} onClick={() => openEditPaymentDialog(selectedPurchase, payment)}>
	                                  Edit
	                                </Button>
	                                <Button size="small" color="error" variant="outlined" onClick={() => setDeletePaymentTarget({ purchase: selectedPurchase, payment })}>
	                                  Delete
	                                </Button>
	                              </>
	                            )}
	                          </Stack>
	                        </td>
	                      </tr>
                    ))}
                    {selectedPurchase.payments.length === 0 && (
                      <tr>
	                        <td colSpan={12}>
                          <Box p={2} color="text.secondary">No payments yet.</Box>
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </Box>
            </Stack>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={closeDetail}>Close</Button>
        </DialogActions>
      </Dialog>

      <Dialog open={editHeaderOpen} onClose={() => setEditHeaderOpen(false)} fullWidth maxWidth="md">
        <DialogTitle>
          <Box>
            <Typography variant="h6">Edit Purchase</Typography>
            <Typography variant="body2" color="text.secondary">
              {editPartyId ? supplierNameFor(editPartyId) : 'Select supplier'} | {editInvoiceDate || 'No date'}
            </Typography>
          </Box>
        </DialogTitle>
        <DialogContent dividers>
          <Stack gap={2}>
            <Paper variant="outlined" sx={{ p: 2 }}>
              <Typography variant="subtitle1" fontWeight={700} sx={{ mb: 1.5 }}>Supplier & Invoice</Typography>
              <Grid container spacing={2}>
                <Grid item xs={12} md={3}>
                  <TextField select label="Supplier" value={editPartyId ?? ''} onChange={(e) => setEditPartyId(e.target.value ? Number(e.target.value) : null)} fullWidth>
                    {suppliers.map((supplier) => (
                      <MenuItem key={supplier.id} value={supplier.id}>{supplier.name}</MenuItem>
                    ))}
                  </TextField>
                </Grid>
                <Grid item xs={12} md={3}>
                  <TextField label="Invoice Number" value={editInvoiceNumber} onChange={(e) => setEditInvoiceNumber(e.target.value)} fullWidth />
                </Grid>
                <Grid item xs={12} md={3}>
                  <TextField label="Invoice Date" type="date" value={editInvoiceDate} onChange={(e) => setEditInvoiceDate(e.target.value)} InputLabelProps={{ shrink: true }} fullWidth />
                </Grid>
                <Grid item xs={12} md={3}>
                  <TextField label="Received Date" type="date" value={editReceivedDate} onChange={(e) => setEditReceivedDate(e.target.value)} InputLabelProps={{ shrink: true }} required fullWidth />
                </Grid>
                <Grid item xs={12}>
                  <TextField label="Notes" value={editNotes} onChange={(e) => setEditNotes(e.target.value)} multiline minRows={2} fullWidth />
                </Grid>
              </Grid>
            </Paper>

            <Paper variant="outlined" sx={{ p: 2 }}>
              <Typography variant="subtitle1" fontWeight={700} sx={{ mb: 1.5 }}>Bill Adjustments</Typography>
              <Grid container spacing={2}>
                <Grid item xs={12} md={6}>
                  <TextField label="Invoice Discount (Rs)" type="number" value={editDiscountAmount} onChange={(e) => setEditDiscountAmount(e.target.value)} fullWidth />
                </Grid>
                <Grid item xs={12} md={6}>
                  <TextField label="Final Round Off (+/-)" type="number" value={editRoundingAdjustment} onChange={(e) => setEditRoundingAdjustment(e.target.value)} fullWidth />
                </Grid>
              </Grid>
            </Paper>

            <Paper variant="outlined" sx={{ p: 2 }}>
              <Typography variant="subtitle1" fontWeight={700} sx={{ mb: 1.5 }}>Bill Totals</Typography>
              <Grid container spacing={2}>
                <Grid item xs={6} md={3}>
                  <Typography variant="caption" color="text.secondary">Items Total</Typography>
                  <Typography variant="h6">{money(editSubtotal)}</Typography>
                </Grid>
                <Grid item xs={6} md={3}>
                  <Typography variant="caption" color="text.secondary">Invoice Discount (Rs)</Typography>
                  <Typography variant="h6">{money(editDiscountValue)}</Typography>
                </Grid>
                <Grid item xs={6} md={3}>
                  <Typography variant="caption" color="text.secondary">GST</Typography>
                  <Typography variant="h6">{money(editGstAmount)}</Typography>
                </Grid>
                <Grid item xs={6} md={3}>
                  <Typography variant="caption" color="text.secondary">Round Off (+/-)</Typography>
                  <Typography variant="h6">{money(editRoundingValue)}</Typography>
                </Grid>
                <Grid item xs={12} md={3}>
                  <Typography variant="caption" color="text.secondary">Bill Amount</Typography>
                  <Typography variant="h5" fontWeight={800} color="primary.main">{money(editBillAmount)}</Typography>
                </Grid>
                <Grid item xs={4} md={3}>
                  <Typography variant="caption" color="text.secondary">Paid</Typography>
                  <Typography fontWeight={700}>{money(editPaidAmount)}</Typography>
                </Grid>
                <Grid item xs={4} md={3}>
                  <Typography variant="caption" color="text.secondary">Write-off</Typography>
                  <Typography fontWeight={700}>{money(editWriteoffAmount)}</Typography>
                </Grid>
                <Grid item xs={4} md={3}>
                  <Typography variant="caption" color="text.secondary">Outstanding</Typography>
                  <Typography fontWeight={800} color={editOutstandingAmount < -0.0001 ? 'error.main' : 'text.primary'}>{money(editOutstandingAmount)}</Typography>
                </Grid>
              </Grid>
            </Paper>
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setEditHeaderOpen(false)}>Cancel</Button>
          <Button variant="contained" onClick={saveHeaderEdit} disabled={updateM.isPending}>Save Changes</Button>
        </DialogActions>
      </Dialog>

      <Dialog open={paymentOpen} onClose={resetPaymentForm} fullWidth maxWidth="sm">
        <DialogTitle>{editingPayment || editingDraftPaymentKey ? 'Edit Payment / Write-off' : 'Add Payment / Write-off'}</DialogTitle>
        <DialogContent dividers>
          <Stack gap={2} mt={1}>
	            <TextField
	              select
	              label="Entry Type"
	              value={paymentType}
	              onChange={(e) => {
	                const next = e.target.value as 'payment' | 'writeoff'
	                setPaymentType(next)
	                if (next === 'writeoff') {
	                  setPaymentCash('0')
	                  setPaymentOnline('0')
	                  setPaymentTransactionId('')
	                  setPaymentTxnCharges('0')
	                  setPaymentAmount(money(paymentAvailableAmount))
	                } else {
	                  setPaymentMode('cash')
	                  setPaymentCash(money(paymentAvailableAmount))
	                  setPaymentOnline('0')
	                  setPaymentTransactionId('')
	                  setPaymentTxnCharges('0')
	                }
	              }}
	              fullWidth
	            >
	              <MenuItem value="payment">Payment</MenuItem>
	              <MenuItem value="writeoff">Write-off</MenuItem>
	            </TextField>
	            {paymentType === 'payment' ? (
	              <>
	                <TextField
	                  select
	                  label="Mode"
	                  value={paymentMode}
	                  onChange={(e) => setPaymentModeAndAmounts(e.target.value as 'cash' | 'online' | 'split')}
	                  fullWidth
	                >
	                  <MenuItem value="cash">Cash</MenuItem>
	                  <MenuItem value="online">Online</MenuItem>
	                  <MenuItem value="split">Split</MenuItem>
	                </TextField>
	                <TextField
		                  label="Cash Amount"
		                  type="number"
		                  value={paymentMode === 'online' ? '0' : paymentCash}
		                  onChange={(e) => {
		                    if (paymentMode === 'split') setPaymentSplitCashAmount(e.target.value)
		                    else setPaymentCash(e.target.value)
		                  }}
		                  disabled={paymentMode === 'online'}
			                  inputProps={{ min: 0, step: '0.01' }}
		                  fullWidth
	                />
	                <TextField
		                  label="Online Amount"
		                  type="number"
		                  value={paymentMode === 'cash' ? '0' : paymentOnline}
		                  onChange={(e) => {
		                    if (paymentMode === 'split') setPaymentSplitOnlineAmount(e.target.value)
		                    else setPaymentOnline(e.target.value)
		                  }}
		                  disabled={paymentMode === 'cash'}
			                  inputProps={{ min: 0, step: '0.01' }}
		                  fullWidth
	                />
	              </>
	            ) : (
	              <TextField
	                label="Amount"
	                type="number"
	                value={paymentAmount}
	                onChange={(e) => setPaymentAmount(e.target.value)}
		                inputProps={{ min: 0, step: '0.01' }}
	                fullWidth
	              />
	            )}
            {paymentType === 'payment' && purchasePaymentOnline > 0 ? (
              <Stack direction={{ xs: 'column', md: 'row' }} gap={2}>
                <TextField
                  select
                  label="Bank Mode"
                  value={paymentBankMode}
                  onChange={(e) => setPaymentBankMode(e.target.value as PurchaseBankMode)}
                  fullWidth
                >
                  {bankModeOptions.map((option) => (
                    <MenuItem key={option.value} value={option.value}>{option.label}</MenuItem>
                  ))}
                </TextField>
                {paymentBankMode === 'UPI' ? (
                  <TextField
                    label="Transaction ID"
                    value={paymentTransactionId}
                    onChange={(e) => setPaymentTransactionId(e.target.value)}
                    fullWidth
                  />
                ) : null}
                <TextField
                  label="Bank Charges"
                  type="number"
                  value={paymentTxnCharges}
                  onChange={(e) => setPaymentTxnCharges(e.target.value)}
                  inputProps={{ min: 0, step: '0.01' }}
                  error={purchasePaymentChargesInvalid}
                  helperText="Posted as Bank Charges (Expense)"
                  fullWidth
                />
              </Stack>
            ) : null}
	            <Typography variant="body2" color={purchasePaymentError ? 'error' : 'text.secondary'}>
	              Amount {money(purchasePaymentAmount)} / Bill outstanding {money(paymentAvailableAmount)}
                {purchasePaymentOnline > 0 ? ` / Bank ${bankModeLabel(paymentBankMode)}${paymentBankMode === 'UPI' && paymentTransactionId.trim() ? ` / Txn ${paymentTransactionId.trim()}` : ''} / Charges ${money(purchasePaymentTxnCharges)}` : ''}
	            </Typography>
                {paymentContext === 'saved' && paymentType === 'payment' && purchasePaymentAmount > paymentAvailableAmount + 0.01 ? (
                  <Typography variant="body2" color="info.main" fontWeight={700}>
                    Excess Rs {money(purchasePaymentAmount - paymentAvailableAmount)} will become supplier credit from this bill.
                  </Typography>
                ) : null}
	            <TextField label="Date" type="date" value={paymentDate} onChange={(e) => setPaymentDate(e.target.value)} InputLabelProps={{ shrink: true }} fullWidth />
            <TextField label="Note" value={paymentNote} onChange={(e) => setPaymentNote(e.target.value)} multiline minRows={2} fullWidth />
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={resetPaymentForm}>Cancel</Button>
          <Button variant="contained" onClick={savePayment} disabled={addPaymentM.isPending || updatePaymentM.isPending}>
            {editingPayment || editingDraftPaymentKey ? 'Save Changes' : 'Save'}
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog open={Boolean(deletePaymentTarget)} onClose={() => !deletePaymentM.isPending && setDeletePaymentTarget(null)} fullWidth maxWidth="xs">
        <DialogTitle>Delete Payment</DialogTitle>
        <DialogContent dividers>
          <Stack gap={1}>
            <Typography>
              Delete {deletePaymentTarget?.payment.is_writeoff ? 'write-off' : 'payment'} #{deletePaymentTarget?.payment.id}?
            </Typography>
            <Typography variant="body2" color="text.secondary">
              Invoice {deletePaymentTarget?.purchase.invoice_number || '-'} | Amount {money(Number(deletePaymentTarget?.payment.amount || 0))}
              {Number(deletePaymentTarget?.payment.txn_charges || 0) > 0 ? ` | Charges ${money(Number(deletePaymentTarget?.payment.txn_charges || 0))}` : ''}
            </Typography>
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDeletePaymentTarget(null)} disabled={deletePaymentM.isPending}>Cancel</Button>
          <Button
            color="error"
            variant="contained"
            disabled={!deletePaymentTarget || deletePaymentM.isPending}
            onClick={() => {
              if (!deletePaymentTarget) return
              deletePaymentM.mutate({
                id: Number(deletePaymentTarget.purchase.id),
                paymentId: Number(deletePaymentTarget.payment.id),
              })
            }}
          >
            Delete
          </Button>
        </DialogActions>
      </Dialog>

      {editItemsOpen ? (
      <Paper variant="outlined" sx={{ overflow: 'hidden' }}>
        <Box sx={{ p: 2 }}>
          <Stack direction={{ xs: 'column', md: 'row' }} justifyContent="space-between" alignItems={{ md: 'center' }} gap={1}>
            <Box>
              <Typography variant="h6">Edit Purchase Items</Typography>
              <Typography variant="body2" color="text.secondary">To correct a product, every purchased unit must be back in this exact sealed batch and no opened/loose stock may remain. If saving is blocked, the error will identify the missing quantity and affected batch or lot.</Typography>
            </Box>
            <Stack direction="row" gap={1} alignItems="center">
              <Button variant="outlined" onClick={() => setEditItemsOpen(false)}>Back to Purchase</Button>
              <Chip label={`${editItems.length} item${editItems.length === 1 ? '' : 's'}`} />
            </Stack>
          </Stack>
        </Box>
        <Divider />
        <Box sx={{ p: 2 }}>
          <Stack gap={2}>
            {itemEditor(editItems, setEditItems, true)}
          </Stack>
        </Box>
        <Stack direction="row" justifyContent="flex-end" gap={1} sx={{ p: 2, borderTop: '1px solid', borderColor: 'divider', bgcolor: 'grey.50' }}>
          <Button onClick={() => setEditItemsOpen(false)}>Cancel</Button>
          <Button variant="contained" onClick={saveItemReplacement} disabled={replaceItemsM.isPending}>Save Items</Button>
        </Stack>
      </Paper>
      ) : null}

      <Dialog open={purchaseHistoryOpen} onClose={() => setPurchaseHistoryOpen(false)} fullWidth maxWidth="md">
        <DialogTitle>Purchase History: {selectedPurchase?.invoice_number || ''}</DialogTitle>
        <DialogContent dividers>
          {purchaseHistoryQ.isLoading && <Typography color="text.secondary">Loading history...</Typography>}
          <Stack gap={1.5}>
            {(purchaseHistoryQ.data || []).map((entry) => {
              const details = purchaseHistoryDetails(entry)
              return (
                <Paper key={entry.id} variant="outlined" sx={{ p: 1.5 }}>
                  <Stack direction={{ xs: 'column', sm: 'row' }} justifyContent="space-between">
                    <Typography fontWeight={800}>{entry.action}</Typography>
                    <Typography variant="body2" color="text.secondary">{entry.event_ts}{entry.actor ? ` | ${entry.actor}` : ''}</Typography>
                  </Stack>
                  {entry.note && <Typography variant="body2" mb={1}>{entry.note}</Typography>}
                  {details.before && (
                    <Box mb={1}>
                      <Typography variant="caption" color="text.secondary">BEFORE</Typography>
                      <Typography variant="body2">Invoice {details.before.purchase.invoice_date} | Received {details.before.purchase.received_date || details.before.purchase.invoice_date} | GST {money(details.before.purchase.gst_amount)} | Total {money(details.before.purchase.total_amount)} | {details.before.purchase.is_deleted ? 'Cancelled' : 'Posted'}</Typography>
                      <Typography variant="body2">{purchaseSnapshotItems(details.before)}</Typography>
                    </Box>
                  )}
                  {details.after && (
                    <Box>
                      <Typography variant="caption" color="text.secondary">AFTER</Typography>
                      <Typography variant="body2">Invoice {details.after.purchase.invoice_date} | Received {details.after.purchase.received_date || details.after.purchase.invoice_date} | GST {money(details.after.purchase.gst_amount)} | Total {money(details.after.purchase.total_amount)} | {details.after.purchase.is_deleted ? 'Cancelled' : 'Posted'}</Typography>
                      <Typography variant="body2">{purchaseSnapshotItems(details.after)}</Typography>
                    </Box>
                  )}
                </Paper>
              )
            })}
            {!purchaseHistoryQ.isLoading && (purchaseHistoryQ.data || []).length === 0 && <Typography color="text.secondary">No purchase revisions recorded.</Typography>}
          </Stack>
        </DialogContent>
        <DialogActions><Button onClick={() => setPurchaseHistoryOpen(false)}>Close</Button></DialogActions>
      </Dialog>

      <Dialog open={cancelConfirmOpen} onClose={() => setCancelConfirmOpen(false)} fullWidth maxWidth="xs">
        <DialogTitle>Cancel Purchase?</DialogTitle>
        <DialogContent dividers>
          <Typography>Purchase stock must be untouched.</Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setCancelConfirmOpen(false)}>Back</Button>
          <Button color="error" variant="contained" onClick={() => selectedPurchaseId && cancelM.mutate(selectedPurchaseId)} disabled={cancelM.isPending}>
            Cancel Purchase
          </Button>
        </DialogActions>
      </Dialog>
    </Stack>
  )
}
