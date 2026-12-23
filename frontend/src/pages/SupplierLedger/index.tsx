import { requestError } from '../../lib/requestError'
import type { RequestError } from '../../lib/requestError'
import { toYMD } from '../../lib/date'
import { useEffect, useMemo, useState } from 'react'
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
  Menu,
  MenuItem,
  Paper,
  Stack,
  TextField,
  Typography,
} from '@mui/material'
import AddIcon from '@mui/icons-material/Add'
import DeleteIcon from '@mui/icons-material/Delete'
import EditIcon from '@mui/icons-material/Edit'
import Inventory2OutlinedIcon from '@mui/icons-material/Inventory2Outlined'
import PaymentsIcon from '@mui/icons-material/Payments'
import ArrowBackIcon from '@mui/icons-material/ArrowBack'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { fetchParties } from '../../services/parties'
import { fetchPurchaseReturns } from '../../services/purchaseReturns'
import { listIncomingStockEntries, type IncomingStockEntry } from '../../services/inventory'
import { createBrand, createCategory, fetchAllProducts, fetchBrands, fetchCategories, fetchProducts } from '../../services/products'
import {
  addSupplierPayment,
  deleteSupplierPayment,
  fetchPurchases,
  fetchSupplierLedgerSummary,
  listPurchasePayments,
  replacePurchaseItems,
  restoreSupplierPayment,
  updatePurchase,
  updateSupplierPayment,
  type PurchaseBankMode,
  type PurchasePaymentBookRow,
} from '../../services/purchases'
import type { Category, Party, Product, Purchase, PurchaseItemPayload, PurchasePayment } from '../../lib/types'
import { PRODUCT_SEARCH_MIN_CHARS, PRODUCT_SEARCH_PROMPT } from '../../lib/constants'
import { findSimilarNewProductCandidate, similarProductWarningMessage, type NewProductNameCandidate } from '../../lib/productSimilarity'
import { useToast } from '../../components/ui/Toaster'
import { LIVE_FINANCIAL_QUERY_OPTIONS } from '../../lib/financialQueries'

type DraftItem = Omit<PurchaseItemPayload, 'rounding_adjustment'> & {
  rounding_adjustment?: number | string
  key: string
  batch_group_key?: string
  existing_stock_movement_id?: number
}
type PurchaseStatusFilter = 'all' | 'open' | 'paid' | 'partial' | 'unpaid'
type LedgerTypeFilter = 'all' | 'purchase' | 'payment' | 'return' | 'writeoff'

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

function cloneItemForNewExpiry(item: DraftItem, copyPrices: boolean): DraftItem {
  return {
    ...item,
    key: Math.random().toString(36).slice(2),
    batch_group_key: item.batch_group_key || item.key,
    purchase_item_id: undefined,
    existing_inventory_item_id: undefined,
    existing_stock_movement_id: undefined,
    expiry_date: '',
    cost_price: copyPrices ? Number(item.cost_price || 0) : 0,
    mrp: copyPrices ? Number(item.mrp || 0) : 0,
    gst_percent: copyPrices ? Number(item.gst_percent || 0) : 0,
    discount_percent: copyPrices ? Number(item.discount_percent || 0) : 0,
    additional_discount_percent: copyPrices ? Number(item.additional_discount_percent || 0) : 0,
    scheme_discount_percent: copyPrices ? Number(item.scheme_discount_percent || 0) : 0,
    other_discount_percent: copyPrices ? Number(item.other_discount_percent || 0) : 0,
    discount_note: copyPrices ? String(item.discount_note || '') : '',
    discount_amount: copyPrices ? Number(item.discount_amount || 0) : 0,
    rounding_adjustment: copyPrices ? safeNumber(item.rounding_adjustment) : 0,
  }
}

function round2(n: number) {
  return Math.round(Number(n || 0) * 100) / 100
}

function safeNumber(value: unknown) {
  const numeric = Number(value)
  return Number.isFinite(numeric) ? numeric : 0
}

function money(n: number | string | null | undefined) {
  return Number(n || 0).toFixed(2)
}

function dateOnly(value?: string | null) {
  const raw = String(value || '')
  return raw.length >= 10 ? raw.slice(0, 10) : '-'
}

function dateValue(value?: string | null) {
  const raw = String(value || '')
  const time = Date.parse(raw.length === 10 ? `${raw}T00:00:00` : raw)
  return Number.isFinite(time) ? time : 0
}

function openingForSupplier(supplier?: Party | null) {
  if (!supplier) return 0
  const amount = Number(supplier.opening_balance || 0)
  return supplier.opening_balance_type === 'DR' ? -amount : amount
}

function outstandingOf(purchase: Purchase) {
  return round2(
    Math.max(
      0,
      Number(purchase.net_amount ?? purchase.total_amount ?? 0) -
        Number(purchase.paid_amount || 0) -
        Number(purchase.writeoff_amount || 0),
    ),
  )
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

function lineBaseTotal(item: Pick<DraftItem, 'sealed_qty' | 'cost_price' | 'discount_percent' | 'additional_discount_percent' | 'scheme_discount_percent' | 'other_discount_percent' | 'discount_amount' | 'rounding_adjustment'>) {
  const gross = round2(lineGrossTotal(item))
  const percentages = [
    item.discount_percent,
    item.additional_discount_percent,
    item.other_discount_percent,
    item.scheme_discount_percent,
  ].map((value) => Math.min(100, Math.max(0, Number(value || 0))))
  if (percentages.some((value) => value !== 0)) {
    const net = percentages.reduce((remaining, percent) => {
      const component = round2(remaining * percent / 100)
      return round2(Math.max(0, remaining - component))
    }, gross)
    return round2(net + safeNumber(item.rounding_adjustment))
  }
  return round2(gross - Number(item.discount_amount || 0) + safeNumber(item.rounding_adjustment))
}

function lineTotalQty(item: Pick<DraftItem, 'sealed_qty' | 'free_qty'>) {
  return Number(item.sealed_qty || 0) + Number(item.free_qty || 0)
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
  const bases = draftItems.map((item) => {
    if (purchaseItemFinanciallyMatchesDraft(item, purchase)) {
      return round2(Number(purchase?.items.find((row) => Number(row.id) === Number(item.purchase_item_id))?.line_total || 0))
    }
    return lineBaseTotal(item)
  })
  const subtotal = bases.reduce((sum, amount) => round2(sum + amount), 0)
  const financialChanged = !purchase
    || draftItems.length !== purchase.items.length
    || draftItems.some((item) => !purchaseItemFinanciallyMatchesDraft(item, purchase))
  const discount = Number(purchase?.discount_amount || 0)
  let gst = Number(purchase?.gst_amount || 0)
  if (financialChanged && subtotal > 0) {
    const factor = Math.max(0, round2(subtotal - round2(discount))) / subtotal
    const rawGst = draftItems.reduce(
      (sum, item, index) => round2(sum + round2(Math.max(0, bases[index]) * Number(item.gst_percent || 0) / 100)),
      0,
    )
    gst = round2(rawGst * factor)
  }
  const total = round2(subtotal - round2(discount) + round2(gst) + round2(Number(purchase?.rounding_adjustment || 0)))
  return { subtotal, gst, total }
}

function lineEffectiveCost(item: Pick<DraftItem, 'sealed_qty' | 'free_qty' | 'cost_price' | 'discount_percent' | 'additional_discount_percent' | 'scheme_discount_percent' | 'other_discount_percent' | 'discount_amount' | 'rounding_adjustment'>) {
  const totalQty = Number(item.sealed_qty || 0) + Number(item.free_qty || 0)
  if (totalQty <= 0) return 0
  return lineBaseTotal(item) / totalQty
}

function purchaseGstAfterInvoiceDiscount(purchase: Purchase, discountAmount: number) {
  const subtotal = round2(Number(purchase.subtotal_amount || 0))
  if (subtotal <= 0) return 0
  const taxableAfterDiscount = Math.max(0, round2(subtotal - round2(discountAmount)))
  const factor = taxableAfterDiscount / subtotal
  const lineGst = purchase.items.reduce(
    (sum, item) => round2(sum + round2(Math.max(0, Number(item.line_total || 0)) * Number(item.gst_percent || 0) / 100)),
    0,
  )
  return round2(lineGst * factor)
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

export default function SupplierLedgerPage() {
  const navigate = useNavigate()
  const toast = useToast()
  const queryClient = useQueryClient()
  const [params] = useSearchParams()
  const today = toYMD(new Date())
  const [partyId, setPartyId] = useState<number | null>(
    params.get('supplier_id') ? Number(params.get('supplier_id')) : null,
  )
  const [paymentOpen, setPaymentOpen] = useState(false)
  const [paymentWithoutBill, setPaymentWithoutBill] = useState(false)
  const [paymentType, setPaymentType] = useState<'payment' | 'writeoff' | 'credit'>('payment')
  const [paymentMode, setPaymentMode] = useState<'cash' | 'online' | 'split'>('cash')
  const [paymentAmount, setPaymentAmount] = useState('0')
  const [paymentCash, setPaymentCash] = useState('0')
  const [paymentOnline, setPaymentOnline] = useState('0')
  const [paymentBankMode, setPaymentBankMode] = useState<PurchaseBankMode>('UPI')
  const [paymentTransactionId, setPaymentTransactionId] = useState('')
  const [paymentTxnCharges, setPaymentTxnCharges] = useState('0')
  const [paymentDate, setPaymentDate] = useState(today)
  const [paymentNote, setPaymentNote] = useState('')
  const [allocationDrafts, setAllocationDrafts] = useState<Record<number, string>>({})
  const [editingPayment, setEditingPayment] = useState<PurchasePaymentBookRow | PurchasePayment | null>(null)
  const [deletePaymentTarget, setDeletePaymentTarget] = useState<PurchasePaymentBookRow | PurchasePayment | null>(null)
  const [selectedPurchaseId, setSelectedPurchaseId] = useState<number | null>(null)
  const [highlightedPaymentId, setHighlightedPaymentId] = useState<number | null>(null)
  const [editHeaderOpen, setEditHeaderOpen] = useState(false)
  const [editItemsOpen, setEditItemsOpen] = useState(false)
  const [editPartyId, setEditPartyId] = useState<number | null>(null)
  const [editInvoiceNumber, setEditInvoiceNumber] = useState('')
  const [editInvoiceDate, setEditInvoiceDate] = useState(today)
  const [editReceivedDate, setEditReceivedDate] = useState(today)
  const [editNotes, setEditNotes] = useState('')
  const [editDiscountAmount, setEditDiscountAmount] = useState('0')
  const [editRoundingAdjustment, setEditRoundingAdjustment] = useState('0')
  const [editItems, setEditItems] = useState<DraftItem[]>([makeEmptyItem()])
  const [copyExpiryPrices, setCopyExpiryPrices] = useState(true)
  const [productSearch, setProductSearch] = useState('')
  const [productSearchCategoryId, setProductSearchCategoryId] = useState<number | null>(null)
  const [inventorySearch, setInventorySearch] = useState('')
  const [inventorySearchCategoryId, setInventorySearchCategoryId] = useState<number | null>(null)
  const [categoryDialogOpen, setCategoryDialogOpen] = useState(false)
  const [categoryTargetKey, setCategoryTargetKey] = useState<string | null>(null)
  const [newCategoryName, setNewCategoryName] = useState('')
  const [brandDialogOpen, setBrandDialogOpen] = useState(false)
  const [brandTargetKey, setBrandTargetKey] = useState<string | null>(null)
  const [newBrandName, setNewBrandName] = useState('')
  const productSearchTerm = productSearch.trim()
  const canSearchProducts = productSearchTerm.length >= PRODUCT_SEARCH_MIN_CHARS || productSearchCategoryId !== null
  const inventorySearchTerm = inventorySearch.trim()
  const canSearchInventoryBatches = inventorySearchTerm.length >= PRODUCT_SEARCH_MIN_CHARS || inventorySearchCategoryId !== null
  const [purchaseStatusFilter, setPurchaseStatusFilter] = useState<PurchaseStatusFilter>('all')
  const [ledgerTypeFilter, setLedgerTypeFilter] = useState<LedgerTypeFilter>('all')
  const [ledgerSearch, setLedgerSearch] = useState('')
  const [ledgerFromDate, setLedgerFromDate] = useState('')
  const [ledgerToDate, setLedgerToDate] = useState('')
  const [showDeletedLedgerRows, setShowDeletedLedgerRows] = useState(false)
  const [actionsAnchor, setActionsAnchor] = useState<HTMLElement | null>(null)
  const [actionsPurchase, setActionsPurchase] = useState<Purchase | null>(null)
  const [actionsPayment, setActionsPayment] = useState<PurchasePaymentBookRow | PurchasePayment | null>(null)

  function closeActions() {
    setActionsAnchor(null)
    setActionsPurchase(null)
    setActionsPayment(null)
  }

  const suppliersQ = useQuery<Party[], Error>({
    queryKey: ['suppliers-ledger-select'],
    queryFn: () => fetchParties({ party_group: 'SUNDRY_CREDITOR', is_active: true }),
  })

  const purchasesQ = useQuery<Purchase[], Error>({
    queryKey: ['supplier-ledger-purchases', partyId],
    queryFn: () => fetchPurchases({ party_id: Number(partyId), limit: 500 }),
    enabled: Boolean(partyId),
    ...LIVE_FINANCIAL_QUERY_OPTIONS,
  })

  const supplierPaymentsQ = useQuery<PurchasePaymentBookRow[], Error>({
    queryKey: ['supplier-ledger-payments', partyId],
    queryFn: () => listPurchasePayments({
      party_id: Number(partyId),
      include_writeoffs: true,
      include_supplier_credit: true,
      include_deleted: true,
      limit: 2000,
    }),
    enabled: Boolean(partyId),
    ...LIVE_FINANCIAL_QUERY_OPTIONS,
  })

  const ledgerQ = useQuery({
    queryKey: ['supplier-ledger-summary', partyId],
    queryFn: () => fetchSupplierLedgerSummary(Number(partyId)),
    enabled: Boolean(partyId),
    ...LIVE_FINANCIAL_QUERY_OPTIONS,
  })

  const purchaseReturnsQ = useQuery({
    queryKey: ['supplier-ledger-purchase-returns', partyId],
    queryFn: () => fetchPurchaseReturns({ party_id: Number(partyId), include_deleted: true, limit: 1000 }),
    enabled: Boolean(partyId),
    ...LIVE_FINANCIAL_QUERY_OPTIONS,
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

  const suppliers = suppliersQ.data || []
  const categories = categoriesQ.data || []
  const brandNames = (brandsQ.data || []).map((brand) => brand.name)
  const products = canSearchProducts ? productsQ.data || [] : []
  const inventoryBatches = canSearchInventoryBatches ? inventoryBatchesQ.data || [] : []
  const categoryNameById = useMemo(
    () => new Map(categories.map((category) => [Number(category.id), category.name])),
    [categories],
  )
  const selectedSupplier = suppliers.find((supplier) => Number(supplier.id) === Number(partyId)) || null
  const purchases = purchasesQ.data || []
  const supplierPayments = supplierPaymentsQ.data || []
  const purchaseReturns = purchaseReturnsQ.data || []
  const purchaseReturnExchanges = purchaseReturns.filter((row) => (
    Number(row.settlement_purchase_id || 0) > 0
    && (Number(row.settlement_purchase_id || 0) !== Number(row.purchase_id || 0) || row.transaction_type === 'TRADE_IN')
  ))
  const openingBalance = openingForSupplier(selectedSupplier)
  const openPurchases = purchases.filter((purchase) => outstandingOf(purchase) > 0.0001)
  const paymentAllocationPurchases = purchases.filter(
    (purchase) => outstandingOf(purchase) > 0.0001 || Object.prototype.hasOwnProperty.call(allocationDrafts, Number(purchase.id)),
  )
  const openPurchaseOutstanding = openPurchases.reduce((sum, purchase) => sum + outstandingOf(purchase), 0)
  const financialsLoading = purchasesQ.isPending || supplierPaymentsQ.isPending || ledgerQ.isPending || purchaseReturnsQ.isPending
  const selectedPurchase = purchases.find((purchase) => Number(purchase.id) === Number(selectedPurchaseId)) || null

  useEffect(() => {
    const supplierId = Number(params.get('supplier_id') || 0)
    if (supplierId > 0 && supplierId !== Number(partyId || 0)) setPartyId(supplierId)
  }, [params, partyId])

  useEffect(() => {
    const paymentId = Number(params.get('payment_id') || 0)
    const purchaseId = Number(params.get('purchase_id') || 0)
    if (!paymentId || !purchaseId || !purchases.some((purchase) => Number(purchase.id) === purchaseId)) return
    setLedgerTypeFilter('all')
    setShowDeletedLedgerRows(true)
    setHighlightedPaymentId(paymentId)
    setSelectedPurchaseId(purchaseId)
  }, [params, purchases])
  const editItemsPreview = useMemo(
    () => purchaseEditPreview(editItems, selectedPurchase),
    [editItems, selectedPurchase],
  )
  const editItemsSubtotal = editItemsPreview.subtotal
  const editSubtotal = Number(selectedPurchase?.subtotal_amount || 0)
  const editDiscountValue = Number(editDiscountAmount || 0)
  const editDiscountChanged = round2(editDiscountValue) !== round2(Number(selectedPurchase?.discount_amount || 0))
  const editGstAmount = selectedPurchase && editDiscountChanged
    ? purchaseGstAfterInvoiceDiscount(selectedPurchase, editDiscountValue)
    : Number(selectedPurchase?.gst_amount || 0)
  const editRoundingValue = Number(editRoundingAdjustment || 0)
  const editBillAmount = editSubtotal - editDiscountValue + editGstAmount + editRoundingValue
  const editPaidAmount = Number(selectedPurchase?.paid_amount || 0)
  const editWriteoffAmount = Number(selectedPurchase?.writeoff_amount || 0)
  const editCoveredAmount = editPaidAmount + editWriteoffAmount
  const editOutstandingAmount = editBillAmount - editCoveredAmount
  const ledgerRows = useMemo(() => {
    const purchaseEvents = purchases.map((purchase) => ({
        id: `purchase-${purchase.id}`,
        sortTs: `${purchase.invoice_date || dateOnly(purchase.created_at)}T00:00:00`,
        sortOrder: 0,
        type: 'PURCHASE' as const,
        purchaseId: Number(purchase.id),
        paymentId: null as number | null,
        isDeleted: false,
        date: purchase.invoice_date || dateOnly(purchase.created_at),
        particulars: `Purchase ${purchase.invoice_number || `#${purchase.id}`}`,
        purchaseAmount: Number(purchase.total_amount || 0),
        returnAmount: 0,
        refundAmount: 0,
        paidAmount: 0,
        writeoffAmount: 0,
        writeoffReversalAmount: 0,
        mode: '',
        note: purchase.notes || '',
    }))

    const paymentEvents = supplierPayments.map((payment) => {
      const purchase = purchases.find((row) => Number(row.id) === Number(payment.purchase_id)) || null
      const isWriteoff = Boolean(payment.is_writeoff)
      const isSupplierCredit = Boolean(payment.is_supplier_credit)
      const isDeleted = Boolean(payment.is_deleted)
      const purchaseLabel = purchase?.invoice_number || payment.invoice_number || (payment.purchase_id ? `#${payment.purchase_id}` : '')
      const bankDetail = !isWriteoff && Number(payment.online_amount || 0) > 0
        ? ` / ${bankModeLabel(payment.bank_mode || 'UPI')}${payment.transaction_id ? ` / Txn ${payment.transaction_id}` : ''}${Number(payment.txn_charges || 0) > 0 ? ` / Charges Rs ${money(payment.txn_charges)}` : ''}`
        : ''
      return {
        id: `payment-${payment.id}`,
        sortTs: payment.paid_at || `${today}T00:00:00`,
        sortOrder: 1,
        type: isWriteoff ? 'WRITEOFF' as const : 'PAYMENT' as const,
        purchaseId: Number(payment.purchase_id || 0),
        paymentId: Number(payment.id),
        isDeleted,
        date: dateOnly(payment.paid_at),
        particulars: purchaseLabel
          ? `${isWriteoff ? 'Write-off' : isSupplierCredit ? 'Supplier credit applied' : 'Payment'} for ${purchaseLabel}`
          : `${isWriteoff ? 'Supplier write-off' : 'Supplier payment'} without bill`,
        purchaseAmount: 0,
        returnAmount: 0,
        refundAmount: 0,
        paidAmount: isWriteoff || isSupplierCredit ? 0 : Number(payment.amount || 0),
        writeoffAmount: isWriteoff ? Number(payment.amount || 0) : 0,
        writeoffReversalAmount: 0,
        mode: `${paymentModeLabel(payment.mode)}${bankDetail}`,
        note: payment.note || '',
      }
    })

    const returnEvents = purchaseReturns.map((purchaseReturn) => {
      const sourcePurchase = purchases.find((row) => Number(row.id) === Number(purchaseReturn.purchase_id))
      return {
        id: `purchase-return-${purchaseReturn.id}`,
        sortTs: `${purchaseReturn.return_date}T00:00:00`,
        sortOrder: 2,
        type: 'PURCHASE_RETURN' as const,
        purchaseId: Number(purchaseReturn.purchase_id),
        paymentId: null as number | null,
        isDeleted: Boolean(purchaseReturn.is_deleted),
        date: purchaseReturn.return_date,
        particulars: `Purchase return ${purchaseReturn.return_number}${sourcePurchase ? ` for ${sourcePurchase.invoice_number}` : ''}`,
        purchaseAmount: 0,
        returnAmount: Number(purchaseReturn.total_amount || 0),
        refundAmount: Number(purchaseReturn.refund_cash || 0) + Number(purchaseReturn.refund_online || 0),
        paidAmount: 0,
        writeoffAmount: 0,
        writeoffReversalAmount: Number(purchaseReturn.writeoff_reversal || 0),
        mode: 'Supplier credit',
        note: purchaseReturn.notes || '',
      }
    })

    const events = [...purchaseEvents, ...paymentEvents, ...returnEvents]

    events.sort((a, b) => {
      const byDate = dateValue(a.sortTs) - dateValue(b.sortTs)
      if (byDate !== 0) return byDate
      if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder
      return String(a.id).localeCompare(String(b.id))
    })

    let balance = openingBalance
    return events.map((event) => {
      const before = balance
      const delta =
        event.isDeleted
          ? 0
          : Number(event.purchaseAmount || 0) -
            Number(event.returnAmount || 0) -
            Number(event.paidAmount || 0) -
            Number(event.writeoffAmount || 0) +
            Number(event.refundAmount || 0) +
            Number(event.writeoffReversalAmount || 0)
      balance = round2(balance + delta)
      return {
        ...event,
        balanceBefore: before,
        balanceAfter: balance,
      }
    }).reverse()
  }, [openingBalance, purchaseReturns, purchases, supplierPayments, today])

  const filteredLedgerRows = useMemo(() => {
    const q = ledgerSearch.trim().toLowerCase()
    const fromValue = ledgerFromDate ? dateValue(`${ledgerFromDate}T00:00:00`) : 0
    const toValue = ledgerToDate ? dateValue(`${ledgerToDate}T23:59:59`) : Number.POSITIVE_INFINITY

    function purchaseStatusMatches(purchase: Purchase | null) {
      if (purchaseStatusFilter === 'all') return true
      if (!purchase) return false
      const outstanding = outstandingOf(purchase)
      const status = String(purchase.payment_status || '').toUpperCase()
      if (purchaseStatusFilter === 'open') return outstanding > 0.0001
      if (purchaseStatusFilter === 'paid') return outstanding <= 0.0001
      if (purchaseStatusFilter === 'partial') return status === 'PARTIAL' || (outstanding > 0.0001 && Number(purchase.paid_amount || 0) > 0)
      if (purchaseStatusFilter === 'unpaid') return status === 'UNPAID' || (outstanding > 0.0001 && Number(purchase.paid_amount || 0) <= 0)
      return true
    }

    function typeMatches(row: (typeof ledgerRows)[number]) {
      if (ledgerTypeFilter === 'all') return true
      if (ledgerTypeFilter === 'purchase') return row.type === 'PURCHASE'
      if (ledgerTypeFilter === 'payment') return row.type === 'PAYMENT'
      if (ledgerTypeFilter === 'writeoff') return row.type === 'WRITEOFF'
      if (ledgerTypeFilter === 'return') return row.type === 'PURCHASE_RETURN'
      return true
    }

    return ledgerRows.filter((row) => {
      if (!showDeletedLedgerRows && row.isDeleted) return false
      if (!typeMatches(row)) return false
      const rowDate = dateValue(row.sortTs)
      if (rowDate < fromValue || rowDate > toValue) return false
      const purchase = row.purchaseId ? purchases.find((entry) => Number(entry.id) === Number(row.purchaseId)) || null : null
      if (!purchaseStatusMatches(purchase)) return false
      if (!q) return true
      const haystack = [
        row.particulars,
        row.note,
        row.mode,
        row.purchaseId ? `purchase ${row.purchaseId}` : '',
        row.paymentId ? `payment ${row.paymentId}` : '',
        purchase?.invoice_number || '',
        purchase?.notes || '',
        ...(purchase?.items || []).map((item) => `${item.product_name || ''} ${item.brand || ''}`),
      ].join(' ').toLowerCase()
      return haystack.includes(q)
    })
  }, [ledgerFromDate, ledgerRows, ledgerSearch, ledgerToDate, ledgerTypeFilter, purchaseStatusFilter, purchases, showDeletedLedgerRows])

  const totals = useMemo(() => {
    const totalPurchases = purchases.reduce((sum, purchase) => sum + Number(purchase.total_amount || 0), 0)
    const totalReturns = purchaseReturns.filter((row) => !row.is_deleted).reduce((sum, row) => sum + Number(row.total_amount || 0), 0)
    const activePayments = supplierPayments.filter((payment) => !payment.is_deleted)
    const totalPaid = activePayments.reduce((sum, payment) => sum + (payment.is_writeoff || payment.is_supplier_credit ? 0 : Number(payment.amount || 0)), 0)
    const totalWriteoff = activePayments.reduce((sum, payment) => sum + (payment.is_writeoff ? Number(payment.amount || 0) : 0), 0)
    const totalRefunded = purchaseReturns.filter((row) => !row.is_deleted).reduce(
      (sum, row) => sum + Number(row.refund_cash || 0) + Number(row.refund_online || 0), 0,
    )
    const totalWriteoffReversed = purchaseReturns.filter((row) => !row.is_deleted).reduce(
      (sum, row) => sum + Number(row.writeoff_reversal || 0), 0,
    )
    const closingBalance = openingBalance + totalPurchases - totalReturns - totalPaid - totalWriteoff + totalRefunded + totalWriteoffReversed
    return { totalPurchases, totalReturns, totalPaid, totalWriteoff, totalRefunded, totalWriteoffReversed, closingBalance }
  }, [openingBalance, purchaseReturns, purchases, supplierPayments])

  const allocationTotal = useMemo(
    () => round2(Object.values(allocationDrafts).reduce((sum, value) => sum + Number(value || 0), 0)),
    [allocationDrafts],
  )
  const paymentShowsAllocations = !editingPayment && !paymentWithoutBill
  const paymentUsesAmountField = Boolean(editingPayment) || paymentWithoutBill || paymentType === 'payment'
  const supplierPaymentBaseTotal = paymentUsesAmountField ? round2(Number(paymentAmount || 0)) : allocationTotal
  const paymentAllocationDifference = round2(supplierPaymentBaseTotal - allocationTotal)
  const activeAllocationCount = Object.values(allocationDrafts).filter((value) => Number(value || 0) > 0).length
  const allocationIssueByPurchaseId = useMemo(() => {
    const issues: Record<number, string> = {}
    for (const [purchaseId, value] of Object.entries(allocationDrafts)) {
      const id = Number(purchaseId)
      const amount = Number(value || 0)
      const purchase = purchases.find((row) => Number(row.id) === id)
      if (Number.isNaN(amount)) {
        issues[id] = 'Invalid amount'
      } else if (amount < 0) {
        issues[id] = 'Cannot be negative'
      } else if (
        amount > 0 &&
        activeAllocationCount > 1 &&
        purchase &&
        amount > outstandingOf(purchase) + 0.01
      ) {
        issues[id] = 'Cannot exceed outstanding in a bulk allocation'
      }
    }
    return issues
  }, [activeAllocationCount, allocationDrafts, purchases])
  const hasAllocationIssues = Object.keys(allocationIssueByPurchaseId).length > 0
  const supplierPaymentCash =
    paymentType !== 'payment' || paymentMode === 'online'
      ? 0
    : paymentMode === 'cash'
        ? supplierPaymentBaseTotal
        : Number(paymentCash || 0)
  const supplierPaymentOnline =
    paymentType !== 'payment' || paymentMode === 'cash'
      ? 0
    : paymentMode === 'online'
        ? supplierPaymentBaseTotal
        : Number(paymentOnline || 0)
  const supplierPaymentTxnCharges =
    paymentType === 'payment' && supplierPaymentOnline > 0 ? Number(paymentTxnCharges || 0) : 0
  const splitPaymentInvalid =
    paymentType === 'payment' &&
    paymentMode === 'split' &&
    (Number.isNaN(supplierPaymentCash) ||
      Number.isNaN(supplierPaymentOnline) ||
      supplierPaymentCash < 0 ||
      supplierPaymentOnline < 0)
  const bankChargeInvalid =
    paymentType === 'payment' &&
    (Number.isNaN(supplierPaymentTxnCharges) || supplierPaymentTxnCharges < 0)
  const supplierPaymentTotal =
    paymentType !== 'payment' || paymentMode !== 'split'
      ? supplierPaymentBaseTotal
      : round2(supplierPaymentCash + supplierPaymentOnline)
  const allocationDifference = round2(supplierPaymentTotal - supplierPaymentBaseTotal)
  const canSavePayment =
    Boolean(partyId) &&
    supplierPaymentBaseTotal > 0 &&
    (!paymentShowsAllocations || !hasAllocationIssues) &&
    (!paymentShowsAllocations || paymentType !== 'payment' || Math.abs(paymentAllocationDifference) <= 0.01) &&
    !splitPaymentInvalid &&
    !bankChargeInvalid &&
    (paymentType !== 'payment' || Math.abs(allocationDifference) <= 0.01) &&
    (paymentType !== 'credit' || supplierPaymentBaseTotal <= Number(ledgerQ.data?.supplier_credit || 0) + 0.0001)

  useEffect(() => {
    if (!paymentOpen || paymentType !== 'payment') return
    const total = money(supplierPaymentBaseTotal)
    if (paymentMode === 'cash') {
      setPaymentCash((prev) => (prev === total ? prev : total))
      setPaymentOnline((prev) => (prev === '0' ? prev : '0'))
    } else if (paymentMode === 'online') {
      setPaymentCash((prev) => (prev === '0' ? prev : '0'))
      setPaymentOnline((prev) => (prev === total ? prev : total))
    } else if (paymentMode === 'split') {
      const cash = Number(paymentCash || 0)
      if (Number.isNaN(cash) || cash < 0) {
        setPaymentOnline((prev) => (prev === '0' ? prev : '0'))
      } else if (cash > supplierPaymentBaseTotal) {
        setPaymentCash((prev) => (prev === total ? prev : total))
        setPaymentOnline((prev) => (prev === '0' ? prev : '0'))
      } else {
        const online = money(supplierPaymentBaseTotal - cash)
        setPaymentOnline((prev) => (prev === online ? prev : online))
      }
    }
  }, [paymentMode, paymentOpen, paymentType, supplierPaymentBaseTotal])

  useEffect(() => {
    if (!paymentOpen || paymentType !== 'payment' || supplierPaymentOnline > 0) return
    setPaymentTxnCharges((prev) => (prev === '0' ? prev : '0'))
    setPaymentTransactionId((prev) => (prev === '' ? prev : ''))
  }, [paymentOpen, paymentType, supplierPaymentOnline])

  useEffect(() => {
    if (!paymentOpen || paymentBankMode === 'UPI') return
    setPaymentTransactionId((prev) => (prev === '' ? prev : ''))
  }, [paymentBankMode, paymentOpen])

  const addPaymentM = useMutation({
    mutationFn: () =>
      addSupplierPayment(Number(partyId), {
        amount: supplierPaymentBaseTotal,
        mode: paymentMode,
        bank_mode: supplierPaymentOnline > 0 ? paymentBankMode : undefined,
        transaction_id: supplierPaymentOnline > 0 && paymentBankMode === 'UPI' ? paymentTransactionId.trim() || undefined : undefined,
        cash_amount: supplierPaymentCash,
        online_amount: supplierPaymentOnline,
        txn_charges: supplierPaymentTxnCharges,
        payment_date: paymentDate,
        note: paymentNote.trim() || undefined,
        is_writeoff: paymentType === 'writeoff',
        use_supplier_credit: paymentType === 'credit',
        allocations: paymentWithoutBill
          ? []
          : Object.entries(allocationDrafts)
            .map(([purchaseId, amount]) => ({ purchase_id: Number(purchaseId), amount: Number(amount || 0) }))
            .filter((allocation) => allocation.amount > 0),
      }),
    onSuccess: () => {
      toast.push(paymentType === 'writeoff' ? 'Write-off added' : paymentType === 'credit' ? 'Supplier credit applied' : 'Supplier payment added', 'success')
      setPaymentOpen(false)
      setPaymentWithoutBill(false)
      setPaymentType('payment')
      setPaymentMode('cash')
      setPaymentAmount('0')
      setPaymentCash('0')
      setPaymentOnline('0')
      setPaymentBankMode('UPI')
      setPaymentTxnCharges('0')
      setPaymentDate(today)
      setPaymentNote('')
      setAllocationDrafts({})
      queryClient.invalidateQueries({ queryKey: ['supplier-ledger-purchases'] })
      queryClient.invalidateQueries({ queryKey: ['supplier-ledger-payments'] })
      queryClient.invalidateQueries({ queryKey: ['purchases-list'] })
      queryClient.invalidateQueries({ queryKey: ['purchase-detail'] })
      queryClient.invalidateQueries({ queryKey: ['supplier-ledger-summary'] })
      queryClient.invalidateQueries({ queryKey: ['cashbook-summary'] })
      queryClient.invalidateQueries({ queryKey: ['bankbook-summary'] })
      queryClient.invalidateQueries({ queryKey: ['cashbook-purchase-payments-day'] })
      queryClient.invalidateQueries({ queryKey: ['cashbook-all-purchase-payments'] })
      queryClient.invalidateQueries({ queryKey: ['bankbook-purchase-payments-day'] })
      queryClient.invalidateQueries({ queryKey: ['bankbook-all-purchase-payments'] })
    },
    onError: (err: RequestError) => toast.push(String(err?.response?.data?.detail || err?.message || 'Failed to add payment'), 'error'),
  })

  const restorePaymentM = useMutation({
    mutationFn: ({ supplierId, paymentId }: { supplierId: number; paymentId: number }) => restoreSupplierPayment(supplierId, paymentId),
    onSuccess: () => {
      toast.push('Payment restored', 'success')
      queryClient.invalidateQueries({ queryKey: ['supplier-ledger-purchases'] })
      queryClient.invalidateQueries({ queryKey: ['supplier-ledger-payments'] })
      queryClient.invalidateQueries({ queryKey: ['purchases-list'] })
      queryClient.invalidateQueries({ queryKey: ['purchase-detail'] })
      queryClient.invalidateQueries({ queryKey: ['supplier-ledger-summary'] })
      queryClient.invalidateQueries({ queryKey: ['cashbook-summary'] })
      queryClient.invalidateQueries({ queryKey: ['bankbook-summary'] })
      queryClient.invalidateQueries({ queryKey: ['cashbook-purchase-payments-day'] })
      queryClient.invalidateQueries({ queryKey: ['cashbook-all-purchase-payments'] })
      queryClient.invalidateQueries({ queryKey: ['bankbook-purchase-payments-day'] })
      queryClient.invalidateQueries({ queryKey: ['bankbook-all-purchase-payments'] })
    },
    onError: (err: RequestError) => toast.push(String(err?.response?.data?.detail || err?.message || 'Failed to restore payment'), 'error'),
  })

  const updatePaymentM = useMutation({
    mutationFn: ({ supplierId, paymentId, payload }: { supplierId: number; paymentId: number; payload: any }) =>
      updateSupplierPayment(supplierId, paymentId, payload),
    onSuccess: () => {
      toast.push('Payment updated', 'success')
      resetPaymentDialog()
      queryClient.invalidateQueries({ queryKey: ['supplier-ledger-purchases'] })
      queryClient.invalidateQueries({ queryKey: ['supplier-ledger-payments'] })
      queryClient.invalidateQueries({ queryKey: ['purchases-list'] })
      queryClient.invalidateQueries({ queryKey: ['purchase-detail'] })
      queryClient.invalidateQueries({ queryKey: ['supplier-ledger-summary'] })
      queryClient.invalidateQueries({ queryKey: ['cashbook-summary'] })
      queryClient.invalidateQueries({ queryKey: ['bankbook-summary'] })
      queryClient.invalidateQueries({ queryKey: ['cashbook-purchase-payments-day'] })
      queryClient.invalidateQueries({ queryKey: ['cashbook-all-purchase-payments'] })
      queryClient.invalidateQueries({ queryKey: ['bankbook-purchase-payments-day'] })
      queryClient.invalidateQueries({ queryKey: ['bankbook-all-purchase-payments'] })
    },
    onError: (err: RequestError) => toast.push(String(err?.response?.data?.detail || err?.message || 'Failed to update payment'), 'error'),
  })

  const deletePaymentM = useMutation({
    mutationFn: ({ supplierId, paymentId }: { supplierId: number; paymentId: number }) =>
      deleteSupplierPayment(supplierId, paymentId),
    onSuccess: () => {
      toast.push('Payment deleted', 'success')
      setDeletePaymentTarget(null)
      queryClient.invalidateQueries({ queryKey: ['supplier-ledger-purchases'] })
      queryClient.invalidateQueries({ queryKey: ['supplier-ledger-payments'] })
      queryClient.invalidateQueries({ queryKey: ['purchases-list'] })
      queryClient.invalidateQueries({ queryKey: ['purchase-detail'] })
      queryClient.invalidateQueries({ queryKey: ['supplier-ledger-summary'] })
      queryClient.invalidateQueries({ queryKey: ['cashbook-summary'] })
      queryClient.invalidateQueries({ queryKey: ['bankbook-summary'] })
      queryClient.invalidateQueries({ queryKey: ['cashbook-purchase-payments-day'] })
      queryClient.invalidateQueries({ queryKey: ['cashbook-all-purchase-payments'] })
      queryClient.invalidateQueries({ queryKey: ['bankbook-purchase-payments-day'] })
      queryClient.invalidateQueries({ queryKey: ['bankbook-all-purchase-payments'] })
    },
    onError: (err: RequestError) => toast.push(String(err?.response?.data?.detail || err?.message || 'Failed to delete payment'), 'error'),
  })

  const updateM = useMutation({
    mutationFn: ({ id, payload }: { id: number; payload: any }) => updatePurchase(id, payload),
    onSuccess: (purchase) => {
      toast.push('Purchase updated', 'success')
      setEditHeaderOpen(false)
      setPartyId(Number(purchase.party_id))
      queryClient.invalidateQueries({ queryKey: ['supplier-ledger-purchases'] })
      queryClient.invalidateQueries({ queryKey: ['purchases-list'] })
      queryClient.invalidateQueries({ queryKey: ['supplier-ledger-summary'] })
      queryClient.invalidateQueries({ queryKey: ['stock-card-product-ledger'] })
      queryClient.invalidateQueries({ queryKey: ['stock-card-batch-ledger'] })
    },
    onError: (err: RequestError) => toast.push(String(err?.response?.data?.detail || err?.message || 'Failed to update purchase'), 'error'),
  })

  const replaceItemsM = useMutation({
    mutationFn: ({ id, items }: { id: number; items: PurchaseItemPayload[] }) => replacePurchaseItems(id, items),
    onSuccess: (purchase) => {
      toast.push('Purchase items updated', 'success')
      setEditItemsOpen(false)
      setPartyId(Number(purchase.party_id))
      queryClient.invalidateQueries({ queryKey: ['supplier-ledger-purchases'] })
      queryClient.invalidateQueries({ queryKey: ['purchases-list'] })
      queryClient.invalidateQueries({ queryKey: ['supplier-ledger-summary'] })
      queryClient.invalidateQueries({ queryKey: ['lots'] })
      queryClient.invalidateQueries({ queryKey: ['inventory-items'] })
      queryClient.invalidateQueries({ queryKey: ['dash-inventory-stats'] })
      queryClient.invalidateQueries({ queryKey: ['dash-inventory'] })
    },
    onError: (err: RequestError) => toast.push(String(err?.response?.data?.detail || err?.message || 'Failed to update purchase items'), 'error'),
  })

  const createCategoryM = useMutation({
    mutationFn: createCategory,
    onSuccess: (category) => {
      toast.push('Category added', 'success')
      queryClient.invalidateQueries({ queryKey: ['purchase-categories'] })
      queryClient.invalidateQueries({ queryKey: ['product-categories-master'] })
      if (categoryTargetKey) {
        patchEditItemGroup(categoryTargetKey, { category_id: Number(category.id) })
      }
      setCategoryDialogOpen(false)
      setCategoryTargetKey(null)
      setNewCategoryName('')
    },
    onError: (err: RequestError) => toast.push(String(err?.response?.data?.detail || err?.message || 'Failed to add category'), 'error'),
  })

  const createBrandM = useMutation({
    mutationFn: createBrand,
    onSuccess: (brand) => {
      toast.push('Brand added', 'success')
      queryClient.invalidateQueries({ queryKey: ['purchase-brands'] })
      queryClient.invalidateQueries({ queryKey: ['brand-master'] })
      if (brandTargetKey) {
        patchEditItemGroup(brandTargetKey, { brand: brand.name, product_id: undefined, existing_inventory_item_id: undefined, existing_stock_movement_id: undefined })
      }
      setBrandDialogOpen(false)
      setBrandTargetKey(null)
      setNewBrandName('')
    },
    onError: (err: RequestError) => toast.push(String(err?.response?.data?.detail || err?.message || 'Failed to add brand'), 'error'),
  })

  function openPaymentDialog(purchase?: Purchase | null) {
    const target = purchase || null
    const withoutBill = !target && openPurchases.length === 0
    const targetAmount = target ? money(outstandingOf(target)) : '0'
    setEditingPayment(null)
    setPaymentType('payment')
    setPaymentWithoutBill(withoutBill)
    setPaymentMode('cash')
    setPaymentAmount(targetAmount)
    setPaymentCash(targetAmount)
    setPaymentOnline('0')
    setPaymentBankMode('UPI')
    setPaymentTransactionId('')
    setPaymentTxnCharges('0')
    setPaymentDate(today)
    setPaymentNote('')
    const allocationRows = target && !openPurchases.some((row) => Number(row.id) === Number(target.id))
      ? [target, ...openPurchases]
      : openPurchases
    setAllocationDrafts(
      Object.fromEntries(
        allocationRows.map((row) => [
          Number(row.id),
          target && Number(target.id) === Number(row.id) ? money(outstandingOf(row)) : '0',
        ]),
      ),
    )
    setPaymentOpen(true)
  }

  function resetPaymentDialog() {
    setPaymentOpen(false)
    setPaymentWithoutBill(false)
    setEditingPayment(null)
    setPaymentType('payment')
    setPaymentMode('cash')
    setPaymentAmount('0')
    setPaymentCash('0')
    setPaymentOnline('0')
    setPaymentBankMode('UPI')
    setPaymentTransactionId('')
    setPaymentTxnCharges('0')
    setPaymentDate(today)
    setPaymentNote('')
    setAllocationDrafts({})
  }

  function openEditPayment(payment: PurchasePaymentBookRow | PurchasePayment) {
    setEditingPayment(payment)
    setPaymentWithoutBill(false)
    setPaymentType(payment.is_writeoff ? 'writeoff' : 'payment')
    setPaymentMode(payment.is_writeoff ? 'cash' : ((payment.mode as 'cash' | 'online' | 'split') || 'cash'))
    setPaymentAmount(String(Number(payment.amount || 0)))
    setPaymentCash(String(Number(payment.cash_amount || 0)))
    setPaymentOnline(String(Number(payment.online_amount || 0)))
    setPaymentBankMode((payment.bank_mode || 'UPI') as PurchaseBankMode)
    setPaymentTransactionId(payment.transaction_id || '')
    setPaymentTxnCharges(String(Number(payment.txn_charges || 0)))
    setPaymentDate(String(payment.paid_at || '').slice(0, 10) || today)
    setPaymentNote(payment.note || '')
    setAllocationDrafts({})
    setPaymentOpen(true)
  }

  function openPaymentInBill(purchaseId: number, paymentId: number) {
    if (!purchaseId) return
    setSelectedPurchaseId(purchaseId)
    setHighlightedPaymentId(paymentId)
  }

  function savePayment() {
    if (!canSavePayment) {
      toast.push('Check supplier, amount, allocations, split payment, and bank charges before saving', 'error')
      return
    }
    if (paymentType === 'payment') {
      let supplierCreditCreated = 0
      let billOutstanding = 0
      if (editingPayment && Number(editingPayment.purchase_id || 0) > 0) {
        const purchase = purchases.find((row) => Number(row.id) === Number(editingPayment.purchase_id))
        if (purchase) {
          billOutstanding = round2(outstandingOf(purchase) + Number(editingPayment.amount || 0))
          supplierCreditCreated = round2(Math.max(0, supplierPaymentBaseTotal - billOutstanding))
        }
      } else if (!paymentWithoutBill) {
        for (const [purchaseId, value] of Object.entries(allocationDrafts)) {
          const purchase = purchases.find((row) => Number(row.id) === Number(purchaseId))
          if (!purchase) continue
          const applied = Number(value || 0)
          if (applied > outstandingOf(purchase) + 0.01) {
            billOutstanding = outstandingOf(purchase)
            supplierCreditCreated = round2(applied - billOutstanding)
            break
          }
        }
      }
      if (supplierCreditCreated > 0.01 && !window.confirm(
        `Bill outstanding is Rs ${money(billOutstanding)} and payment is Rs ${money(billOutstanding + supplierCreditCreated)}. ` +
        `Rs ${money(supplierCreditCreated)} will be saved as supplier credit from this bill. Continue?`,
      )) return
    }
    if (editingPayment) {
      if (!partyId) return
      updatePaymentM.mutate({
        supplierId: Number(partyId),
        paymentId: Number(editingPayment.id),
        payload: {
          amount: supplierPaymentBaseTotal,
          mode: paymentMode,
          bank_mode: supplierPaymentOnline > 0 ? paymentBankMode : undefined,
          transaction_id: supplierPaymentOnline > 0 && paymentBankMode === 'UPI' ? paymentTransactionId.trim() || undefined : undefined,
          cash_amount: supplierPaymentCash,
          online_amount: supplierPaymentOnline,
          txn_charges: supplierPaymentTxnCharges,
          paid_at: paymentDate,
          note: paymentNote.trim() || undefined,
          is_writeoff: paymentType === 'writeoff',
        },
      })
      return
    }
    addPaymentM.mutate()
  }

  function setDraft(purchaseId: number, value: string) {
    setAllocationDrafts((prev) => ({ ...prev, [purchaseId]: value }))
  }

  function setModeAndAmounts(next: 'cash' | 'online' | 'split') {
    setPaymentMode(next)
    const total = money(supplierPaymentBaseTotal)
    if (next === 'cash') {
      setPaymentCash(total)
      setPaymentOnline('0')
      setPaymentTransactionId('')
      setPaymentTxnCharges('0')
    }
    if (next === 'online') {
      setPaymentCash('0')
      setPaymentOnline(total)
    }
    if (next === 'split') {
      setPaymentCash(total)
      setPaymentOnline('0')
    }
  }

  function setSplitCashAmount(value: string) {
    const cash = Number(value || 0)
    if (Number.isNaN(cash) || cash < 0) {
      setPaymentCash(value)
      setPaymentOnline('0')
      return
    }
    setPaymentCash(value)
    setPaymentOnline(money(Math.max(0, supplierPaymentBaseTotal - cash)))
  }

  function setSplitOnlineAmount(value: string) {
    const online = Number(value || 0)
    if (Number.isNaN(online) || online < 0) {
      setPaymentOnline(value)
      setPaymentCash('0')
      return
    }
    setPaymentOnline(value)
    setPaymentCash(money(Math.max(0, supplierPaymentBaseTotal - online)))
  }

  function applyFullOutstanding(purchase: Purchase) {
    const purchaseId = Number(purchase.id)
    const usedElsewhere = Object.entries(allocationDrafts).reduce(
      (sum, [id, value]) => Number(id) === purchaseId ? sum : sum + Number(value || 0),
      0,
    )
    const available = paymentType === 'payment'
      ? Math.max(0, supplierPaymentBaseTotal - usedElsewhere)
      : outstandingOf(purchase)
    const amount = money(Math.min(outstandingOf(purchase), available))
    setPaymentWithoutBill(false)
    setAllocationDrafts((prev) => ({ ...prev, [purchaseId]: amount }))
  }

  function fillPaymentAllocations() {
    let remaining = supplierPaymentBaseTotal
    const next: Record<number, string> = {}
    for (const purchase of paymentAllocationPurchases) {
      const amount = Math.min(outstandingOf(purchase), Math.max(0, remaining))
      next[Number(purchase.id)] = money(amount)
      remaining = round2(Math.max(0, remaining - amount))
    }
    setAllocationDrafts(next)
  }

  function clearPaymentAllocations() {
    setAllocationDrafts(Object.fromEntries(paymentAllocationPurchases.map((purchase) => [Number(purchase.id), '0'])))
  }

  function supplierNameFor(id: number) {
    return suppliers.find((supplier) => Number(supplier.id) === Number(id))?.name || `Supplier #${id}`
  }

  function openEditHeader() {
    if (!selectedPurchase) return
    setEditPartyId(Number(selectedPurchase.party_id))
    setEditInvoiceNumber(selectedPurchase.invoice_number || '')
    setEditInvoiceDate(selectedPurchase.invoice_date || today)
    setEditReceivedDate(selectedPurchase.received_date || selectedPurchase.invoice_date || today)
    setEditNotes(selectedPurchase.notes || '')
    setEditDiscountAmount(String(selectedPurchase.discount_amount || 0))
    setEditRoundingAdjustment(String(selectedPurchase.rounding_adjustment || 0))
    setEditHeaderOpen(true)
  }

  function openEditItems() {
    if (!selectedPurchase) return
    setEditItems((selectedPurchase.items || []).map((item) => ({
      key: Math.random().toString(36).slice(2),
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
      discount_amount: item.discount_amount,
      rounding_adjustment: item.rounding_adjustment || 0,
      loose_sale_enabled: false,
      parent_unit_name: '',
      child_unit_name: '',
      conversion_qty: undefined,
    })))
    setEditItemsOpen(true)
  }

  function patchEditItem(key: string, patch: Partial<DraftItem>) {
    setEditItems((prev) => prev.map((item) => (item.key === key ? { ...item, ...patch } : item)))
  }

  function patchEditItemGroup(key: string, patch: Partial<DraftItem>) {
    setEditItems((prev) => {
      const source = prev.find((item) => item.key === key)
      if (!source) return prev
      const groupKey = source.batch_group_key || source.key
      return prev.map((item) => ((item.batch_group_key || item.key) === groupKey ? { ...item, ...patch } : item))
    })
  }

  function applyProduct(itemKey: string, product: Product | null) {
    if (!product) return
    patchEditItemGroup(itemKey, {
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
  }

  function applyExistingInventory(itemKey: string, incomingEntry: IncomingStockEntry | null) {
    if (!incomingEntry) return
    const incomingProduct = incomingEntry.product_id
      ? products.find((product) => Number(product.id) === Number(incomingEntry.product_id))
      : null
    patchEditItem(itemKey, {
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
    })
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

  function cleanEditItems() {
    return editItems.map(({ key, batch_group_key, existing_stock_movement_id, ...item }) => ({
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
        gst_amount: 0,
        rounding_adjustment: Number(editRoundingAdjustment || 0),
      },
    })
  }

  async function confirmNewProductNames(draftItems: NewProductNameCandidate[]) {
    const similar = findSimilarNewProductCandidate(
      await fetchAllProducts({ active_only: false }),
      draftItems,
    )
    if (!similar) return true
    return window.confirm(similarProductWarningMessage(similar.name, similar.match))
  }

  async function saveItemEdit() {
    if (!selectedPurchaseId) return
    const cleaned = cleanEditItems()
    if (cleaned.some((item) => !item.product_name)) {
      toast.push('Every purchase item needs a product name', 'error')
      return
    }
    if (cleaned.some((item) => !item.expiry_date)) {
      toast.push('Every purchase item needs an expiry date', 'error')
      return
    }
    if (cleaned.some((item) => Number(item.sealed_qty || 0) < 0 || Number(item.free_qty || 0) < 0)) {
      toast.push('Qty and free qty cannot be negative', 'error')
      return
    }
    if (cleaned.some((item) => lineTotalQty(item) <= 0)) {
      toast.push('Each purchase item needs paid qty or free qty greater than 0', 'error')
      return
    }
    const preview = purchaseEditPreview(cleaned as DraftItem[], selectedPurchase)
    const settled = round2(Number(selectedPurchase?.paid_amount || 0) + Number(selectedPurchase?.writeoff_amount || 0))
    if (preview.total + 0.0001 < settled) {
      toast.push(`Cannot save: new bill total Rs ${money(preview.total)} is below settled amount Rs ${money(settled)}. Edit or remove the payment first.`, 'error')
      return
    }
    try {
      const ok = await confirmNewProductNames(cleaned)
      if (!ok) return
    } catch (caught) {
      const err = requestError(caught)
      toast.push(String(err?.response?.data?.detail || err?.message || 'Could not check similar products'), 'error')
      return
    }
    replaceItemsM.mutate({ id: selectedPurchaseId, items: cleaned })
  }

  function editItemEditor() {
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
    const addExpiryBatch = (source: DraftItem) => {
      const next = cloneItemForNewExpiry(source, copyExpiryPrices)
      setEditItems((prev) => {
        const sourceIndex = prev.findIndex((row) => row.key === source.key)
        if (sourceIndex < 0) return [...prev, next]
        const groupKey = source.batch_group_key || source.key
        const grouped = prev.map((row) => (row.key === source.key ? { ...row, batch_group_key: groupKey } : row))
        return [
          ...grouped.slice(0, sourceIndex + 1),
          next,
          ...grouped.slice(sourceIndex + 1),
        ]
      })
    }
    return (
      <Paper variant="outlined" sx={{ overflow: 'hidden' }}>
        <Stack
          direction={{ xs: 'column', md: 'row' }}
          justifyContent="space-between"
          alignItems={{ md: 'center' }}
          gap={1}
          sx={{ px: 2, py: 1.5, bgcolor: 'rgba(31,107,74,0.05)', borderBottom: '1px solid', borderColor: 'divider' }}
        >
          <Box>
            <Typography variant="subtitle1" fontWeight={700}>Purchase Items</Typography>
            <Typography variant="caption" color="text.secondary">
              {editItems.length} item{editItems.length === 1 ? '' : 's'} · Items net {money(editItemsSubtotal)} · Free qty reduces average rate
            </Typography>
          </Box>
          <Stack direction="row" gap={1} alignItems="center" flexWrap="wrap">
            <FormControlLabel
              control={<Checkbox size="small" checked={copyExpiryPrices} onChange={(e) => setCopyExpiryPrices(e.target.checked)} />}
              label="Copy prices"
              sx={{ m: 0 }}
            />
            <Button variant="outlined" startIcon={<AddIcon />} onClick={() => setEditItems((prev) => [...prev, makeEmptyItem()])}>Add Product</Button>
          </Stack>
        </Stack>

        <Stack divider={<Divider flexItem />} sx={{ p: 0 }}>
          {editItems.map((item, index) => {
            const groupKey = item.batch_group_key || item.key
            const firstGroupIndex = editItems.findIndex((row) => (row.batch_group_key || row.key) === groupKey)
            if (firstGroupIndex !== index) return null
            const groupItems = editItems.filter((row) => (row.batch_group_key || row.key) === groupKey)
            const groupPaidQty = groupItems.reduce((sum, row) => sum + Number(row.sealed_qty || 0), 0)
            const groupFreeQty = groupItems.reduce((sum, row) => sum + Number(row.free_qty || 0), 0)
            const groupTotal = groupItems.reduce((sum, row) => sum + lineBaseTotal(row), 0)
            return (
            <Box key={item.key} sx={{ p: 1.5, bgcolor: 'background.paper' }}>
              <Stack gap={1.25}>
                <Stack direction="row" justifyContent="space-between" alignItems="flex-start" gap={1} flexWrap="wrap">
                  <Stack direction="row" gap={1} alignItems="center" flexWrap="wrap" sx={{ minWidth: 0 }}>
                    <Chip size="small" label={`Item ${index + 1}`} />
                    {item.existing_inventory_item_id ? (
                      <Chip
                        size="small"
                        color="info"
                        icon={<Inventory2OutlinedIcon />}
                        label={`Linked Stock #${item.existing_inventory_item_id}${item.existing_stock_movement_id ? ` / In #${item.existing_stock_movement_id}` : ''}`}
                        variant="outlined"
                      />
                    ) : null}
                    <Typography variant="caption" color="text.secondary">
                      {item.product_name || 'New purchase item'}
                    </Typography>
                    {groupItems.length > 1 ? <Chip size="small" color="primary" variant="outlined" label={`${groupItems.length} expiries`} /> : null}
                    <Chip size="small" variant="outlined" label={`Qty ${groupPaidQty}`} />
                    <Chip size="small" variant="outlined" label={`Free ${groupFreeQty}`} />
                    <Chip size="small" variant="outlined" label={`Item Total ${money(groupTotal)}`} />
                  </Stack>
                  <Stack direction="row" gap={1} flexWrap="wrap" justifyContent="flex-end">
                    <Button size="small" variant="outlined" startIcon={<AddIcon />} onClick={() => addExpiryBatch(item)}>
                      Add Expiry
                    </Button>
                    <Button
                      color="error"
                      size="small"
                      variant="outlined"
                      startIcon={<DeleteIcon />}
                      onClick={() => setEditItems((prev) => (prev.length === 1 ? prev : prev.filter((row) => (row.batch_group_key || row.key) !== groupKey)))}
                    >
                      Remove
                    </Button>
                  </Stack>
                </Stack>
                <Grid container spacing={1.25} alignItems="center">
                  <Grid item xs={12} md={3}>
                    <Stack direction="row" gap={1}>
                      <TextField size="small" select label="Category" value={item.category_id ?? ''} onChange={(e) => patchEditItemGroup(item.key, { category_id: e.target.value ? Number(e.target.value) : undefined })} fullWidth>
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
                        const categoryName = option.category_id ? categoryNameById.get(Number(option.category_id)) : ''
                        return `${option.name}${option.brand ? ` | ${option.brand}` : ''}${categoryName ? ` | ${categoryName}` : ''}`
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
                      onChange={(_, value) => applyProduct(item.key, value)}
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
                        if (value) applyExistingInventory(item.key, value)
                        else patchEditItem(item.key, { existing_inventory_item_id: undefined, existing_stock_movement_id: undefined })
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
                            color: "red",
                          },
                          "& .MuiInputLabel-root.Mui-focused": {
                            color: "red",
                          },
                        }}
                      />
                    )}
                    />
                  </Grid>
                  <Grid item xs={12} md={3.5}>
                    <TextField size="small" label="Product Name" value={item.product_name} onChange={(e) => patchEditItemGroup(item.key, { product_name: e.target.value, product_id: undefined, existing_inventory_item_id: undefined, existing_stock_movement_id: undefined })} fullWidth />
                  </Grid>
                  <Grid item xs={12} md={2}>
                    <Stack direction="row" gap={1}>
                      <Autocomplete
                        freeSolo
                        size="small"
                        options={brandNames}
                        value={item.brand || ''}
                        onChange={(_, value) => patchEditItemGroup(item.key, { brand: typeof value === 'string' ? value : value || '', product_id: undefined, existing_inventory_item_id: undefined, existing_stock_movement_id: undefined })}
                        onInputChange={(_, value, reason) => {
                          if (reason === 'input' || reason === 'clear') {
                            patchEditItemGroup(item.key, { brand: value, product_id: undefined, existing_inventory_item_id: undefined, existing_stock_movement_id: undefined })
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
                    <TextField size="small" label="Alias" value={item.alias || ''} onChange={(e) => patchEditItemGroup(item.key, { alias: e.target.value })} fullWidth />
                  </Grid>

                  <Grid item xs={12}>
                    <Typography variant="caption" color="text.secondary" fontWeight={700}>
                      Batch, quantity, and invoice math
                    </Typography>
                  </Grid>
                  <Grid item xs={6} md={1.6}>
                    <TextField size="small" label="Expiry" type="date" value={item.expiry_date || ''} onChange={(e) => patchEditItem(item.key, { expiry_date: e.target.value })} InputLabelProps={{ shrink: true }} required fullWidth />
                  </Grid>
                  <Grid item xs={6} md={1}>
                    <TextField size="small" label="Rack" type="number" value={item.rack_number ?? 0} onChange={(e) => patchEditItem(item.key, { rack_number: Number(e.target.value) })} fullWidth />
                  </Grid>
                  <Grid item xs={6} md={1}>
                    <TextField size="small" label="Qty" type="number" value={item.sealed_qty} onChange={(e) => patchEditItem(item.key, { sealed_qty: Number(e.target.value) })} fullWidth />
                  </Grid>
                  <Grid item xs={6} md={1}>
                    <TextField size="small" label="Free" type="number" value={item.free_qty || 0} onChange={(e) => patchEditItem(item.key, { free_qty: Number(e.target.value) })} fullWidth />
                  </Grid>
                  <Grid item xs={6} md={1.2}>
                    <TextField size="small" label="Rate" type="number" value={item.cost_price} onChange={(e) => patchEditItem(item.key, { cost_price: Number(e.target.value) })} fullWidth />
                  </Grid>
                  <Grid item xs={6} md={1.2}>
                    <TextField size="small" label="MRP" type="number" value={item.mrp} onChange={(e) => patchEditItem(item.key, { mrp: Number(e.target.value) })} fullWidth />
                  </Grid>
                  <Grid item xs={6} md={1.2}>
                    <TextField size="small" label="Discount 1 %" type="number" value={item.discount_percent || 0} inputProps={{ min: 0, max: 100, step: 0.01 }} onChange={(e) => patchEditItem(item.key, { discount_percent: Number(e.target.value) })} fullWidth />
                  </Grid>
                  <Grid item xs={6} md={1.2}>
                    <TextField size="small" label="Discount 2 %" type="number" value={item.additional_discount_percent || 0} inputProps={{ min: 0, max: 100, step: 0.01 }} onChange={(e) => patchEditItem(item.key, { additional_discount_percent: Number(e.target.value) })} fullWidth />
                  </Grid>
                  <Grid item xs={6} md={1.2}>
                    <TextField size="small" label="Discount 3 %" type="number" value={item.other_discount_percent || 0} inputProps={{ min: 0, max: 100, step: 0.01 }} onChange={(e) => patchEditItem(item.key, { other_discount_percent: Number(e.target.value) })} fullWidth />
                  </Grid>
                  <Grid item xs={6} md={1.2}>
                    <TextField size="small" label="Scheme Discount %" type="number" value={item.scheme_discount_percent || 0} inputProps={{ min: 0, max: 100, step: 0.01 }} onChange={(e) => patchEditItem(item.key, { scheme_discount_percent: Number(e.target.value) })} fullWidth />
                  </Grid>
                  <Grid item xs={6} md={1.5}>
                    <TextField size="small" label="Scheme Note" placeholder="e.g. 5+1" value={item.discount_note || ''} onChange={(e) => patchEditItem(item.key, { discount_note: e.target.value })} inputProps={{ maxLength: 80 }} fullWidth />
                  </Grid>
                  <Grid item xs={6} md={1.2}>
                    <TextField size="small" label="Discount (Rs)" type="number" value={item.discount_amount || 0} onChange={(e) => patchEditItem(item.key, { discount_amount: Number(e.target.value), discount_percent: 0, additional_discount_percent: 0, scheme_discount_percent: 0, other_discount_percent: 0 })} fullWidth />
                  </Grid>
                  <Grid item xs={6} md={1.2}>
                    <TextField size="small" label="Round Off (+/-)" type="number" value={item.rounding_adjustment ?? 0} onChange={(e) => patchEditItem(item.key, { rounding_adjustment: e.target.value })} fullWidth />
                  </Grid>
                  <Grid item xs={12} md={2.8}>
                    <Stack gap={0.75}>
                      <Stack direction="row" gap={1} alignItems="center" justifyContent="space-between">
                        <FormControlLabel
                          control={<Checkbox size="small" checked={Boolean(item.loose_sale_enabled)} onChange={(e) => patchEditItemGroup(item.key, { loose_sale_enabled: e.target.checked })} />}
                          label="Loose"
                          sx={{ m: 0 }}
                        />
                        <Typography variant="subtitle2" sx={{ minWidth: 80, textAlign: 'right' }}>
                          {money(lineBaseTotal(item))}
                        </Typography>
                      </Stack>
                      <Stack direction="row" gap={0.75} flexWrap="wrap">
                        <Chip size="small" label={`Gross ${money(lineGrossTotal(item))}`} variant="outlined" />
                        <Chip size="small" label={`Total Inward ${Number(item.sealed_qty || 0) + Number(item.free_qty || 0)}`} variant="outlined" />
                        <Chip
                          size="small"
                          color={Number(item.free_qty || 0) > 0 ? 'success' : 'default'}
                          label={`Avg Rate ${money(lineEffectiveCost(item))}`}
                          variant={Number(item.free_qty || 0) > 0 ? 'filled' : 'outlined'}
                        />
                      </Stack>
                    </Stack>
                  </Grid>
                  {groupItems.slice(1).map((batch, batchIndex) => (
                    <Grid item xs={12} key={batch.key}>
                      <Paper variant="outlined" sx={{ p: 1.25, bgcolor: 'rgba(31,107,74,0.025)' }}>
                        <Stack direction="row" justifyContent="space-between" alignItems="center" gap={1} sx={{ mb: 1 }}>
                          <Typography variant="caption" color="text.secondary" fontWeight={700}>
                            Expiry {batchIndex + 2}
                          </Typography>
                          <Button
                            color="error"
                            size="small"
                            variant="text"
                            onClick={() => setEditItems((prev) => prev.filter((row) => row.key !== batch.key))}
                          >
                            Remove Expiry
                          </Button>
                        </Stack>
                        <Grid container spacing={1.25} alignItems="center">
                          <Grid item xs={6} md={1.6}>
                            <TextField size="small" label="Expiry" type="date" value={batch.expiry_date || ''} onChange={(e) => patchEditItem(batch.key, { expiry_date: e.target.value })} InputLabelProps={{ shrink: true }} required fullWidth />
                          </Grid>
                          <Grid item xs={6} md={1}>
                            <TextField size="small" label="Rack" type="number" value={batch.rack_number ?? 0} onChange={(e) => patchEditItem(batch.key, { rack_number: Number(e.target.value) })} fullWidth />
                          </Grid>
                          <Grid item xs={6} md={1}>
                            <TextField size="small" label="Qty" type="number" value={batch.sealed_qty} onChange={(e) => patchEditItem(batch.key, { sealed_qty: Number(e.target.value) })} fullWidth />
                          </Grid>
                          <Grid item xs={6} md={1}>
                            <TextField size="small" label="Free" type="number" value={batch.free_qty || 0} onChange={(e) => patchEditItem(batch.key, { free_qty: Number(e.target.value) })} fullWidth />
                          </Grid>
                          <Grid item xs={6} md={1.2}>
                            <TextField size="small" label="Rate" type="number" value={batch.cost_price} onChange={(e) => patchEditItem(batch.key, { cost_price: Number(e.target.value) })} fullWidth />
                          </Grid>
                          <Grid item xs={6} md={1.2}>
                            <TextField size="small" label="MRP" type="number" value={batch.mrp} onChange={(e) => patchEditItem(batch.key, { mrp: Number(e.target.value) })} fullWidth />
                          </Grid>
                          <Grid item xs={6} md={1.2}>
                            <TextField size="small" label="Discount 1 %" type="number" value={batch.discount_percent || 0} inputProps={{ min: 0, max: 100, step: 0.01 }} onChange={(e) => patchEditItem(batch.key, { discount_percent: Number(e.target.value) })} fullWidth />
                          </Grid>
                          <Grid item xs={6} md={1.2}>
                            <TextField size="small" label="Discount 2 %" type="number" value={batch.additional_discount_percent || 0} inputProps={{ min: 0, max: 100, step: 0.01 }} onChange={(e) => patchEditItem(batch.key, { additional_discount_percent: Number(e.target.value) })} fullWidth />
                          </Grid>
                          <Grid item xs={6} md={1.2}>
                            <TextField size="small" label="Discount 3 %" type="number" value={batch.other_discount_percent || 0} inputProps={{ min: 0, max: 100, step: 0.01 }} onChange={(e) => patchEditItem(batch.key, { other_discount_percent: Number(e.target.value) })} fullWidth />
                          </Grid>
                          <Grid item xs={6} md={1.2}>
                            <TextField size="small" label="Scheme Discount %" type="number" value={batch.scheme_discount_percent || 0} inputProps={{ min: 0, max: 100, step: 0.01 }} onChange={(e) => patchEditItem(batch.key, { scheme_discount_percent: Number(e.target.value) })} fullWidth />
                          </Grid>
                          <Grid item xs={6} md={1.5}>
                            <TextField size="small" label="Scheme Note" placeholder="e.g. 9+1" value={batch.discount_note || ''} onChange={(e) => patchEditItem(batch.key, { discount_note: e.target.value })} inputProps={{ maxLength: 80 }} fullWidth />
                          </Grid>
                          <Grid item xs={6} md={1.2}>
                            <TextField size="small" label="Discount (Rs)" type="number" value={batch.discount_amount || 0} onChange={(e) => patchEditItem(batch.key, { discount_amount: Number(e.target.value), discount_percent: 0, additional_discount_percent: 0, scheme_discount_percent: 0, other_discount_percent: 0 })} fullWidth />
                          </Grid>
                          <Grid item xs={6} md={1.2}>
                            <TextField size="small" label="Round Off (+/-)" type="number" value={batch.rounding_adjustment ?? 0} onChange={(e) => patchEditItem(batch.key, { rounding_adjustment: e.target.value })} fullWidth />
                          </Grid>
                          <Grid item xs={12} md={1.6}>
                            <Stack direction="row" gap={0.75} flexWrap="wrap">
                              <Chip size="small" label={`Total ${money(lineBaseTotal(batch))}`} variant="outlined" />
                              <Chip size="small" label={`Inward ${lineTotalQty(batch)}`} variant="outlined" />
                            </Stack>
                          </Grid>
                        </Grid>
                      </Paper>
                    </Grid>
                  ))}
                  {item.loose_sale_enabled && (
                    <>
                      <Grid item xs={12} md={4}>
                        <TextField size="small" label="Parent Unit" value={item.parent_unit_name || ''} onChange={(e) => patchEditItemGroup(item.key, { parent_unit_name: e.target.value })} fullWidth />
                      </Grid>
                      <Grid item xs={12} md={4}>
                        <TextField size="small" label="Child Unit" value={item.child_unit_name || ''} onChange={(e) => patchEditItemGroup(item.key, { child_unit_name: e.target.value })} fullWidth />
                      </Grid>
                      <Grid item xs={12} md={4}>
                        <TextField size="small" label="Conversion Qty" type="number" value={item.conversion_qty || ''} onChange={(e) => patchEditItemGroup(item.key, { conversion_qty: e.target.value ? Number(e.target.value) : undefined })} fullWidth />
                      </Grid>
                    </>
                  )}
                </Grid>
              </Stack>
            </Box>
            )
          })}
        </Stack>
      </Paper>
    )
  }

  const deletePaymentSupplierId = Number(
    (deletePaymentTarget as any)?.party_id || partyId || selectedPurchase?.party_id || 0,
  )

  return (
    <Stack gap={2}>
      <Stack direction={{ xs: 'column', md: 'row' }} justifyContent="space-between" gap={1}>
        <Stack direction="row" gap={1} alignItems="center">
          {params.get('return_to') ? <Button size="small" startIcon={<ArrowBackIcon />} onClick={() => navigate(String(params.get('return_to')), { replace: true })}>Back</Button> : null}
          <Typography variant="h5">Supplier Ledger</Typography>
        </Stack>
        <Button
          variant="contained"
          startIcon={<PaymentsIcon />}
          onClick={() => openPaymentDialog()}
          disabled={!partyId}
        >
          Add Payment / Write-off
        </Button>
      </Stack>

      <Paper sx={{ p: 2 }}>
        <TextField
          select
          label="Supplier"
          value={partyId ?? ''}
          onChange={(e) => setPartyId(e.target.value ? Number(e.target.value) : null)}
          fullWidth
        >
          {suppliers.map((supplier) => (
            <MenuItem key={supplier.id} value={supplier.id}>{supplier.name}</MenuItem>
          ))}
        </TextField>
      </Paper>

      {partyId && (
        <Paper sx={{ p: 2 }}>
          <Stack direction="row" gap={1} flexWrap="wrap">
            <Chip label={`Opening: Rs ${money(openingBalance)}`} />
            <Chip label={`Purchases: Rs ${money(totals.totalPurchases)}`} variant="outlined" />
            <Chip label={`Returns: Rs ${money(totals.totalReturns)}`} color="secondary" variant="outlined" />
            <Chip label={`Paid: Rs ${money(totals.totalPaid)}`} color="success" variant="outlined" />
            <Chip label={`Refunded: Rs ${money(totals.totalRefunded)}`} color="info" variant="outlined" />
            {totals.totalWriteoffReversed > 0 && <Chip label={`Write-off Reversed: Rs ${money(totals.totalWriteoffReversed)}`} variant="outlined" />}
            <Chip label={`Write-off: Rs ${money(totals.totalWriteoff)}`} variant="outlined" />
            <Chip label={`Open Bills: ${openPurchases.length}`} color={openPurchases.length > 0 ? 'warning' : 'success'} variant="outlined" />
            <Chip label={financialsLoading ? 'Open Amount: Loading…' : `Open Amount: Rs ${money(openPurchaseOutstanding)}`} color={openPurchaseOutstanding > 0 ? 'warning' : 'success'} variant="outlined" />
            <Chip label={`Supplier Credit: Rs ${money(ledgerQ.data?.supplier_credit || 0)}`} color={Number(ledgerQ.data?.supplier_credit || 0) > 0 ? 'info' : 'default'} variant="outlined" />
            <Chip label={financialsLoading ? 'Closing: Loading…' : `Closing: Rs ${money(totals.closingBalance)}`} color="primary" />
          </Stack>
        </Paper>
      )}

      {partyId && (
        <Paper sx={{ p: 2 }}>
          <Stack direction={{ xs: 'column', sm: 'row' }} justifyContent="space-between" gap={1} mb={2}>
            <Typography variant="h6" fontWeight={800}>Purchase Return Exchange History</Typography>
            <Chip label={`${purchaseReturnExchanges.length} exchanges`} variant="outlined" sx={{ fontWeight: 800 }} />
          </Stack>
          <Box sx={{ overflowX: 'auto' }}>
            <table className="table" style={{ minWidth: 1100 }}>
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Return / Trade-in</th>
                  <th>Source Purchase</th>
                  <th>Incoming Purchase</th>
                  <th style={{ textAlign: 'right' }}>Return Value</th>
                  <th style={{ textAlign: 'right' }}>Incoming Value</th>
                  <th style={{ textAlign: 'right' }}>Net Difference</th>
                  <th style={{ textAlign: 'right' }}>Cash Refund</th>
                  <th style={{ textAlign: 'right' }}>Online Refund</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {purchaseReturnExchanges.map((row) => {
                  const incomingTotal = Number(row.settlement_purchase_total || 0)
                  const returnValue = Number(row.total_amount || 0)
                  const difference = round2(incomingTotal - returnValue)
                  const sourcePurchase = purchases.find((purchase) => Number(purchase.id) === Number(row.purchase_id))
                  const incomingPurchase = purchases.find((purchase) => Number(purchase.id) === Number(row.settlement_purchase_id))
                  return (
                    <tr key={`purchase-return-exchange-${row.id}`} style={{ opacity: row.is_deleted ? 0.62 : 1 }}>
                      <td style={{ whiteSpace: 'nowrap' }}>{row.return_date}</td>
                      <td>
                        <Typography fontWeight={800}>{row.transaction_type === 'TRADE_IN' ? 'Trade-in' : 'Purchase Return'} {row.return_number}</Typography>
                        <Typography variant="caption" color="text.secondary">#{row.id}{row.is_deleted ? ' · Cancelled' : ''}</Typography>
                      </td>
                      <td>
                        {sourcePurchase ? (
                          <Link component="button" underline="hover" onClick={() => setSelectedPurchaseId(Number(sourcePurchase.id))} sx={{ fontWeight: 800 }}>
                            {row.source_purchase_invoice_number || sourcePurchase.invoice_number || `Purchase #${sourcePurchase.id}`}
                          </Link>
                        ) : row.purchase_id ? (row.source_purchase_invoice_number || `Purchase #${row.purchase_id}`) : 'Legacy stock'}
                      </td>
                      <td>
                        {incomingPurchase ? (
                          <Link component="button" underline="hover" onClick={() => setSelectedPurchaseId(Number(incomingPurchase.id))} sx={{ fontWeight: 800 }}>
                            {row.settlement_purchase_invoice_number || incomingPurchase.invoice_number || `Purchase #${incomingPurchase.id}`}
                          </Link>
                        ) : (row.settlement_purchase_invoice_number || `Purchase #${row.settlement_purchase_id}`)}
                        {row.settlement_purchase_is_deleted ? <Typography variant="caption" color="error.main" display="block">Cancelled purchase</Typography> : null}
                      </td>
                      <td style={{ textAlign: 'right' }}>{money(returnValue)}</td>
                      <td style={{ textAlign: 'right' }}>{money(incomingTotal)}</td>
                      <td style={{ textAlign: 'right' }}>
                        <Typography fontWeight={800} color={difference > 0 ? 'warning.main' : difference < 0 ? 'info.main' : 'success.main'}>
                          {difference > 0 ? `Pay Rs ${money(difference)}` : difference < 0 ? `Credit Rs ${money(Math.abs(difference))}` : 'Even'}
                        </Typography>
                      </td>
                      <td style={{ textAlign: 'right' }}>{money(row.refund_cash)}</td>
                      <td style={{ textAlign: 'right' }}>{money(row.refund_online)}</td>
                      <td>
                        <Chip
                          size="small"
                          label={row.is_deleted ? 'Cancelled' : row.settlement_purchase_status || 'Active'}
                          color={row.is_deleted || row.settlement_purchase_is_deleted ? 'default' : row.settlement_purchase_status === 'PAID' ? 'success' : 'warning'}
                          variant="outlined"
                        />
                      </td>
                    </tr>
                  )
                })}
                {purchaseReturnExchanges.length === 0 ? (
                  <tr><td colSpan={10}><Box p={2} color="text.secondary">No purchase-return exchanges for this supplier yet.</Box></td></tr>
                ) : null}
              </tbody>
            </table>
          </Box>
        </Paper>
      )}

      <Paper sx={{ p: 2 }}>
        <Stack direction={{ xs: 'column', md: 'row' }} gap={1.5} alignItems={{ md: 'center' }} sx={{ mb: 2 }}>
          <TextField
            select
            size="small"
            label="Bill Status"
            value={purchaseStatusFilter}
            onChange={(event) => setPurchaseStatusFilter(event.target.value as PurchaseStatusFilter)}
            sx={{ minWidth: 150 }}
          >
            <MenuItem value="all">All bills</MenuItem>
            <MenuItem value="open">Open bills</MenuItem>
            <MenuItem value="partial">Partial</MenuItem>
            <MenuItem value="unpaid">Unpaid</MenuItem>
            <MenuItem value="paid">Paid/settled</MenuItem>
          </TextField>
          <TextField
            select
            size="small"
            label="Rows"
            value={ledgerTypeFilter}
            onChange={(event) => setLedgerTypeFilter(event.target.value as LedgerTypeFilter)}
            sx={{ minWidth: 150 }}
          >
            <MenuItem value="all">All rows</MenuItem>
            <MenuItem value="purchase">Purchases</MenuItem>
            <MenuItem value="payment">Payments</MenuItem>
            <MenuItem value="writeoff">Write-offs</MenuItem>
            <MenuItem value="return">Returns</MenuItem>
          </TextField>
          <TextField
            size="small"
            label="Search"
            value={ledgerSearch}
            onChange={(event) => setLedgerSearch(event.target.value)}
            placeholder="Invoice, item, note..."
            sx={{ minWidth: { xs: '100%', md: 220 } }}
          />
          <TextField
            size="small"
            label="From"
            type="date"
            value={ledgerFromDate}
            onChange={(event) => setLedgerFromDate(event.target.value)}
            InputLabelProps={{ shrink: true }}
          />
          <TextField
            size="small"
            label="To"
            type="date"
            value={ledgerToDate}
            onChange={(event) => setLedgerToDate(event.target.value)}
            InputLabelProps={{ shrink: true }}
          />
          <FormControlLabel
            control={<Checkbox checked={showDeletedLedgerRows} onChange={(event) => setShowDeletedLedgerRows(event.target.checked)} />}
            label="Deleted"
          />
          <Button
            variant="text"
            onClick={() => {
              setPurchaseStatusFilter('all')
              setLedgerTypeFilter('all')
              setLedgerSearch('')
              setLedgerFromDate('')
              setLedgerToDate('')
              setShowDeletedLedgerRows(false)
            }}
          >
            Reset
          </Button>
        </Stack>
        <Box sx={{ overflowX: 'auto' }}>
          <table className="table supplier-ledger-grid" style={{ minWidth: 1180, tableLayout: 'fixed' }}>
            <colgroup>
              <col style={{ width: 115 }} />
              <col style={{ width: 225 }} />
              {Array.from({ length: 8 }).map((_, index) => <col key={`amount-col-${index}`} style={{ width: 80 }} />)}
              <col style={{ width: 170 }} />
              <col style={{ width: 96 }} />
            </colgroup>
            <thead>
              <tr>
                <th>Date</th>
                <th>Particulars</th>
                <th>Op Bal</th>
                <th>Purchase</th>
                <th>Return</th>
                <th>Paid</th>
                <th>Refunded</th>
                <th>Write-off</th>
                <th>WO Reversed</th>
                <th>Cl Bal</th>
                <th>Notes</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {filteredLedgerRows.map((row) => {
                const purchase = purchases.find((entry) => Number(entry.id) === Number(row.purchaseId)) || null
	                const canAddForRow = row.type === 'PURCHASE' && purchase
                const payment = row.paymentId
                  ? supplierPayments.find((entry) => Number(entry.id) === Number(row.paymentId)) || null
                  : null
                const rowBg =
                  Number(highlightedPaymentId || 0) > 0 && Number(row.paymentId || 0) === Number(highlightedPaymentId)
                    ? '#fff8e1'
                    : row.type === 'PURCHASE'
                      ? 'rgba(46, 125, 50, 0.07)'
                      : 'rgba(25, 118, 210, 0.07)'
                return (
                  <tr
                    key={row.id}
                    style={{
                      backgroundColor: rowBg,
                      opacity: row.isDeleted ? 0.62 : 1,
                    }}
                  >
                    <td style={{ whiteSpace: 'nowrap' }}>{row.date}</td>
                    <td>
                      <Stack gap={0.2}>
                        {Number(row.purchaseId || 0) > 0 ? (
                          <Link
                            component="button"
                            underline="hover"
                            onClick={() => {
                              if (row.paymentId) {
                                openPaymentInBill(Number(row.purchaseId), Number(row.paymentId))
                              } else {
                                setHighlightedPaymentId(null)
                                setSelectedPurchaseId(Number(row.purchaseId))
                              }
                            }}
                            sx={{ fontWeight: 800, textAlign: 'left' }}
                          >
                            {row.particulars}
                          </Link>
                        ) : (
                          <Typography fontWeight={800}>{row.particulars}</Typography>
                        )}
                        <Typography variant="caption" color="text.secondary">
                          {Number(row.purchaseId || 0) > 0 ? `Purchase #${row.purchaseId}` : 'No bill'}
                          {row.paymentId && Number(row.purchaseId || 0) > 0 ? (
                            <>
                              {' | '}
                              <Link
                                component="button"
                                underline="hover"
                                onClick={() => openPaymentInBill(Number(row.purchaseId), Number(row.paymentId))}
                                sx={{ fontSize: 'inherit', verticalAlign: 'baseline' }}
                              >
                                Payment #{row.paymentId}
                              </Link>
                            </>
                          ) : row.paymentId ? ` | Payment #${row.paymentId}` : ''}
                          {row.mode ? ` | ${row.mode}` : ''}
                          {row.isDeleted ? ' | Deleted' : ''}
                        </Typography>
                      </Stack>
                    </td>
                    <td style={{ textAlign: 'right' }}>{money(row.balanceBefore)}</td>
                    <td style={{ textAlign: 'right' }}>{row.purchaseAmount ? money(row.purchaseAmount) : '-'}</td>
                    <td style={{ textAlign: 'right' }}>{row.returnAmount ? money(row.returnAmount) : '-'}</td>
                    <td style={{ textAlign: 'right' }}>{row.paidAmount ? money(row.paidAmount) : '-'}</td>
                    <td style={{ textAlign: 'right' }}>{row.refundAmount ? money(row.refundAmount) : '-'}</td>
                    <td style={{ textAlign: 'right' }}>{row.writeoffAmount ? money(row.writeoffAmount) : '-'}</td>
                    <td style={{ textAlign: 'right' }}>{row.writeoffReversalAmount ? money(row.writeoffReversalAmount) : '-'}</td>
                    <td style={{ textAlign: 'right', fontWeight: 800 }}>{money(row.balanceAfter)}</td>
                    <td style={{ whiteSpace: 'normal', wordBreak: 'break-word' }}>{row.note || '-'}</td>
	                    <td>{canAddForRow || payment ? <Button size="small" variant="outlined" onClick={(event)=>{setActionsAnchor(event.currentTarget);setActionsPurchase(purchase);setActionsPayment(payment)}}>Actions</Button> : null}</td>
                  </tr>
                )
              })}
              {filteredLedgerRows.length === 0 && (
                <tr>
                  <td colSpan={12}>
                    <Box p={2} color="text.secondary">
                      {partyId ? 'No ledger rows match the current filters.' : 'Select a supplier to view the ledger.'}
                    </Box>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
          <Menu anchorEl={actionsAnchor} open={Boolean(actionsAnchor)} onClose={closeActions}>
            {actionsPurchase && !actionsPayment ? <MenuItem onClick={()=>{const purchase=actionsPurchase;closeActions();if(purchase)openPaymentDialog(purchase)}}>Add Payment / Write-off</MenuItem> : null}
            {actionsPayment && Number(actionsPayment.purchase_id||0)>0 ? <MenuItem onClick={()=>{const payment=actionsPayment;closeActions();if(payment)openPaymentInBill(Number(payment.purchase_id),Number(payment.id))}}>View Purchase & Payment</MenuItem> : null}
            {actionsPayment && !actionsPayment.is_deleted && !actionsPayment.is_supplier_credit ? <MenuItem onClick={()=>{const payment=actionsPayment;closeActions();if(payment)openEditPayment(payment)}}>Edit</MenuItem> : null}
            {actionsPayment?.is_deleted ? <MenuItem disabled={!partyId||restorePaymentM.isPending} onClick={()=>{const payment=actionsPayment;const supplierId=Number(partyId);closeActions();if(payment&&supplierId)restorePaymentM.mutate({supplierId,paymentId:Number(payment.id)})}}>Restore</MenuItem> : null}
            {actionsPayment && !actionsPayment.is_deleted ? <MenuItem sx={{color:'error.main'}} onClick={()=>{const payment=actionsPayment;closeActions();if(payment)setDeletePaymentTarget(payment)}}>Delete</MenuItem> : null}
          </Menu>
        </Box>
      </Paper>

      <Dialog open={paymentOpen} onClose={resetPaymentDialog} fullWidth maxWidth="lg">
        <DialogTitle>{editingPayment ? 'Edit Supplier Payment / Write-off' : 'Add Supplier Payment / Write-off'}</DialogTitle>
        <DialogContent dividers>
          <Stack gap={2} sx={{ pt: 1 }}>
            <Stack direction={{ xs: 'column', md: 'row' }} gap={2}>
              <TextField
                select
                label="Entry Type"
                value={paymentType}
                onChange={(e) => {
                  const next = e.target.value as 'payment' | 'writeoff' | 'credit'
	                  setPaymentType(next)
	                  if (next !== 'payment') {
	                    setPaymentCash('0')
	                    setPaymentOnline('0')
	                    setPaymentTransactionId('')
	                    setPaymentTxnCharges('0')
	                    setPaymentWithoutBill(false)
	                  } else {
	                    setPaymentMode('cash')
	                    if (!editingPayment && !paymentWithoutBill) {
	                      setPaymentAmount(money(allocationTotal))
	                    }
	                  }
	                }}
	                fullWidth
	              >
	                <MenuItem value="payment">Payment</MenuItem>
                <MenuItem value="writeoff">Write-off</MenuItem>
                <MenuItem value="credit" disabled={Number(ledgerQ.data?.supplier_credit || 0) <= 0}>Use Supplier Credit</MenuItem>
              </TextField>
              {paymentType === 'payment' && (
                <TextField
                  select
                  label="Mode"
                  value={paymentMode}
                  onChange={(e) => setModeAndAmounts(e.target.value as 'cash' | 'online' | 'split')}
                  fullWidth
                >
                  <MenuItem value="cash">Cash</MenuItem>
                  <MenuItem value="online">Online</MenuItem>
	                  <MenuItem value="split">Split</MenuItem>
	                </TextField>
	              )}
	              <TextField
	                label="Date"
	                type="date"
	                value={paymentDate}
                onChange={(e) => setPaymentDate(e.target.value)}
                InputLabelProps={{ shrink: true }}
                fullWidth
              />
            </Stack>

            <TextField
              label="Note"
              value={paymentNote}
              onChange={(e) => setPaymentNote(e.target.value)}
              fullWidth
              multiline
              minRows={2}
            />

            {paymentType === 'credit' ? (
              <Paper variant="outlined" sx={{ p: 1.5, bgcolor: 'rgba(2, 136, 209, 0.06)' }}>
                <Typography fontWeight={800}>Available supplier credit: Rs {money(ledgerQ.data?.supplier_credit || 0)}</Typography>
                <Typography variant="body2" color="text.secondary">Allocate this balance to open purchase bills. No new cash or bank payment will be recorded.</Typography>
              </Paper>
            ) : null}

            {!editingPayment && paymentType !== 'credit' ? (
              <FormControlLabel
                control={
                  <Checkbox
                    checked={paymentWithoutBill}
                    onChange={(e) => {
                      setPaymentWithoutBill(e.target.checked)
                      if (e.target.checked) {
                        setAllocationDrafts({})
                      }
                    }}
                  />
                }
                label="Without bill"
              />
            ) : null}

            {paymentUsesAmountField ? (
              <TextField
                label={editingPayment ? 'Amount' : 'Payment Amount'}
                type="number"
                value={paymentAmount}
                onChange={(e) => setPaymentAmount(e.target.value)}
                inputProps={{ min: 0, step: '0.01' }}
                helperText={paymentShowsAllocations && paymentType === 'payment'
                  ? 'Enter the full amount paid, then allocate the same total across purchase bills.'
                  : undefined}
                fullWidth
              />
            ) : null}

            {paymentShowsAllocations ? (
              <>
                <Stack direction={{ xs: 'column', sm: 'row' }} gap={1} justifyContent="space-between" alignItems={{ sm: 'center' }}>
                  <Typography variant="h6">Purchase Allocations</Typography>
                  <Stack direction="row" gap={1}>
                    {paymentType === 'payment' ? (
                      <Button variant="outlined" onClick={fillPaymentAllocations} disabled={supplierPaymentBaseTotal <= 0 || paymentAllocationPurchases.length === 0}>
                        Auto Fill
                      </Button>
                    ) : null}
                    <Button variant="outlined" color="inherit" onClick={clearPaymentAllocations} disabled={paymentAllocationPurchases.length === 0}>
                      Clear
                    </Button>
                  </Stack>
                </Stack>
                <Box sx={{ overflowX: 'auto' }}>
                  <table className="table">
                    <thead>
                      <tr>
                        <th>Purchase</th>
                        <th>Invoice Date</th>
                        <th>Received Date</th>
                        <th>Total</th>
                        <th>Outstanding</th>
                        <th>Apply Now</th>
                        <th></th>
                      </tr>
                    </thead>
                    <tbody>
                      {paymentAllocationPurchases.map((purchase) => (
                        <tr key={purchase.id}>
                          <td>
                            <Link
                              component="button"
                              underline="hover"
                              onClick={() => {
                                setHighlightedPaymentId(null)
                                setSelectedPurchaseId(Number(purchase.id))
                              }}
                              sx={{ fontWeight: 700 }}
                            >
                              {purchase.invoice_number || `#${purchase.id}`}
                            </Link>
                          </td>
                          <td>{purchase.invoice_date}</td>
                          <td>{purchase.received_date || purchase.invoice_date}</td>
                          <td>{money(purchase.total_amount)}</td>
                          <td>{money(outstandingOf(purchase))}</td>
                          <td>
                            <TextField
                              type="number"
                              value={allocationDrafts[Number(purchase.id)] ?? '0'}
                              onChange={(e) => setDraft(Number(purchase.id), e.target.value)}
	                              inputProps={{ min: 0, step: '0.01' }}
	                              error={Boolean(allocationIssueByPurchaseId[Number(purchase.id)])}
                              helperText={allocationIssueByPurchaseId[Number(purchase.id)] || (
                                paymentType === 'payment' && Number(allocationDrafts[Number(purchase.id)] || 0) > outstandingOf(purchase) + 0.01
                                  ? `Excess Rs ${money(Number(allocationDrafts[Number(purchase.id)] || 0) - outstandingOf(purchase))} becomes supplier credit from this bill`
                                  : 'Backend verifies current outstanding on save'
                              )}
                              sx={{ width: 140 }}
                            />
                          </td>
                          <td>
                            <Button size="small" onClick={() => applyFullOutstanding(purchase)}>
                              Full
                            </Button>
                          </td>
                        </tr>
                      ))}
                      {paymentAllocationPurchases.length === 0 && (
                        <tr>
                          <td colSpan={6}>
                            <Box p={2} color="text.secondary">No open purchases to settle.</Box>
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </Box>
              </>
            ) : null}

            {paymentType === 'payment' && paymentMode === 'split' ? (
              <Stack direction={{ xs: 'column', md: 'row' }} gap={2}>
	                <TextField
                  label="Cash Split"
                  type="number"
                  value={paymentCash}
                  onChange={(e) => setSplitCashAmount(e.target.value)}
	                  inputProps={{ min: 0, step: '0.01' }}
	                  error={splitPaymentInvalid || Math.abs(allocationDifference) > 0.01}
	                  fullWidth
	                />
	                <TextField
                  label="Online Split"
                  type="number"
                  value={paymentOnline}
                  onChange={(e) => setSplitOnlineAmount(e.target.value)}
	                  inputProps={{ min: 0, step: '0.01' }}
	                  error={splitPaymentInvalid || Math.abs(allocationDifference) > 0.01}
	                  fullWidth
	                />
	              </Stack>
	            ) : null}

            {paymentType === 'payment' && supplierPaymentOnline > 0 ? (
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
                  error={bankChargeInvalid}
                  helperText="Posted as Bank Charges (Expense)"
                  fullWidth
                />
              </Stack>
            ) : null}

		            <Stack direction={{ xs: 'column', md: 'row' }} gap={3}>
		              <Typography>{paymentUsesAmountField ? 'Payment Amount' : 'Applied Total'}: {money(supplierPaymentBaseTotal)}</Typography>
		              {paymentShowsAllocations ? <Typography>Applied to Bills: {money(allocationTotal)}</Typography> : null}
		              {paymentShowsAllocations && paymentType === 'payment' ? (
		                <Typography fontWeight={700} color={Math.abs(paymentAllocationDifference) <= 0.01 ? 'text.primary' : 'warning.main'}>
		                  Remaining to Allocate: {money(paymentAllocationDifference)}
		                </Typography>
		              ) : null}
	              {paymentType === 'payment' ? (
	                <>
	                  <Typography>Cash: {money(supplierPaymentCash)}</Typography>
	                  <Typography>Online: {money(supplierPaymentOnline)}</Typography>
                    {supplierPaymentOnline > 0 ? (
                      <>
                        <Typography>Bank: {bankModeLabel(paymentBankMode)}</Typography>
                        {paymentBankMode === 'UPI' && paymentTransactionId.trim() ? (
                          <Typography>Txn: {paymentTransactionId.trim()}</Typography>
                        ) : null}
                        <Typography>Charges: {money(supplierPaymentTxnCharges)}</Typography>
                      </>
                    ) : null}
	                </>
	              ) : null}
	              {paymentMode === 'split' ? (
	                <Typography fontWeight={700} color={!hasAllocationIssues && !splitPaymentInvalid && Math.abs(allocationDifference) <= 0.01 ? 'text.primary' : 'warning.main'}>
	                  Difference: {money(allocationDifference)}
	                </Typography>
	              ) : null}
	            </Stack>
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={resetPaymentDialog}>Cancel</Button>
          <Button
            variant="contained"
            onClick={savePayment}
            disabled={addPaymentM.isPending || updatePaymentM.isPending}
          >
            {editingPayment ? 'Save Changes' : 'Save'}
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog open={Boolean(deletePaymentTarget)} onClose={() => !deletePaymentM.isPending && setDeletePaymentTarget(null)} fullWidth maxWidth="xs">
        <DialogTitle>Delete Payment</DialogTitle>
        <DialogContent dividers>
          <Stack gap={1}>
            <Typography>
              Delete {deletePaymentTarget?.is_writeoff ? 'write-off' : 'payment'} #{deletePaymentTarget?.id}?
            </Typography>
            <Typography variant="body2" color="text.secondary">
              Amount {money(Number(deletePaymentTarget?.amount || 0))}
              {(deletePaymentTarget as any)?.purchase_id ? ` | Purchase #${(deletePaymentTarget as any).purchase_id}` : ' | No bill'}
              {Number((deletePaymentTarget as any)?.txn_charges || 0) > 0 ? ` | Charges ${money((deletePaymentTarget as any).txn_charges)}` : ''}
            </Typography>
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDeletePaymentTarget(null)} disabled={deletePaymentM.isPending}>Cancel</Button>
          <Button
            color="error"
            variant="contained"
            disabled={!deletePaymentTarget || !deletePaymentSupplierId || deletePaymentM.isPending}
            onClick={() => {
              if (!deletePaymentTarget || !deletePaymentSupplierId) return
              deletePaymentM.mutate({
                supplierId: deletePaymentSupplierId,
                paymentId: Number(deletePaymentTarget.id),
              })
            }}
          >
            Delete
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog
        open={Boolean(selectedPurchaseId)}
        onClose={() => {
          setSelectedPurchaseId(null)
          setHighlightedPaymentId(null)
        }}
        fullWidth
        maxWidth="lg"
      >
        <DialogTitle>Purchase Detail {selectedPurchase?.invoice_number ? `- ${selectedPurchase.invoice_number}` : ''}</DialogTitle>
        <DialogContent dividers>
          {!selectedPurchase ? (
            <Typography color="text.secondary">Loading purchase...</Typography>
          ) : (
            <Stack gap={2}>
              <Stack direction={{ xs: 'column', md: 'row' }} justifyContent="space-between" gap={1}>
                <Box>
                  <Typography variant="h6">{selectedPurchase.invoice_number || `Purchase #${selectedPurchase.id}`}</Typography>
                  <Typography color="text.secondary">{selectedSupplier?.name || `Supplier #${selectedPurchase.party_id}`} | Invoice {selectedPurchase.invoice_date} | Received {selectedPurchase.received_date || selectedPurchase.invoice_date}</Typography>
                </Box>
                <Stack direction="row" gap={1} flexWrap="wrap">
                  <Button variant="outlined" disabled={selectedPurchase.return_total > 0} startIcon={<EditIcon />} onClick={openEditHeader}>
                    Edit Header
                  </Button>
                  <Button variant="outlined" disabled={selectedPurchase.return_total > 0} startIcon={<EditIcon />} onClick={openEditItems}>
                    Edit Items
                  </Button>
                  {outstandingOf(selectedPurchase) > 0.0001 ? (
                    <Button variant="contained" startIcon={<PaymentsIcon />} onClick={() => openPaymentDialog(selectedPurchase)}>
                      Add Payment / Write-off
                    </Button>
                  ) : null}
                </Stack>
              </Stack>

              <Paper variant="outlined" sx={{ p: 2 }}>
                <Stack direction={{ xs: 'column', md: 'row' }} gap={3}>
                  <Typography>Total: {money(selectedPurchase.total_amount)}</Typography>
                  <Typography color="secondary.main">Returns: {money(selectedPurchase.return_total || 0)}</Typography>
                  <Typography>Net: {money(selectedPurchase.net_amount ?? selectedPurchase.total_amount)}</Typography>
                  <Typography>Cash Paid: {money(selectedPurchase.cash_paid_amount || 0)}</Typography>
                  <Typography color="info.main">Supplier Credit: {money(selectedPurchase.supplier_credit_applied || 0)}</Typography>
                  <Typography>Write-off: {money(selectedPurchase.writeoff_amount)}</Typography>
                  <Typography fontWeight={700}>Outstanding: {money(outstandingOf(selectedPurchase))}</Typography>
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
                      <th>Qty</th>
                      <th>Free</th>
                      <th>Rate</th>
                      <th>MRP</th>
                      <th>Item Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(selectedPurchase.items || []).map((item) => (
                      <tr key={item.id}>
                        <td>{item.product_name}</td>
                        <td>{item.stock_source === 'ATTACHED' ? `Linked Stock #${item.inventory_item_id || '-'}` : 'New'}</td>
                        <td>{item.brand || '-'}</td>
                        <td>{item.expiry_date || '-'}</td>
                        <td>{item.sealed_qty}</td>
                        <td>{item.free_qty}</td>
                        <td>{money(item.cost_price)}</td>
                        <td>{money(item.mrp)}</td>
                        <td>{money(item.line_total)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </Box>

              <Divider />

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
                    {(selectedPurchase.payments || []).map((payment) => (
                      <tr
                        key={payment.id}
                        style={{
                          opacity: payment.is_deleted ? 0.6 : 1,
                          backgroundColor: Number(highlightedPaymentId || 0) === Number(payment.id) ? '#fff8e1' : undefined,
                        }}
                      >
                        <td>{dateOnly(payment.paid_at)}</td>
                        <td>{payment.is_writeoff ? `Write-off #${payment.id}` : payment.is_supplier_credit ? `Supplier Credit #${payment.id}` : `Payment #${payment.id}`}</td>
                        <td>{paymentModeLabel(payment.mode)}</td>
                        <td>{payment.is_writeoff ? '-' : money(payment.cash_amount)}</td>
                        <td>{payment.is_writeoff ? '-' : money(payment.online_amount)}</td>
                        <td>{!payment.is_writeoff && Number(payment.online_amount || 0) > 0 ? bankModeLabel(payment.bank_mode || 'UPI') : '-'}</td>
                        <td>{!payment.is_writeoff && payment.transaction_id ? payment.transaction_id : '-'}</td>
                        <td>{!payment.is_writeoff && Number(payment.txn_charges || 0) > 0 ? money(payment.txn_charges) : '-'}</td>
                        <td>{money(payment.amount)}</td>
                        <td>{payment.note || '-'}</td>
                        <td>{payment.is_deleted ? <Chip size="small" label="Deleted" /> : <Chip size="small" color="success" variant="outlined" label="Active" />}</td>
                        <td><Button size="small" variant="outlined" onClick={(event)=>{setActionsAnchor(event.currentTarget);setActionsPurchase(selectedPurchase);setActionsPayment(payment)}}>Actions</Button></td>
                      </tr>
                    ))}
                    {(selectedPurchase.payments || []).length === 0 && (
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
          <Button onClick={() => {
            setSelectedPurchaseId(null)
            setHighlightedPaymentId(null)
          }}>Close</Button>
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
                  <TextField
                    select
                    label="Supplier"
                    value={editPartyId ?? ''}
                    onChange={(e) => setEditPartyId(e.target.value ? Number(e.target.value) : null)}
                    fullWidth
                  >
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
          <Button variant="contained" onClick={saveHeaderEdit} disabled={updateM.isPending}>
            Save Changes
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog open={editItemsOpen} onClose={() => setEditItemsOpen(false)} fullWidth maxWidth="lg">
        <DialogTitle>
          <Stack direction={{ xs: 'column', md: 'row' }} justifyContent="space-between" alignItems={{ md: 'center' }} gap={1}>
            <Box>
              <Typography variant="h6">Edit Purchase Items</Typography>
              <Typography variant="body2" color="text.secondary">Expiry, quantity, rate, discount, and rounding can be adjusted while stock stays non-negative.</Typography>
            </Box>
            <Chip label={`${editItems.length} item${editItems.length === 1 ? '' : 's'}`} />
          </Stack>
        </DialogTitle>
        <DialogContent dividers>
          <Stack gap={2}>
            {editItemEditor()}
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setEditItemsOpen(false)}>Cancel</Button>
          <Button variant="contained" onClick={saveItemEdit} disabled={replaceItemsM.isPending}>
            Save Items
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog open={categoryDialogOpen} onClose={() => setCategoryDialogOpen(false)} fullWidth maxWidth="xs">
        <DialogTitle>Add Product Category</DialogTitle>
        <DialogContent dividers>
          <TextField label="Category Name" value={newCategoryName} onChange={(e) => setNewCategoryName(e.target.value)} fullWidth autoFocus />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setCategoryDialogOpen(false)}>Cancel</Button>
          <Button variant="contained" onClick={saveQuickCategory} disabled={createCategoryM.isPending}>Save</Button>
        </DialogActions>
      </Dialog>

      <Dialog open={brandDialogOpen} onClose={() => setBrandDialogOpen(false)} fullWidth maxWidth="xs">
        <DialogTitle>Add Product Brand</DialogTitle>
        <DialogContent dividers>
          <TextField label="Brand Name" value={newBrandName} onChange={(e) => setNewBrandName(e.target.value)} fullWidth autoFocus />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setBrandDialogOpen(false)}>Cancel</Button>
          <Button variant="contained" onClick={saveQuickBrand} disabled={createBrandM.isPending}>Save</Button>
        </DialogActions>
      </Dialog>
    </Stack>
  )
}
