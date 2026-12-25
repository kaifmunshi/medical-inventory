import type { RequestError } from '../../lib/requestError'
import { toYMD } from '../../lib/date'
import { Fragment, type ReactNode, useEffect, useMemo, useState } from 'react'
import {
  Alert,
  Autocomplete,
  Box,
  Button,
  Chip,
  Collapse,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  IconButton,
  Link,
  Menu,
  MenuItem,
  Paper,
  Stack,
  TableSortLabel,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material'
import CloseIcon from '@mui/icons-material/Close'
import EditIcon from '@mui/icons-material/Edit'
import KeyboardArrowDownIcon from '@mui/icons-material/KeyboardArrowDown'
import KeyboardArrowRightIcon from '@mui/icons-material/KeyboardArrowRight'
import ArrowBackIcon from '@mui/icons-material/ArrowBack'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { filterCustomers } from './customerSearch'
import { updateCustomer } from '../../services/customers'
import {
  applyPartyReceipt,
  createPartyReceipt,
  deletePartyReceipt,
  deleteAdvanceRefund,
  fetchCustomerReturns,
  fetchClosingBalance,
  fetchDebtorLedger,
  fetchOpenBills,
  fetchLedgerDirectory,
  fetchPartyReceipts,
  recoverPartyReceipt,
  refundPartyAdvance,
  updatePartyReceipt,
} from '../../services/parties'
import { getBill, listPayments, receivePayment, undoBillPayment, type BillPaymentRow } from '../../services/billing'
import { fetchLoans } from '../../services/loans'
import type {
  CustomerReturnLedgerRow,
  DebtorLedgerRow,
  OpenBill,
  Party,
  PartyReceipt,
  ReceiptBillAdjustment,
} from '../../lib/types'
import { useToast } from '../../components/ui/Toaster'
import { useEditBill } from '../../lib/useEditBill'
import BillPaymentsPanel from '../../components/billing/BillPaymentsPanel'

function money(n: number | string | undefined | null) {
  return Number(n || 0).toFixed(2)
}

function LedgerDateCell({ value }: { value?: string | null }) {
  const parts = formatLedgerDateTime(value || '')
  return <Stack gap={0.1}><Typography variant="body2" fontWeight={700} lineHeight={1.15}>{parts.date}</Typography>{parts.time ? <Typography variant="caption" color="text.secondary" lineHeight={1.1}>{parts.time}</Typography> : null}</Stack>
}

function normalizeAmountInput(raw: string) {
  const text = String(raw ?? '').trim()
  if (!text) return ''
  const negative = text.startsWith('-') ? '-' : ''
  const unsigned = negative ? text.slice(1) : text
  const [wholeRaw, fractionalRaw] = unsigned.split('.', 2)
  const wholeDigits = wholeRaw.replace(/\D/g, '')
  const whole = wholeDigits.replace(/^0+(?=\d)/, '') || '0'
  const fractional = fractionalRaw === undefined ? '' : fractionalRaw.replace(/\D/g, '')
  return `${negative}${whole}${fractionalRaw === undefined ? '' : `.${fractional}`}`
}

function round2(n: number) {
  return Number(Number(n || 0).toFixed(2))
}

function signedPartyOpening(party?: Party | null) {
  const amount = Number(party?.opening_balance || 0)
  return party?.opening_balance_type === 'CR' ? -amount : amount
}

function signedBalanceLabel(value: number) {
  const signed = round2(value)
  const marker = signed < -0.0001 ? '-' : '+'
  const suffix = signed < -0.0001 ? ' CR' : ' DR'
  return `${marker}Rs ${money(Math.abs(signed))}${suffix}`
}

function balanceChipColor(value: number): 'default' | 'success' | 'error' | 'info' {
  const signed = round2(value)
  if (signed > 0.0001) return 'error'
  if (signed < -0.0001) return 'info'
  return 'success'
}

function actualReturnSettlement(row: CustomerReturnLedgerRow) {
  const refund = Number(row.refund_cash || 0) + Number(row.refund_online || 0)
  return refund + Number(row.credit_amount || 0)
}

function allocatedLineRefunds(row: CustomerReturnLedgerRow) {
  const items = row.items || []
  const settlement = actualReturnSettlement(row)
  const returnValue = items.reduce((sum, item) => sum + Number(item.line_total || 0), 0)
  if (items.length === 0 || settlement <= 0 || returnValue <= 0) return items.map(() => 0)

  let allocated = 0
  return items.map((item, index) => {
    if (index === items.length - 1) return Math.max(0, Number((settlement - allocated).toFixed(2)))
    const amount = Number((settlement * Number(item.line_total || 0) / returnValue).toFixed(2))
    allocated = Number((allocated + amount).toFixed(2))
    return amount
  })
}

function billStatusClass(status: string) {
  const normalized = String(status || 'UNPAID').toUpperCase()
  if (normalized === 'PAID') return 'status-paid'
  if (normalized === 'PARTIAL') return 'status-partial'
  return 'status-unpaid'
}

type SortDirection = 'asc' | 'desc'
type SortState<Key extends string> = { key: Key; direction: SortDirection }
type BillSortKey = 'bill_id' | 'bill_date' | 'total_amount' | 'paid_amount' | 'writeoff_amount' | 'outstanding_amount' | 'payment_status'
type ReturnSortKey = 'return_id' | 'date_time' | 'source_bill_id' | 'refund_mode' | 'credit_amount' | 'refund_cash' | 'refund_online' | 'settlement_total'
type ReceiptSortKey = 'receiptId' | 'when' | 'mode' | 'cash' | 'online' | 'total' | 'adjusted' | 'onAccount'
type LedgerSectionKey = 'openBills' | 'billLedger' | 'exchanges' | 'returns' | 'receipts'

function compareSortValues(a: string | number, b: string | number) {
  if (typeof a === 'number' && typeof b === 'number') return a - b
  return String(a || '').localeCompare(String(b || ''), undefined, { numeric: true, sensitivity: 'base' })
}

function SortableHeader<Key extends string>({
  label,
  sortKey,
  sort,
  onSort,
  className,
}: {
  label: string
  sortKey: Key
  sort: SortState<Key>
  onSort: (key: Key) => void
  className?: string
}) {
  return (
    <th className={className}>
      <TableSortLabel
        active={sort.key === sortKey}
        direction={sort.key === sortKey ? sort.direction : 'asc'}
        onClick={() => onSort(sortKey)}
      >
        {label}
      </TableSortLabel>
    </th>
  )
}

function MoneyCell({
  value,
  strong = false,
}: {
  value: number | string | undefined | null
  tone?: 'neutral' | 'total' | 'paid' | 'writeoff' | 'pending'
  strong?: boolean
}) {
  const amount = Number(value || 0)
  return (
    <Typography variant="body2" sx={{ fontWeight: strong ? 800 : 500 }}>
      {money(amount)}
    </Typography>
  )
}

function formatLedgerDateTime(raw: string | undefined | null) {
  const text = String(raw || '').trim()
  if (!text) return { date: '-', time: '' }
  const normalized = text.replace(' ', 'T')
  const datePart = normalized.slice(0, 10)
  const timePart = normalized.includes('T') ? normalized.split('T')[1]?.slice(0, 5) || '' : ''
  let date = datePart
  try {
    const parsed = new Date(`${datePart}T00:00:00`)
    if (!Number.isNaN(parsed.getTime())) {
      date = new Intl.DateTimeFormat('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }).format(parsed)
    }
  } catch {
    date = datePart
  }
  let time = timePart
  if (/^\d{2}:\d{2}$/.test(timePart)) {
    const [hh, mm] = timePart.split(':').map(Number)
    const suffix = hh >= 12 ? 'PM' : 'AM'
    const hour = hh % 12 || 12
    time = `${hour}:${String(mm).padStart(2, '0')} ${suffix}`
  }
  return { date, time }
}

function CollapsibleLedgerSection({
  title,
  open,
  onToggle,
  summary,
  children,
}: {
  title: string
  open: boolean
  onToggle: () => void
  summary?: ReactNode
  children: ReactNode
}) {
  return (
    <Paper sx={{ p: 2, minWidth: 0, maxWidth: '100%', overflow: 'hidden' }}>
      <Stack
        direction={{ xs: 'column', sm: 'row' }}
        justifyContent="space-between"
        alignItems={{ xs: 'stretch', sm: 'center' }}
        gap={1}
        sx={{ mb: open ? 2 : 0 }}
      >
        <Button
          variant="text"
          color="inherit"
          onClick={onToggle}
          startIcon={open ? <KeyboardArrowDownIcon /> : <KeyboardArrowRightIcon />}
          sx={{ justifyContent: 'flex-start', px: 0, fontWeight: 900, fontSize: 18 }}
        >
          {title}
        </Button>
        {summary ? (
          <Stack direction="row" gap={1} flexWrap="wrap" useFlexGap justifyContent={{ xs: 'flex-start', sm: 'flex-end' }}>
            {summary}
          </Stack>
        ) : null}
      </Stack>
      <Collapse in={open} timeout="auto" unmountOnExit sx={{ minWidth: 0, maxWidth: '100%' }}>
        {children}
      </Collapse>
    </Paper>
  )
}

const billGridSx = {
  overflowX: 'auto',
  width: '100%',
  maxWidth: '100%',
  minWidth: 0,
  '& .customer-ledger-grid': {
    minWidth: 960,
    width: '100%',
    maxWidth: '100%',
    tableLayout: 'fixed',
  },
  '& .customer-ledger-grid th': {
    bgcolor: 'rgba(255,255,255,0.98)',
  },
  '& .customer-ledger-grid th .MuiTableSortLabel-root': {
    fontWeight: 700,
  },
  '& .customer-ledger-grid th .MuiTableSortLabel-root.Mui-active': {
    color: '#145c3b',
  },
  '& .customer-ledger-grid tbody tr.detail-row > td': {
    bgcolor: '#f7f8fb',
  },
  '& .expand-col': { width: 42, textAlign: 'center', px: 0.25 },
  '& .bill-col': { width: 100 },
  '& .date-col': { width: 118 },
  '& .amount-col': { width: 96, textAlign: 'right' },
  '& .status-col': { width: 100 },
  '& .notes-col': { width: 220, whiteSpace: 'normal', wordBreak: 'break-word' },
  '& .action-col': { width: 138, textAlign: 'right' },
  '& .clip-text': {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    display: 'block',
  },
} as const

const receiptGridSx = {
  ...billGridSx,
  '& .customer-ledger-grid': {
    minWidth: 980,
    tableLayout: 'fixed',
  },
  '& .receipt-col': { width: 178, whiteSpace: 'normal', wordBreak: 'normal' },
  '& .date-col': { width: 98 },
  '& .mode-col': { width: 78 },
  '& .amount-col': { width: 82, textAlign: 'right' },
  '& .allocation-col': { width: 280, whiteSpace: 'normal', overflowWrap: 'anywhere' },
  '& .receipt-allocation': { width: 204 },
  '& .action-col': { width: 180, textAlign: 'right' },
  '& .action-col .MuiButton-root': {
    whiteSpace: 'normal !important',
    overflowWrap: 'anywhere',
    lineHeight: 1.4,
  },
} as const

type ReceiptHistoryRow = {
  id: string
  receiptId: number
  billId?: number
  refundId?: number
  sourceType: 'party_receipt' | 'bill_payment' | 'advance_refund'
  when: string
  source: string
  mode: string
  cash: number
  online: number
  total: number
  adjusted: number
  onAccount: number
  allocation: string
  hasCrossCustomerAllocation?: boolean
  note: string
  isDeleted?: boolean
  deletedAt?: string | null
  isWriteoff?: boolean
  salesReturnId?: number | null
  exchangeId?: number | null
}

export function customerClosingBalance(openingBalance: number, outstandingBills: number, unallocatedAdvance: number) {
  // Applied receipts are already included in each bill's outstanding amount.
  // Subtracting total receipts here would count applied payments twice.
  return round2(openingBalance + outstandingBills - unallocatedAdvance)
}

export default function CustomerLedgerPage() {
  const navigate = useNavigate()
  const toast = useToast()
  const queryClient = useQueryClient()
  const today = toYMD(new Date())
  const [params, setParams] = useSearchParams()

  const [customerEditOpen, setCustomerEditOpen] = useState(false)
  const [customerEditName, setCustomerEditName] = useState('')
  const [customerEditPhone, setCustomerEditPhone] = useState('')
  const [customerEditAddress, setCustomerEditAddress] = useState('')
  const [customerEditOpening, setCustomerEditOpening] = useState('0')
  const [receiptOpen, setReceiptOpen] = useState(false)
  const [mode, setMode] = useState<'cash' | 'online' | 'split'>('cash')
  const [receiptAmount, setReceiptAmount] = useState('0')
  const [cashAmount, setCashAmount] = useState('0')
  const [onlineAmount, setOnlineAmount] = useState('0')
  const [paymentDate, setPaymentDate] = useState(today)
  const [note, setNote] = useState('')
  const [adjustmentDrafts, setAdjustmentDrafts] = useState<Record<number, string>>({})
  const [loanAdjustmentDrafts, setLoanAdjustmentDrafts] = useState<Record<string, string>>({})
  const [otherReceiptPartyId, setOtherReceiptPartyId] = useState('')
  const [billOpen, setBillOpen] = useState(false)
  const [billLoading, setBillLoading] = useState(false)
  const [billDetail, setBillDetail] = useState<any | null>(null)
  const openBillEditor = useEditBill()
  const [deleteTarget, setDeleteTarget] = useState<ReceiptHistoryRow | null>(null)
  const [editReceiptTarget, setEditReceiptTarget] = useState<ReceiptHistoryRow | null>(null)
  const [recoverReceiptTarget, setRecoverReceiptTarget] = useState<ReceiptHistoryRow | null>(null)
  const [applyTarget, setApplyTarget] = useState<ReceiptHistoryRow | null>(null)
  const [refundTarget, setRefundTarget] = useState<(ReceiptHistoryRow & { all?: boolean; customerPartyId: number }) | null>(null)
  const [refundBook, setRefundBook] = useState<'CASH' | 'BANK' | 'SPLIT'>('CASH')
  const [refundCashAmount, setRefundCashAmount] = useState('')
  const [refundAmount, setRefundAmount] = useState('')
  const [refundDate, setRefundDate] = useState(today)
  const [refundBankMode, setRefundBankMode] = useState<'UPI' | 'NEFT' | 'RTGS' | 'IMPS'>('UPI')
  const [refundNote, setRefundNote] = useState('')
  const [advancePickerOpen, setAdvancePickerOpen] = useState(false)
  const [advancePickerKind, setAdvancePickerKind] = useState<'advance' | 'credit'>('advance')
  const [advanceTargetBillId, setAdvanceTargetBillId] = useState<number | null>(null)
  const [writeoffBill, setWriteoffBill] = useState<OpenBill | null>(null)
  const [writeoffAmount, setWriteoffAmount] = useState('')
  const [applyDate, setApplyDate] = useState(today)
  const [applyNote, setApplyNote] = useState('')
  const [applyDrafts, setApplyDrafts] = useState<Record<number, string>>({})
  const [editReceiptMode, setEditReceiptMode] = useState<'cash' | 'online' | 'split'>('cash')
  const [editReceiptAmount, setEditReceiptAmount] = useState('0')
  const [editReceiptCash, setEditReceiptCash] = useState('0')
  const [editReceiptOnline, setEditReceiptOnline] = useState('0')
  const [editReceiptDate, setEditReceiptDate] = useState(today)
  const [editReceiptNote, setEditReceiptNote] = useState('')
  const [editAdjustmentDrafts, setEditAdjustmentDrafts] = useState<Record<number, string>>({})
  const [billActionsAnchor, setBillActionsAnchor] = useState<HTMLElement | null>(null)
  const [billActionsRow, setBillActionsRow] = useState<OpenBill | null>(null)
  const [receiptActionsAnchor, setReceiptActionsAnchor] = useState<HTMLElement | null>(null)
  const [receiptActionsRow, setReceiptActionsRow] = useState<ReceiptHistoryRow | null>(null)
  const [receiptAdvanceConfirmOpen, setReceiptAdvanceConfirmOpen] = useState(false)
  const [openBillSort, setOpenBillSort] = useState<SortState<BillSortKey>>({ key: 'bill_date', direction: 'desc' })
  const [ledgerSort, setLedgerSort] = useState<SortState<BillSortKey>>({ key: 'bill_date', direction: 'desc' })
  const [returnSort, setReturnSort] = useState<SortState<ReturnSortKey>>({ key: 'date_time', direction: 'desc' })
  const [receiptSort, setReceiptSort] = useState<SortState<ReceiptSortKey>>({ key: 'when', direction: 'desc' })
  const [expandedOpenBills, setExpandedOpenBills] = useState<Record<number, boolean>>({})
  const [expandedLedgerRows, setExpandedLedgerRows] = useState<Record<number, boolean>>({})
  const [expandedReturns, setExpandedReturns] = useState<Record<number, boolean>>({})
  const [expandedReceipts, setExpandedReceipts] = useState<Record<string, boolean>>({})
  const [sectionOpen, setSectionOpen] = useState<Record<LedgerSectionKey, boolean>>({
    openBills: false,
    billLedger: false,
    exchanges: false,
    returns: false,
    receipts: false,
  })

  const partiesQ = useQuery({
    queryKey: ['customer-ledger-parties'],
    queryFn: fetchLedgerDirectory,
    staleTime: 0,
  })
  const customers = useMemo(() => (partiesQ.data || []).filter(p => p.legacy_customer_id), [partiesQ.data])
  const selectedParty = params.get('party_id')
    ? partiesQ.data?.find(p => String(p.id) === params.get('party_id'))
    : customers.find(p => String(p.legacy_customer_id) === params.get('customer_id'))
  const selectedCustomer = selectedParty?.legacy_customer_id
    ? { ...selectedParty, id: selectedParty.legacy_customer_id } : undefined

  const updateCustomerM = useMutation({
    mutationFn: () => {
      if (!selectedCustomer?.id) throw new Error('Select a customer first')
      const name = customerEditName.trim()
      const opening = Number(customerEditOpening || 0)
      if (!name) throw new Error('Customer name is required')
      if (!Number.isFinite(opening)) throw new Error('Opening balance must be a valid amount')
      return updateCustomer(Number(selectedCustomer.id), {
        name,
        phone: customerEditPhone.trim(),
        address_line: customerEditAddress.trim(),
        opening_balance: opening,
      })
    },
    onSuccess: () => {
      toast.push('Customer updated', 'success')
      setCustomerEditOpen(false)
      queryClient.invalidateQueries({ queryKey: ['customer-ledger-parties'] })
      queryClient.invalidateQueries({ queryKey: ['customers'] })
      queryClient.invalidateQueries({ queryKey: ['parties'] })
      queryClient.invalidateQueries({ queryKey: ['debtors'] })
      queryClient.invalidateQueries({ queryKey: ['customer-ledger'] })
    },
    onError: (err: RequestError) => {
      const message = err?.response?.data?.detail || err?.message || 'Failed to update customer'
      toast.push(String(message), 'error')
    },
  })

  function openCustomerEdit() {
    if (!selectedCustomer) return
    setCustomerEditName(String(selectedCustomer.name || ''))
    setCustomerEditPhone(String(selectedCustomer.phone || ''))
    setCustomerEditAddress(String(selectedCustomer.address_line || ''))
    setCustomerEditOpening(String(signedPartyOpening(selectedParty)))
    setCustomerEditOpen(true)
  }

  // The directory already synchronized legacy customers and exchange credits.
  const ledgerQ = useQuery<DebtorLedgerRow[], Error>({
    queryKey: ['customer-ledger', selectedParty?.id],
    queryFn: () => fetchDebtorLedger(Number(selectedParty?.id), true),
    enabled: Boolean(selectedParty?.id),
    staleTime: 0,
    refetchOnMount: 'always',
  })

  const otherReceiptParty = useMemo(
    () => (partiesQ.data || []).find((party) => String(party.id) === otherReceiptPartyId),
    [otherReceiptPartyId, partiesQ.data],
  )

  const otherReceiptOpenBillsQ = useQuery<OpenBill[], Error>({
    queryKey: ['customer-open-bills', otherReceiptParty?.id],
    queryFn: () => fetchOpenBills(Number(otherReceiptParty?.id)),
    enabled: receiptOpen && Boolean(otherReceiptParty?.id),
  })
  const loansQ = useQuery({
    queryKey: ['customer-ledger-loans', selectedParty?.id],
    queryFn: () => fetchLoans({ party_id: Number(selectedParty?.id), open_only: true }),
    enabled: receiptOpen && Boolean(selectedParty?.id),
    staleTime: 0,
  })
  const writeoffM = useMutation({ mutationFn: () => receivePayment(Number(writeoffBill?.bill_id), { mode: 'cash', is_writeoff: true, writeoff_amount: Number(writeoffAmount), cash_amount: 0, online_amount: 0, payment_date: today, note: 'Customer bill write-off' }), onSuccess: () => { setWriteoffBill(null); setWriteoffAmount(''); queryClient.invalidateQueries({ queryKey: ['customer-ledger'] }); queryClient.invalidateQueries({ queryKey: ['customer-open-bills'] }); queryClient.invalidateQueries({ queryKey: ['customer-ledger-payments'] }); toast.push('Bill write-off recorded', 'success') }, onError: (err: RequestError) => toast.push(String(err?.response?.data?.detail || err?.message || 'Write-off failed'), 'error') })

  const returnsQ = useQuery<CustomerReturnLedgerRow[], Error>({
    queryKey: ['customer-returns', selectedParty?.id],
    queryFn: () => fetchCustomerReturns(Number(selectedParty?.id), true),
    enabled: Boolean(selectedParty?.id),
  })

  const receiptsQ = useQuery<PartyReceipt[], Error>({
    queryKey: ['customer-receipts', selectedParty?.id],
    staleTime: 0,
    refetchOnMount: 'always',
    queryFn: () => fetchPartyReceipts(Number(selectedParty?.id), { deleted_filter: 'all', directory_loaded: true }),
    enabled: Boolean(selectedParty?.id),
  })

  const allPaymentsQ = useQuery<BillPaymentRow[], Error>({
    queryKey: ['customer-ledger-bill-payments', selectedParty?.id, ledgerQ.data?.map((row) => row.bill_id)],
    queryFn: async () => {
      const out: BillPaymentRow[] = []
      const billIds = (ledgerQ.data || []).map((row) => Number(row.bill_id)).filter((id) => id > 0)
      if (billIds.length === 0) return out
      let offset = 0
      const limit = 500
      while (true) {
        const rows = await listPayments({ bill_ids: billIds, limit, offset })
        out.push(...(rows || []))
        if (!rows || rows.length < limit) break
        offset += limit
      }
      return out
    },
    enabled: Boolean(selectedParty?.id) && ledgerQ.isSuccess,
  })

  const receiptM = useMutation({
    mutationFn: ({
      partyId,
      payload,
    }: {
      partyId: number
      payload: {
        mode: 'cash' | 'online' | 'split'
        cash_amount?: number
        online_amount?: number
        note?: string
        payment_date?: string
        allow_cross_customer?: boolean
        adjustments: Array<{ bill_id: number; amount: number }>
        loan_adjustments: Array<{ loan_book: 'CASH' | 'BANK' | 'OPENING'; loan_entry_id: number; amount: number }>
      }
    }) => createPartyReceipt(partyId, payload),
    onSuccess: () => {
      toast.push(loanAdjustmentTotal === receiptTotal ? 'Loan repayment recorded' : 'Receipt recorded', 'success')
      refreshLedgerQueries()
      setReceiptOpen(false)
      setMode('cash')
      setReceiptAmount('0')
      setCashAmount('0')
      setOnlineAmount('0')
      setPaymentDate(today)
      setNote('')
      setAdjustmentDrafts({})
      setLoanAdjustmentDrafts({})
      setOtherReceiptPartyId('')
    },
    onError: (err: RequestError) => toast.push(String(err?.response?.data?.detail || err?.message || 'Failed to record receipt'), 'error'),
  })

  const deleteReceiptM = useMutation({
    mutationFn: async (row: ReceiptHistoryRow) => {
      if (row.sourceType === 'party_receipt') {
        if (!selectedParty?.id) throw new Error('Customer missing')
        return deletePartyReceipt(Number(selectedParty.id), Number(row.receiptId))
      }
      if (row.sourceType === 'advance_refund') {
        if (!selectedParty?.id || !row.refundId) throw new Error('Advance return missing')
        return deleteAdvanceRefund(Number(selectedParty.id), Number(row.refundId))
      }
      if (!row.billId) throw new Error('Bill missing')
      return undoBillPayment(Number(row.billId), Number(row.receiptId))
    },
    onSuccess: async (_data, row) => {
      setDeleteTarget(null)
      await refreshLedgerQueries()
      toast.push(row.sourceType === 'party_receipt' ? 'Receipt deleted' : row.sourceType === 'advance_refund' ? 'Advance return reversed' : 'Bill payment deleted', 'success')
      if (billDetail?.id) {
        try {
          setBillDetail(await getBill(Number(billDetail.id)))
        } catch {
          // Keep the current bill dialog open even if the refresh fails.
        }
      }
    },
    onError: (err: RequestError) => toast.push(String(err?.message || 'Failed to delete receipt'), 'error'),
  })

  const applyReceiptM = useMutation({
    mutationFn: ({
      partyId,
      receiptId,
      payload,
    }: {
      partyId: number
      receiptId: number
      payload: {
        payment_date?: string
        note?: string
        adjustments: Array<{ bill_id: number; amount: number }>
      }
    }) => applyPartyReceipt(partyId, receiptId, payload),
    onSuccess: () => {
      toast.push('Advance applied to bills', 'success')
      setApplyTarget(null)
      setApplyDate(today)
      setApplyNote('')
      setApplyDrafts({})
      refreshLedgerQueries()
    },
    onError: (err: RequestError) => toast.push(String(err?.response?.data?.detail || err?.message || 'Failed to apply advance'), 'error'),
  })

  const editReceiptM = useMutation({
    mutationFn: ({
      partyId,
      receiptId,
      payload,
    }: {
      partyId: number
      receiptId: number
      payload: {
        mode: 'cash' | 'online' | 'split'
        cash_amount?: number
        online_amount?: number
        note?: string
        payment_date?: string
        adjustments?: Array<{ bill_id: number; amount: number }>
      }
    }) => updatePartyReceipt(partyId, receiptId, payload),
    onSuccess: () => {
      toast.push('Receipt updated', 'success')
      setEditReceiptTarget(null)
      refreshLedgerQueries()
    },
    onError: (err: RequestError) => toast.push(String(err?.response?.data?.detail || err?.message || 'Failed to update receipt'), 'error'),
  })

  const recoverReceiptM = useMutation({
    mutationFn: ({ partyId, receiptId }: { partyId: number; receiptId: number }) => recoverPartyReceipt(partyId, receiptId),
    onSuccess: () => {
      toast.push('Receipt recovered', 'success')
      setRecoverReceiptTarget(null)
      refreshLedgerQueries()
    },
    onError: (err: RequestError) => toast.push(String(err?.response?.data?.detail || err?.message || 'Failed to recover receipt'), 'error'),
  })

  const refundAdvanceM = useMutation({
    mutationFn: () => {
      if (!selectedParty?.id || !refundTarget || refundTarget.customerPartyId !== Number(selectedParty.id)) throw new Error('Customer advance missing')
      const amount = Number(refundAmount)
      const cashAmount = refundBook === 'CASH' ? amount : refundBook === 'SPLIT' ? Number(refundCashAmount || 0) : 0
      const bankAmount = refundBook === 'BANK' ? amount : refundBook === 'SPLIT' ? round2(amount - cashAmount) : 0
      return refundPartyAdvance(Number(selectedParty.id), refundTarget.all ? 'all' : Number(refundTarget.receiptId), {
        book: refundBook, amount, cash_amount: cashAmount, bank_amount: bankAmount, refund_date: refundDate,
        bank_mode: refundBook !== 'CASH' ? refundBankMode : undefined, note: refundNote || undefined,
      })
    },
    onSuccess: async () => {
      setRefundTarget(null)
      await refreshLedgerQueries()
      toast.push('Customer advance returned', 'success')
    },
    onError: (err: RequestError) => {
      refreshLedgerQueries()
      if (refundTarget?.all) setRefundTarget(null)
      toast.push(String(err?.response?.data?.detail || err?.message || 'Failed to return advance'), 'error')
    },
  })

  const ledgerRows = ledgerQ.data || []
  const openBills = useMemo(() => (ledgerQ.data || []).filter(row => row.outstanding_amount > 0), [ledgerQ.data])
  const receiptEntryBills = useMemo(
    () => [
      ...openBills.map((bill) => ({ ...bill, party_id: selectedParty?.id, customer_name: selectedParty?.name })),
      ...(otherReceiptOpenBillsQ.data || []).map((bill) => ({
        ...bill,
        party_id: otherReceiptParty?.id,
        customer_name: otherReceiptParty?.name,
      })),
    ],
    [openBills, otherReceiptOpenBillsQ.data, otherReceiptParty?.id, otherReceiptParty?.name, selectedParty?.id, selectedParty?.name],
  )
  const returnRows = returnsQ.data || []
  const exchangeRows = returnRows.filter((row) => Boolean(row.exchange_id))
  const receipts = receiptsQ.data || []
  const adjustments = useMemo(() => (receiptsQ.data || [])
    .filter(row => !row.is_deleted).flatMap(row => row.adjustments || [])
    .sort((a, b) => b.id - a.id), [receiptsQ.data])
  const totalOutstanding = ledgerRows.reduce((sum, row) => sum + Number(row.outstanding_amount || 0), 0)
  const totalReturnCredit = returnRows.reduce((sum, row) => sum + Number(row.credit_amount || 0), 0)
  const totalReturnRefund = returnRows.reduce((sum, row) => sum + Number(row.refund_cash || 0) + Number(row.refund_online || 0), 0)
  const totalExchangePaid = exchangeRows.reduce((sum, row) => sum + Number(row.exchange_payment_cash || 0) + Number(row.exchange_payment_online || 0), 0)
  const totalExchangeRefunded = exchangeRows.reduce((sum, row) => sum + Number(row.exchange_refund_cash || 0) + Number(row.exchange_refund_online || 0), 0)
  const adjustmentTotal = Object.values(adjustmentDrafts).reduce((sum, value) => sum + Number(value || 0), 0)
  const openLoans = (loansQ.data || []).filter((loan) => Number(loan.outstanding_amount || 0) > 0.009)
  const loanAdjustmentTotal = Object.values(loanAdjustmentDrafts).reduce((sum, value) => sum + Number(value || 0), 0)
  const totalAppliedNow = adjustmentTotal + loanAdjustmentTotal
  const receiptTotal = Number(receiptAmount || 0)
  const receiptCashAmount = mode === 'cash' ? receiptTotal : mode === 'online' ? 0 : Number(cashAmount || 0)
  const receiptOnlineAmount = mode === 'online' ? receiptTotal : mode === 'cash' ? 0 : Number(onlineAmount || 0)
  const editReceiptTotal = Number(editReceiptAmount || 0)
  const editReceiptCashAmount = editReceiptMode === 'cash' ? editReceiptTotal : editReceiptMode === 'online' ? 0 : Number(editReceiptCash || 0)
  const editReceiptOnlineAmount = editReceiptMode === 'online' ? editReceiptTotal : editReceiptMode === 'cash' ? 0 : Number(editReceiptOnline || 0)
  const editReceiptApplied = Object.values(editAdjustmentDrafts).reduce((sum, value) => sum + Number(value || 0), 0)
  const editReceiptAdvance = Math.max(0, editReceiptTotal - editReceiptApplied)
  const onAccountAmount = Math.max(0, receiptTotal - totalAppliedNow)
  const applyAvailable = Number(applyTarget?.onAccount || 0)
  const applyAdjustmentTotal = Object.values(applyDrafts).reduce((sum, value) => sum + Number(value || 0), 0)
  const applyRemaining = Math.max(0, applyAvailable - applyAdjustmentTotal)
  const openBillsForReceipt = useMemo(
    () =>
      [...openBills].sort((a, b) => {
        const byDate = String(a.bill_date || '').localeCompare(String(b.bill_date || ''))
        if (byDate !== 0) return byDate
        return Number(a.bill_id || 0) - Number(b.bill_id || 0)
      }),
    [openBills],
  )

  const adjustmentMap = useMemo(() => {
    const map = new Map<number, number>()
    for (const row of adjustments) {
      map.set(Number(row.receipt_id), (map.get(Number(row.receipt_id)) || 0) + Number(row.adjusted_amount || 0))
    }
    return map
  }, [adjustments])

  const adjustmentDetails = useMemo(() => {
    const map = new Map<number, ReceiptBillAdjustment[]>()
    for (const row of adjustments) {
      const receiptId = Number(row.receipt_id)
      const existing = map.get(receiptId) || []
      existing.push(row)
      map.set(receiptId, existing)
    }
    return map
  }, [adjustments])
  const receiptManagedPaymentIds = useMemo(
    () => new Set(adjustments.map((row) => Number(row.bill_payment_id || 0)).filter((id) => id > 0)),
    [adjustments],
  )
  const editReceiptAllocations = editReceiptTarget?.sourceType === 'party_receipt'
    ? adjustmentDetails.get(Number(editReceiptTarget.receiptId)) || []
    : []

  const receiptHistory = useMemo<ReceiptHistoryRow[]>(() => {
    const billIds = new Set(ledgerRows.map((row) => Number(row.bill_id)))
    const partyReceiptRows = receipts.map((receipt) => {
      const lines = adjustmentDetails.get(Number(receipt.id)) || []
      const adjusted = adjustmentMap.get(Number(receipt.id)) || 0
      const allocation =
        lines.length > 0
          ? lines.map((line) => `${line.customer_name && line.customer_name !== selectedParty?.name ? `${line.customer_name} · ` : ''}Bill #${line.bill_id}: ${money(line.adjusted_amount)}`).join(', ')
          : Number(receipt.unallocated_amount || 0) > 0
            ? 'Advance / on account'
            : '-'
      const refunded = Number(receipt.refunded_amount || 0)
      return {
        id: `party-${receipt.id}`,
        receiptId: receipt.id,
        sourceType: 'party_receipt' as const,
        when: receipt.received_at,
        salesReturnId: receipt.sales_return_id ?? null,
        source: receipt.sales_return_id ? `Sales return credit #${receipt.sales_return_id}` : receipt.exchange_id ? `Exchange credit #${receipt.exchange_id}` : 'Customer receipt',
        mode: receipt.mode,
        cash: Number(receipt.cash_amount || 0),
        online: Number(receipt.online_amount || 0),
        total: Number(receipt.total_amount || 0),
        adjusted,
        onAccount: Number(receipt.unallocated_amount || 0),
        allocation: refunded > 0 ? `${allocation} · Returned Rs ${money(refunded)}` : allocation,
        hasCrossCustomerAllocation: lines.some(
          (line) => Number(line.party_id || 0) > 0 && Number(line.party_id) !== Number(selectedParty?.id || 0),
        ),
        note: receipt.note || '',
        isDeleted: Boolean(receipt.is_deleted),
        deletedAt: receipt.deleted_at || null,
        exchangeId: receipt.exchange_id ? Number(receipt.exchange_id) : null,
      }
    })

    const directPaymentRows = ((allPaymentsQ.data || []) as any[])
      .filter((payment) => billIds.has(Number(payment.bill_id)))
      .filter((payment) => !receiptManagedPaymentIds.has(Number(payment.id)))
      .map((payment) => {
        const isWriteoff = Boolean(payment.is_writeoff) || Number(payment.writeoff_amount || 0) > 0
        const cash = Number(payment.cash_amount || 0)
        const online = Number(payment.online_amount || 0)
        const total = isWriteoff ? Number(payment.writeoff_amount || 0) : cash + online
        return {
          id: `bill-payment-${payment.id}`,
          receiptId: payment.id,
          billId: Number(payment.bill_id),
          sourceType: 'bill_payment' as const,
          when: payment.received_at,
          source: isWriteoff ? 'Write-off' : 'Bill payment',
          mode: isWriteoff ? 'writeoff' : payment.mode,
          cash,
          online,
          total,
          adjusted: total,
          onAccount: 0,
          allocation: `${isWriteoff ? 'Written off against Bill' : 'Bill'} #${payment.bill_id}: ${money(total)}`,
          note: payment.note || '',
          isDeleted: false,
          deletedAt: null,
          isWriteoff,
        }
      })

    const advanceRefundRows = receipts.flatMap((receipt) => (receipt.refunds || []).map((refund) => ({
      id: `advance-refund-${refund.id}`,
      receiptId: Number(receipt.id),
      refundId: Number(refund.id),
      sourceType: 'advance_refund' as const,
      when: refund.refunded_at,
      source: 'Advance return',
      mode: String(refund.book || '').toLowerCase(),
      cash: -Number(refund.cash_amount ?? (refund.book === 'CASH' ? refund.amount : 0)),
      online: -Number(refund.bank_amount ?? (refund.book === 'BANK' ? refund.amount : 0)),
      total: -Number(refund.amount || 0),
      adjusted: 0,
      onAccount: 0,
      allocation: `Returned from ${(refund.receipt_ids?.length || 0) > 1 ? 'receipts' : 'receipt'} #${refund.receipt_ids?.join(', #') || receipt.id} via ${refund.book === 'SPLIT' ? `Cashbook + Bankbook${refund.bank_mode ? ` (${refund.bank_mode})` : ''}` : refund.book === 'BANK' ? `Bankbook${refund.bank_mode ? ` (${refund.bank_mode})` : ''}` : 'Cashbook'}`,
      note: refund.note || '',
      isDeleted: Boolean(refund.is_deleted),
      deletedAt: refund.deleted_at || null,
    })))

    return [...partyReceiptRows, ...directPaymentRows, ...advanceRefundRows].sort((a, b) => String(b.when || '').localeCompare(String(a.when || '')))
  }, [adjustmentDetails, adjustmentMap, allPaymentsQ.data, ledgerRows, receiptManagedPaymentIds, receipts, selectedParty?.id, selectedParty?.name])

  useEffect(() => {
    const receiptId = Number(params.get('receipt_id') || params.get('payment_id') || 0)
    if (receiptId <= 0) return
    const target = receiptHistory.find(
      (row) => Number(row.receiptId) === receiptId && (params.get('payment_id') ? row.sourceType === 'bill_payment' : row.sourceType === 'party_receipt'),
    )
    if (!target) return
    setSectionOpen((prev) => (prev.receipts ? prev : { ...prev, receipts: true }))
    setExpandedReceipts((prev) => (prev[target.id] ? prev : { [target.id]: true }))
    window.requestAnimationFrame(() => {
      document.getElementById(`customer-transaction-${target.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    })
  }, [params, receiptHistory])

  const activeReceiptHistory = receiptHistory.filter((row) => !row.isDeleted && row.sourceType !== 'advance_refund')
  const activeAdvanceReturns = receiptHistory.filter((row) => !row.isDeleted && row.sourceType === 'advance_refund')
  const receiptHistoryTotal = activeReceiptHistory.reduce((sum, row) => sum + (row.isWriteoff || row.mode === 'credit' ? 0 : Number(row.total || 0)), 0)
  const exchangeCreditAvailable = activeReceiptHistory.filter((row) => row.mode === 'credit').reduce((sum, row) => sum + Number(row.onAccount || 0), 0)
  const receiptHistoryOnAccountTotal = activeReceiptHistory.reduce((sum, row) => sum + Number(row.onAccount || 0), 0)
  const openingBalance = signedPartyOpening(selectedParty)
  const closingBalance = customerClosingBalance(openingBalance, totalOutstanding, receiptHistoryOnAccountTotal)
  const balanceSources = [
    { name: 'opening balance', query: partiesQ },
    { name: 'bills', query: ledgerQ },
    { name: 'receipts and advances', query: receiptsQ },
  ]
  const failedSources = balanceSources.filter(({ query }) => query.isError && !query.isFetching)
  const balanceError = failedSources.length > 0
  const balanceIsLoading = balanceError || balanceSources.some(({ query }) => query.isPending || query.isFetching)
  // Never reuse a previous failure's snapshot after a payment or a customer change.
  const recoveryQ = useQuery({
    queryKey: ['customer-ledger', selectedParty?.id, 'closing-balance',
      ...balanceSources.map(({ query }) => Math.max(query.errorUpdatedAt, query.dataUpdatedAt))],
    queryFn: () => fetchClosingBalance(Number(selectedParty?.id)),
    enabled: Boolean(selectedParty?.id) && balanceError,
    staleTime: 0,
    gcTime: 0,
  })
  const recovered = balanceError && recoveryQ.isSuccess && !recoveryQ.isFetching
  const displayedClosing = recovered ? recoveryQ.data : closingBalance
  const balanceStatus = balanceError ? 'Retry needed' : 'Loading…'
  const billStatus = ledgerQ.isFetching || ledgerQ.isPending ? 'Loading…' : ledgerQ.isError ? 'Retry needed' : null
  const receiptStatus = receiptsQ.isFetching || receiptsQ.isPending ? 'Loading…' : receiptsQ.isError ? 'Retry needed' : null
  const actualRefundableAdvance = round2(Math.max(0, -closingBalance))
  const refundableForReceipt = (row: ReceiptHistoryRow | null | undefined) => round2(
    row?.mode === 'credit'
      ? Number(row?.onAccount || 0)
      : Math.min(Number(row?.onAccount || 0), actualRefundableAdvance),
  )

  function openAdvanceReturn(row: ReceiptHistoryRow, all = false) {
    const available = all ? fullAdvance : refundableForReceipt(row)
    if (available <= 0) return
    setRefundTarget({ ...row, all, customerPartyId: Number(selectedParty?.id) })
    setRefundAmount(String(available))
    setRefundDate(today)
    setRefundBook('CASH')
    setRefundCashAmount('')
    setRefundNote('')
  }
  const availableAdvanceReceipts = activeReceiptHistory.filter(
    (row) => row.sourceType === 'party_receipt' && Number(row.onAccount || 0) > 0.0001,
  )
  const availableCustomerCredits = availableAdvanceReceipts.filter((row) => row.mode === 'credit')
  const availableCashAdvances = availableAdvanceReceipts.filter((row) => row.mode !== 'credit')
  const unusedAdvance = round2(availableCashAdvances.reduce((sum, row) => sum + Number(row.onAccount), 0))
  const fullAdvance = round2(Math.min(actualRefundableAdvance, unusedAdvance))
  const refundAvailable = refundTarget?.all ? fullAdvance : refundableForReceipt(refundTarget)
  const pickerBalances = advancePickerKind === 'credit' ? availableCustomerCredits : availableCashAdvances

  function billSortValue(row: DebtorLedgerRow | OpenBill, key: BillSortKey): string | number {
    if (key === 'payment_status') {
      const normalized = String(row.payment_status || 'UNPAID').toUpperCase()
      if (normalized === 'UNPAID') return 0
      if (normalized === 'PARTIAL') return 1
      if (normalized === 'PAID') return 2
      return normalized
    }
    return key === 'bill_date' ? String(row.bill_date || '') : Number(row[key] || 0)
  }

  function receiptSortValue(row: ReceiptHistoryRow, key: ReceiptSortKey): string | number {
    if (key === 'when' || key === 'mode') return String(row[key] || '')
    return Number(row[key] || 0)
  }

  function returnSortValue(row: CustomerReturnLedgerRow, key: ReturnSortKey): string | number {
    if (key === 'date_time' || key === 'refund_mode') return String(row[key] || '')
    if (key === 'settlement_total') return actualReturnSettlement(row)
    return Number(row[key] || 0)
  }

  function sortBills<T extends DebtorLedgerRow | OpenBill>(rows: T[], sort: SortState<BillSortKey>) {
    const dir = sort.direction === 'asc' ? 1 : -1
    return [...rows].sort((a, b) => {
      const primary = compareSortValues(billSortValue(a, sort.key), billSortValue(b, sort.key))
      if (primary !== 0) return primary * dir
      return (Number(b.bill_id || 0) - Number(a.bill_id || 0))
    })
  }

  function sortReceipts(rows: ReceiptHistoryRow[], sort: SortState<ReceiptSortKey>) {
    const dir = sort.direction === 'asc' ? 1 : -1
    return [...rows].sort((a, b) => {
      const primary = compareSortValues(receiptSortValue(a, sort.key), receiptSortValue(b, sort.key))
      if (primary !== 0) return primary * dir
      return String(b.id || '').localeCompare(String(a.id || ''), undefined, { numeric: true })
    })
  }

  function sortReturns(rows: CustomerReturnLedgerRow[], sort: SortState<ReturnSortKey>) {
    const dir = sort.direction === 'asc' ? 1 : -1
    return [...rows].sort((a, b) => {
      const primary = compareSortValues(returnSortValue(a, sort.key), returnSortValue(b, sort.key))
      if (primary !== 0) return primary * dir
      return Number(b.return_id || 0) - Number(a.return_id || 0)
    })
  }

  function nextSort<Key extends string>(current: SortState<Key>, key: Key): SortState<Key> {
    return {
      key,
      direction: current.key === key && current.direction === 'asc' ? 'desc' : 'asc',
    }
  }

  const sortedOpenBills = useMemo(() => sortBills(openBills, openBillSort), [openBills, openBillSort])
  const sortedLedgerRows = useMemo(() => sortBills(ledgerRows, ledgerSort), [ledgerRows, ledgerSort])
  const sortedReturnRows = useMemo(() => sortReturns(returnRows, returnSort), [returnRows, returnSort])
  const sortedReceiptHistory = useMemo(() => sortReceipts(receiptHistory, receiptSort), [receiptHistory, receiptSort])

  function toggleSection(key: LedgerSectionKey) {
    setSectionOpen((prev) => ({
      openBills: false,
      billLedger: false,
      exchanges: false,
      returns: false,
      receipts: false,
      [key]: !prev[key],
    }))
  }

  function openReceiptDialog() {
    setAdjustmentDrafts(
      Object.fromEntries(openBills.map((bill) => [Number(bill.bill_id), '0'])),
    )
    setLoanAdjustmentDrafts(Object.fromEntries(openLoans.map((loan) => [`${loan.loan_book}:${loan.loan_entry_id}`, '0'])))
    setMode('cash')
    setReceiptAmount('0')
    setCashAmount('0')
    setOnlineAmount('0')
    setPaymentDate(today)
    setNote('')
    setOtherReceiptPartyId('')
    setReceiptOpen(true)
  }

  function openReceiptForBill(bill: OpenBill) {
    const billId = Number(bill.bill_id)
    const pending = round2(Number(bill.outstanding_amount || 0))
    setAdjustmentDrafts(Object.fromEntries(openBills.map((row) => [Number(row.bill_id), Number(row.bill_id) === billId ? money(pending) : '0'])))
    setLoanAdjustmentDrafts(Object.fromEntries(openLoans.map((loan) => [`${loan.loan_book}:${loan.loan_entry_id}`, '0'])))
    setMode('cash')
    setReceiptAmount(money(pending))
    setCashAmount(money(pending))
    setOnlineAmount('0')
    setPaymentDate(today)
    setNote(`Payment against Bill #${bill.bill_number || bill.bill_id}`)
    setReceiptOpen(true)
  }

  function setDraft(billId: number, value: string) {
    setAdjustmentDrafts((prev) => ({ ...prev, [billId]: normalizeAmountInput(value) }))
  }

  function setReceiptMode(next: 'cash' | 'online' | 'split') {
    setMode(next)
    const total = String(receiptAmount || '0')
    if (next === 'cash') {
      setCashAmount(total)
      setOnlineAmount('0')
    } else if (next === 'online') {
      setCashAmount('0')
      setOnlineAmount(total)
    } else {
      setCashAmount(total)
      setOnlineAmount('0')
    }
  }

  function handleReceiptAmountChange(raw: string) {
    const value = normalizeAmountInput(raw)
    setReceiptAmount(value)
    if (mode === 'cash') {
      setCashAmount(value)
      setOnlineAmount('0')
    } else if (mode === 'online') {
      setCashAmount('0')
      setOnlineAmount(value)
    } else {
      setCashAmount(value)
      setOnlineAmount('0')
    }
  }

  function setEditReceiptModeValue(next: 'cash' | 'online' | 'split') {
    setEditReceiptMode(next)
    const total = String(editReceiptAmount || '0')
    if (next === 'cash') {
      setEditReceiptCash(total)
      setEditReceiptOnline('0')
    } else if (next === 'online') {
      setEditReceiptCash('0')
      setEditReceiptOnline(total)
    } else {
      setEditReceiptCash(total)
      setEditReceiptOnline('0')
    }
  }

  function handleEditReceiptAmountChange(raw: string) {
    const value = normalizeAmountInput(raw)
    setEditReceiptAmount(value)
    if (editReceiptMode === 'cash') {
      setEditReceiptCash(value)
      setEditReceiptOnline('0')
    } else if (editReceiptMode === 'online') {
      setEditReceiptCash('0')
      setEditReceiptOnline(value)
    } else {
      setEditReceiptCash(value)
      setEditReceiptOnline('0')
    }
  }

  function setEditSplitCash(raw: string) {
    const value = normalizeAmountInput(raw)
    setEditReceiptCash(value)
    setEditReceiptAmount(money(Number(value || 0) + Number(editReceiptOnline || 0)))
  }

  function setEditSplitOnline(raw: string) {
    const value = normalizeAmountInput(raw)
    setEditReceiptOnline(value)
    setEditReceiptAmount(money(Number(editReceiptCash || 0) + Number(value || 0)))
  }

  function setSplitCash(raw: string) {
    const value = normalizeAmountInput(raw)
    setCashAmount(value)
    setReceiptAmount(money(Number(value || 0) + Number(onlineAmount || 0)))
  }

  function setSplitOnline(raw: string) {
    const value = normalizeAmountInput(raw)
    setOnlineAmount(value)
    setReceiptAmount(money(Number(cashAmount || 0) + Number(value || 0)))
  }

  function fillBillAdjustmentOnFocus(bill: OpenBill) {
    const billId = Number(bill.bill_id)
    const current = Number(adjustmentDrafts[billId] || 0)
    if (current > 0) return
    const usedElsewhere = Object.entries(adjustmentDrafts).reduce((sum, [id, value]) => {
      return Number(id) === billId ? sum : sum + Number(value || 0)
    }, 0)
    const remaining = Math.max(0, receiptTotal - loanAdjustmentTotal - usedElsewhere)
    if (remaining <= 0) return
    setDraft(billId, money(Math.min(Number(bill.outstanding_amount || 0), remaining)))
  }

  function clampBillAdjustment(bill: OpenBill, rawValue?: string) {
    const billId = Number(bill.bill_id)
    const raw = Number(rawValue ?? adjustmentDrafts[billId] ?? 0)
    if (!Number.isFinite(raw) || raw <= 0) {
      setDraft(billId, '0')
      return
    }
    setDraft(billId, money(raw))
  }

  function fillAdjustmentsFromReceipt() {
    let remaining = receiptTotal - loanAdjustmentTotal
    const next: Record<number, string> = {}
    for (const bill of receiptEntryBills) {
      const amount = Math.min(Number(bill.outstanding_amount || 0), Math.max(0, remaining))
      next[Number(bill.bill_id)] = amount > 0 ? money(amount) : '0'
      remaining = Math.max(0, remaining - amount)
    }
    setAdjustmentDrafts(next)
  }

  function clearReceiptAdjustments() {
    setAdjustmentDrafts(
      Object.fromEntries(receiptEntryBills.map((bill) => [Number(bill.bill_id), '0'])),
    )
    setLoanAdjustmentDrafts(Object.fromEntries(openLoans.map((loan) => [`${loan.loan_book}:${loan.loan_entry_id}`, '0'])))
  }

  function openApplyAdvance(row: ReceiptHistoryRow, targetBillId: number | null = null) {
    setApplyTarget(row)
    setApplyDate(today)
    setApplyNote('')
    setApplyDrafts(Object.fromEntries(openBillsForReceipt.map((bill) => {
      const matches = targetBillId === null || Number(bill.bill_id) === targetBillId
      const amount = matches && targetBillId !== null ? Math.min(Number(bill.outstanding_amount || 0), Number(row.onAccount || 0)) : 0
      return [Number(bill.bill_id), amount > 0 ? money(amount) : '0']
    })))
  }

  function openEditReceipt(row: ReceiptHistoryRow) {
    if (row.isDeleted || row.sourceType !== 'party_receipt') return
    const cash = Number(row.cash || 0)
    const online = Number(row.online || 0)
    const total = Number(row.total || cash + online)
    const normalizedMode =
      cash > 0 && online > 0
        ? 'split'
        : String(row.mode || '').toLowerCase() === 'online'
          ? 'online'
          : String(row.mode || '').toLowerCase() === 'split'
            ? 'split'
            : 'cash'
    setEditReceiptTarget(row)
    const lines = adjustmentDetails.get(Number(row.receiptId)) || []
    setEditAdjustmentDrafts(Object.fromEntries(lines.map((line) => [Number(line.bill_id), money(line.adjusted_amount)])))
    setEditReceiptMode(normalizedMode)
    setEditReceiptAmount(money(total))
    setEditReceiptCash(money(cash))
    setEditReceiptOnline(money(online))
    setEditReceiptDate(String(row.when || today).slice(0, 10))
    setEditReceiptNote(row.note || '')
  }

  function setApplyDraft(billId: number, value: string) {
    setApplyDrafts((prev) => ({ ...prev, [billId]: normalizeAmountInput(value) }))
  }

  function fillApplyAdjustmentOnFocus(bill: OpenBill) {
    const billId = Number(bill.bill_id)
    const current = Number(applyDrafts[billId] || 0)
    if (current > 0) return
    const usedElsewhere = Object.entries(applyDrafts).reduce((sum, [id, value]) => {
      return Number(id) === billId ? sum : sum + Number(value || 0)
    }, 0)
    const remaining = Math.max(0, applyAvailable - usedElsewhere)
    if (remaining <= 0) return
    setApplyDraft(billId, money(Math.min(Number(bill.outstanding_amount || 0), remaining)))
  }

  function clampApplyAdjustment(bill: OpenBill, rawValue?: string) {
    const billId = Number(bill.bill_id)
    const raw = Number(rawValue ?? applyDrafts[billId] ?? 0)
    if (!Number.isFinite(raw) || raw <= 0) {
      setApplyDraft(billId, '0')
      return
    }
    setApplyDraft(billId, money(raw))
  }

  function fillApplyFromAdvance() {
    let remaining = applyAvailable
    const next: Record<number, string> = {}
    for (const bill of openBillsForReceipt) {
      const amount = Math.min(Number(bill.outstanding_amount || 0), Math.max(0, remaining))
      next[Number(bill.bill_id)] = amount > 0 ? money(amount) : '0'
      remaining = Math.max(0, remaining - amount)
    }
    setApplyDrafts(next)
  }

  function clearApplyAdjustments() {
    setApplyDrafts(Object.fromEntries(openBillsForReceipt.map((bill) => [Number(bill.bill_id), '0'])))
  }

  async function openBillDetail(billId: number) {
    if (!Number.isFinite(billId) || billId <= 0) return
    setBillOpen(true)
    setBillLoading(true)
    setBillDetail(null)
    try {
      const data = await getBill(billId)
      setBillDetail(data)
    } catch {
      setBillDetail(null)
    } finally {
      setBillLoading(false)
    }
  }

  function refreshLedgerQueries() {
    return Promise.all([
      queryClient.invalidateQueries({ queryKey: ['customers'] }),
      queryClient.invalidateQueries({ queryKey: ['customer-summary'] }),
      queryClient.invalidateQueries({ queryKey: ['accounting-vouchers'] }),
      queryClient.invalidateQueries({ queryKey: ['customer-ledger'] }),
      queryClient.invalidateQueries({ queryKey: ['customer-open-bills'] }),
      queryClient.invalidateQueries({ queryKey: ['customer-returns'] }),
      queryClient.invalidateQueries({ queryKey: ['customer-receipts'] }),
      queryClient.invalidateQueries({ queryKey: ['customer-receipt-adjustments'] }),
      queryClient.invalidateQueries({ queryKey: ['customer-ledger-bill-payments'] }),
      queryClient.invalidateQueries({ queryKey: ['loans'] }),
      queryClient.invalidateQueries({ queryKey: ['customer-ledger-loans'] }),
      queryClient.invalidateQueries({ queryKey: ['bill-payments-panel'] }),
      queryClient.invalidateQueries({ queryKey: ['credit-bills'] }),
      queryClient.invalidateQueries({ queryKey: ['cashbook-day'] }),
      queryClient.invalidateQueries({ queryKey: ['cashbook-all-entries'] }),
      queryClient.invalidateQueries({ queryKey: ['cashbook-daily-summary'] }),
      queryClient.invalidateQueries({ queryKey: ['cashbook-payments-day'] }),
      queryClient.invalidateQueries({ queryKey: ['cashbook-all-payments'] }),
      queryClient.invalidateQueries({ queryKey: ['cashbook-receipts-day'] }),
      queryClient.invalidateQueries({ queryKey: ['cashbook-all-receipts'] }),
      queryClient.invalidateQueries({ queryKey: ['bankbook-day'] }),
      queryClient.invalidateQueries({ queryKey: ['bankbook-all-entries'] }),
      queryClient.invalidateQueries({ queryKey: ['bankbook-daily-summary'] }),
      queryClient.invalidateQueries({ queryKey: ['bankbook-payments-day'] }),
      queryClient.invalidateQueries({ queryKey: ['bankbook-all-payments'] }),
      queryClient.invalidateQueries({ queryKey: ['bankbook-receipts-day'] }),
      queryClient.invalidateQueries({ queryKey: ['bankbook-all-receipts'] }),
      queryClient.invalidateQueries({ queryKey: ['dash-cashbook'] }),
      queryClient.invalidateQueries({ queryKey: ['dash-cashbook-history'] }),
      queryClient.invalidateQueries({ queryKey: ['dash-cashbook-history-summary'] }),
    ])
  }

  function renderBillRefs(text: string) {
    const raw = String(text || '-')
    if (raw === '-') return raw
    return raw.split(/(Bill #\d+)/g).map((part, index) => {
      const match = /^Bill #(\d+)$/.exec(part)
      if (!match) return part
      return (
        <Link
          key={`${part}-${index}`}
          component="button"
          underline="hover"
          onClick={() => openBillDetail(Number(match[1]))}
          sx={{ fontWeight: 600, verticalAlign: 'baseline' }}
        >
          {part}
        </Link>
      )
    })
  }

  function saveReceipt(confirmAdvance = false) {
    if (!selectedParty?.id) {
      toast.push('Select a customer before saving receipt', 'warning')
      return
    }
    if (receiptTotal <= 0) {
      toast.push('Receipt amount must be greater than 0', 'warning')
      return
    }
    if (loanAdjustmentTotal > 0 && (loansQ.isError || loansQ.isFetching || Object.entries(loanAdjustmentDrafts).some(
      ([key, amount]) => Number(amount) > 0 && !openLoans.some(loan => key === `${loan.loan_book}:${loan.loan_entry_id}` && Number(amount) <= loan.outstanding_amount),
    ))) {
      toast.push('Check the latest pending loans and re-enter the repayment', 'warning')
      return
    }
    if (totalAppliedNow > receiptTotal + 0.0001) {
      toast.push('Bill and loan adjustments cannot exceed the receipt total', 'warning')
      return
    }
    if (!confirmAdvance && totalAppliedNow > 0.0001 && onAccountAmount > 0.0001) {
      setReceiptAdvanceConfirmOpen(true)
      return
    }
    setReceiptAdvanceConfirmOpen(false)
    receiptM.mutate({
      partyId: Number(selectedParty.id),
      payload: {
        mode,
        cash_amount: receiptCashAmount,
        online_amount: receiptOnlineAmount,
        payment_date: paymentDate,
        note: note.trim() || undefined,
        allow_cross_customer: Boolean(otherReceiptParty?.id),
        adjustments: receiptEntryBills
          .map((bill) => ({
            bill_id: Number(bill.bill_id),
            amount: Number(adjustmentDrafts[Number(bill.bill_id)] || 0),
          }))
          .filter((adj) => adj.amount > 0),
        loan_adjustments: openLoans
          .map((loan) => ({ loan_book: loan.loan_book, loan_entry_id: loan.loan_entry_id, amount: Number(loanAdjustmentDrafts[`${loan.loan_book}:${loan.loan_entry_id}`] || 0) }))
          .filter((row) => row.amount > 0),
      },
    })
  }

  function saveApplyAdvance() {
    if (!selectedParty?.id || !applyTarget?.receiptId) {
      toast.push('Select an advance receipt before applying', 'warning')
      return
    }
    if (!applyDate) {
      toast.push('Select an apply date', 'warning')
      return
    }
    if (applyAdjustmentTotal <= 0) {
      toast.push('Enter at least one bill adjustment', 'warning')
      return
    }
    applyReceiptM.mutate({
      partyId: Number(selectedParty.id),
      receiptId: Number(applyTarget.receiptId),
      payload: {
        payment_date: applyDate,
        note: applyNote.trim() || undefined,
        adjustments: openBills
          .map((bill) => ({
            bill_id: Number(bill.bill_id),
            amount: Number(applyDrafts[Number(bill.bill_id)] || 0),
          }))
          .filter((adj) => adj.amount > 0),
      },
    })
  }

  function saveEditReceipt() {
    if (!selectedParty?.id || !editReceiptTarget?.receiptId) {
      toast.push('Select a receipt before saving changes', 'warning')
      return
    }
    if (!editReceiptDate) {
      toast.push('Select a receipt date', 'warning')
      return
    }
    if (editReceiptTotal <= 0) {
      toast.push('Receipt amount must be greater than 0', 'warning')
      return
    }
    if (editReceiptApplied > editReceiptTotal + 0.0001) {
      toast.push('Amounts adjusted against bills cannot exceed the receipt total', 'warning')
      return
    }
    editReceiptM.mutate({
      partyId: Number(selectedParty.id),
      receiptId: Number(editReceiptTarget.receiptId),
      payload: {
        mode: editReceiptMode,
        cash_amount: editReceiptCashAmount,
        online_amount: editReceiptOnlineAmount,
        payment_date: editReceiptDate,
        note: editReceiptNote.trim() || undefined,
        adjustments: Object.entries(editAdjustmentDrafts).map(([billId, amount]) => ({ bill_id: Number(billId), amount: Number(amount || 0) })).filter((row) => row.amount > 0),
      },
    })
  }

  function saveRecoverReceipt() {
    if (!selectedParty?.id || !recoverReceiptTarget?.receiptId) return
    recoverReceiptM.mutate({
      partyId: Number(selectedParty.id),
      receiptId: Number(recoverReceiptTarget.receiptId),
    })
  }

  return (
    <Stack gap={2}>
      <Stack direction={{ xs: 'column', md: 'row' }} justifyContent="space-between" flexWrap="wrap" gap={2}>
        <Stack direction="row" gap={1} alignItems="center">
          {params.get('return_to') ? <Button size="small" startIcon={<ArrowBackIcon />} onClick={() => navigate(String(params.get('return_to')), { replace: true })}>Back</Button> : null}
          <Typography variant="h5">Customer Ledger</Typography>
        </Stack>
        <Stack direction={{ xs: 'column', sm: 'row' }} gap={1} flexWrap="wrap"
          sx={{ maxWidth: '100%', '& .MuiButton-root': { maxWidth: '100%', overflowWrap: 'anywhere' } }}>
          <Button variant="contained" onClick={openReceiptDialog} disabled={!selectedParty || balanceIsLoading}>
            Record Receipt
          </Button>
          <Tooltip title={availableCustomerCredits.length > 0 ? 'Apply exchange credit to outstanding bills' : 'No customer credit is available'} arrow>
            <span>
              <Button
                variant="outlined"
                color="warning"
                onClick={() => {
                  if (availableCustomerCredits.length === 1) openApplyAdvance(availableCustomerCredits[0])
                  else { setAdvancePickerKind('credit'); setAdvancePickerOpen(true) }
                }}
                disabled={!selectedParty || balanceIsLoading || availableCustomerCredits.length === 0}
              >
                Adjust Customer Credit
              </Button>
            </span>
          </Tooltip>
          <Button variant="outlined" color="warning"
            disabled={!selectedParty || balanceIsLoading || !(fullAdvance > 0) || refundAdvanceM.isPending}
            onClick={() => openAdvanceReturn(availableCashAdvances[0], true)}>
            Return All Advance{!balanceIsLoading && fullAdvance > 0 ? ` · Rs ${money(fullAdvance)}` : ''}
          </Button>
          <Tooltip title={availableCashAdvances.length > 0 ? 'Apply an available customer advance to open bills' : 'No available advance for this customer'} arrow>
            <span>
              <Button
                variant="outlined"
                onClick={() => { setAdvancePickerKind('advance'); setAdvancePickerOpen(true) }}
                disabled={!selectedParty || balanceIsLoading || availableCashAdvances.length === 0}
              >
                Adjust Advance
              </Button>
            </span>
          </Tooltip>
        </Stack>
      </Stack>

      <Paper sx={{ p: 2 }}>
        <Autocomplete
          options={customers}
          value={selectedParty?.legacy_customer_id ? selectedParty : null}
          loading={partiesQ.isFetching}
          filterOptions={filterCustomers}
          getOptionKey={party => party.id}
          getOptionLabel={party => [party.name, party.phone].filter(Boolean).join(' • ')}
          isOptionEqualToValue={(a, b) => a.id === b.id}
          autoHighlight
          noOptionsText="No matching customer"
          onChange={(_, customer) => {
            const nextId = String(customer?.legacy_customer_id || '')
            const newParams = new URLSearchParams(params)
            if (nextId) newParams.set('customer_id', nextId)
            else newParams.delete('customer_id')
            newParams.delete('party_id')
            newParams.delete('payment_id')
            newParams.delete('bill_id')
            newParams.delete('receipt_id')
            setParams(newParams, { replace: true })
          }}
          renderInput={input => <TextField {...input} label="Customer" placeholder="Search by name or phone"
            error={partiesQ.isError} helperText={partiesQ.isError ? 'Could not load customers. Refresh to retry.' : undefined} />}
        />
      </Paper>

      {selectedCustomer && (
        <Paper sx={{ p: 2 }}>
          <Stack gap={1.75}>
            <Stack direction={{ xs: 'column', md: 'row' }} gap={2} justifyContent="space-between" alignItems={{ md: 'flex-start' }}>
              <Box>
                <Stack direction="row" gap={1} alignItems="center" flexWrap="wrap" useFlexGap>
                  <Typography fontWeight={800}>{selectedCustomer.name}</Typography>
                  <Button size="small" variant="text" startIcon={<EditIcon />} onClick={openCustomerEdit}>
                    Edit Customer
                  </Button>
                </Stack>
                {[selectedCustomer.phone, selectedCustomer.address_line].filter(Boolean).length > 0 ? (
                  <Typography variant="body2" color="text.secondary">
                    {[selectedCustomer.phone, selectedCustomer.address_line].filter(Boolean).join(' • ')}
                  </Typography>
                ) : null}
              </Box>

              <Box
                sx={{
                  display: 'grid',
                  gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr' },
                  gap: 1.5,
                  minWidth: { md: 440 },
                  alignSelf: { xs: 'stretch', md: 'flex-start' },
                }}
              >
                <Box sx={{ borderLeft: '4px solid', borderColor: `${balanceChipColor(openingBalance)}.main`, pl: 1.5 }}>
                  <Typography variant="caption" color="text.secondary" fontWeight={900}>
                    OP Balance
                  </Typography>
                  <Typography fontWeight={900} fontSize={20} color={`${balanceChipColor(openingBalance)}.main`}>
                    {signedBalanceLabel(openingBalance)}
                  </Typography>
                </Box>

                <Box sx={{ borderLeft: '4px solid', borderColor: `${balanceChipColor(displayedClosing)}.main`, pl: 1.5 }}>
                  <Typography variant="caption" color="text.secondary" fontWeight={900}>
                    CL Balance
                  </Typography>
                  <Typography fontWeight={900} fontSize={20} color={`${balanceChipColor(displayedClosing)}.main`}>
                    {!balanceIsLoading || recovered ? signedBalanceLabel(displayedClosing)
                      : balanceError && recoveryQ.isError ? 'Retry needed' : 'Checking…'}
                  </Typography>
                </Box>
              </Box>
            </Stack>

            {balanceError ? (
              <Alert severity="error" action={<Button onClick={() => failedSources.forEach(({ query }) => void query.refetch())}>Retry</Button>}>
                Could not load {failedSources.map(source => source.name).join(', ')}.
                {recovered ? ' Closing balance verified separately. Retry to load details.'
                  : recoveryQ.isError ? ' Could not verify the closing balance. Retry or check the local server.'
                  : ' Checking the closing balance separately…'}
              </Alert>
            ) : !balanceIsLoading && (
              <Typography variant="body2" sx={{ px: 2, py: 1 }}>
                Opening {signedBalanceLabel(openingBalance)} + bills Rs {money(totalOutstanding)}
                {' − unused advance Rs '}{money(unusedAdvance)} − customer credit Rs {money(exchangeCreditAvailable)}
                {' = '}{signedBalanceLabel(closingBalance)} · Refundable advance Rs {money(fullAdvance)}
              </Typography>
            )}
            <Box
              sx={{
                display: 'grid',
                gridTemplateColumns: {
                  xs: '1fr 1fr',
                  md: 'repeat(6, minmax(110px, 1fr))',
                },
                borderTop: '1px solid',
                borderColor: 'divider',
                pt: 1.5,
                gap: 1.5,
              }}
            >
              {[
                { label: 'Outstanding', value: billStatus ?? `Rs ${money(totalOutstanding)}`, color: totalOutstanding > 0 ? 'error.main' : 'success.main' },
                { label: 'Unused Advance', value: receiptStatus ?? `Rs ${money(unusedAdvance)}`, color: unusedAdvance > 0 ? 'info.main' : 'text.primary' },
                { label: 'Receipts', value: receiptStatus ?? `Rs ${money(receiptHistoryTotal)}`, color: 'success.main' },
                { label: 'Returns', value: `Rs ${money(totalReturnCredit + totalReturnRefund)}`, color: 'warning.main' },
                { label: 'Open Bills', value: billStatus ?? String(openBills.length), color: 'primary.main' },
              ].map((item) => (
                <Box key={item.label}>
                  <Typography variant="caption" color="text.secondary" fontWeight={800}>
                    {item.label}
                  </Typography>
                  <Typography fontWeight={900} color={item.color}>
                    {item.value}
                  </Typography>
                </Box>
              ))}
            </Box>
          </Stack>
        </Paper>
      )}

      <CollapsibleLedgerSection
        title="Open Bills"
        open={sectionOpen.openBills}
        onToggle={() => toggleSection('openBills')}
        summary={
          <>
            <Chip size="small" variant="outlined" label={billStatus ?? `${openBills.length} open`} sx={{ fontWeight: 800 }} />
            <Chip size="small" color={totalOutstanding > 0 ? 'error' : 'success'} label={billStatus ?? `Pending Rs ${money(totalOutstanding)}`} sx={{ fontWeight: 800 }} />
          </>
        }
      >
        <Box sx={billGridSx}>
          <table className="table customer-ledger-grid">
            <thead>
              <tr>
                <th className="expand-col"></th>
                <SortableHeader label="Bill" sortKey="bill_id" sort={openBillSort} onSort={(key) => setOpenBillSort((prev) => nextSort(prev, key))} className="bill-col" />
                <SortableHeader label="Date" sortKey="bill_date" sort={openBillSort} onSort={(key) => setOpenBillSort((prev) => nextSort(prev, key))} className="date-col" />
                <SortableHeader label="Total" sortKey="total_amount" sort={openBillSort} onSort={(key) => setOpenBillSort((prev) => nextSort(prev, key))} className="amount-col" />
                <SortableHeader label="Paid" sortKey="paid_amount" sort={openBillSort} onSort={(key) => setOpenBillSort((prev) => nextSort(prev, key))} className="amount-col" />
                <SortableHeader label="Write-off" sortKey="writeoff_amount" sort={openBillSort} onSort={(key) => setOpenBillSort((prev) => nextSort(prev, key))} className="amount-col" />
                <SortableHeader label="Pending" sortKey="outstanding_amount" sort={openBillSort} onSort={(key) => setOpenBillSort((prev) => nextSort(prev, key))} className="amount-col" />
                <SortableHeader label="Status" sortKey="payment_status" sort={openBillSort} onSort={(key) => setOpenBillSort((prev) => nextSort(prev, key))} className="status-col" />
                <th className="notes-col">Notes</th>
                <th className="action-col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {sortedOpenBills.map((row) => {
                const billId = Number(row.bill_id)
                const isExpanded = Boolean(expandedOpenBills[billId])
                return (
                  <Fragment key={row.bill_id}>
                    <tr className={billStatusClass(row.payment_status)}>
                      <td className="expand-col">
                        <IconButton
                          size="small"
                          onClick={() => setExpandedOpenBills((prev) => (prev[billId] ? {} : { [billId]: true }))}
                        >
                          {isExpanded ? <KeyboardArrowDownIcon fontSize="small" /> : <KeyboardArrowRightIcon fontSize="small" />}
                        </IconButton>
                      </td>
                      <td>
                        <Stack gap={0.25}>
                          <Link
                            component="button"
                            underline="hover"
                            onClick={() => openBillDetail(billId)}
                            sx={{ fontWeight: 800 }}
                          >
                            Bill #{row.bill_number || row.bill_id}
                          </Link>
                        </Stack>
                      </td>
                      <td className="date-col">
                        <LedgerDateCell value={row.bill_date} />
                      </td>
                      <td className="amount-col"><MoneyCell value={row.total_amount} tone="total" /></td>
                      <td className="amount-col"><MoneyCell value={row.paid_amount} tone="paid" /></td>
                      <td className="amount-col"><MoneyCell value={row.writeoff_amount} tone="writeoff" /></td>
                      <td className="amount-col"><MoneyCell value={row.outstanding_amount} tone="pending" strong /></td>
                      <td>{statusChip(row.payment_status)}</td>
                      <td className="notes-col">
                        <Typography variant="body2" className="clip-text">{row.notes || '-'}</Typography>
                      </td>
                      <td className="action-col"><Button size="small" variant="outlined" onClick={(event)=>{setBillActionsAnchor(event.currentTarget);setBillActionsRow(row)}}>Actions</Button></td>
                    </tr>
                    {isExpanded ? (
                      <tr className="detail-row">
                        <td colSpan={10}>
                          <Stack gap={1}>
                            <Typography variant="body2" sx={{ whiteSpace: 'normal', wordBreak: 'break-word' }}>
                              <b>Notes:</b> {row.notes || '-'}
                            </Typography>
                            <Stack direction={{ xs: 'column', sm: 'row' }} gap={1.5} flexWrap="wrap" useFlexGap>
                              <Typography variant="caption">Bill date: <b>{row.bill_date || '-'}</b></Typography>
                              <Typography variant="caption">Total: <b>Rs {money(row.total_amount)}</b></Typography>
                              <Typography variant="caption">Paid: <b>Rs {money(row.paid_amount)}</b></Typography>
                              <Typography variant="caption">Write-off: <b>Rs {money(row.writeoff_amount)}</b></Typography>
                              <Typography variant="caption">Pending: <b>Rs {money(row.outstanding_amount)}</b></Typography>
                            </Stack>
                          </Stack>
                        </td>
                      </tr>
                    ) : null}
                  </Fragment>
                )
              })}
              {openBills.length === 0 && (
                <tr>
                  <td colSpan={10}>
                    <Box p={2} color="text.secondary">
                      {selectedParty ? billStatus ?? 'No open bills for this customer.' : 'Select a customer to view open bills.'}
                    </Box>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </Box>
        <Menu anchorEl={billActionsAnchor} open={Boolean(billActionsAnchor)} onClose={()=>{setBillActionsAnchor(null);setBillActionsRow(null)}}>
          <MenuItem onClick={()=>{const row=billActionsRow;setBillActionsAnchor(null);setBillActionsRow(null);if(row)openReceiptForBill(row)}}>Receive Payment</MenuItem>
          <MenuItem disabled={availableCashAdvances.length===0} onClick={()=>{const row=billActionsRow;setBillActionsAnchor(null);setBillActionsRow(null);if(row){setAdvanceTargetBillId(Number(row.bill_id));setAdvancePickerKind('advance');setAdvancePickerOpen(true)}}}>Adjust Advance</MenuItem>
          <MenuItem onClick={()=>{const row=billActionsRow;setBillActionsAnchor(null);setBillActionsRow(null);if(row){setWriteoffBill(row);setWriteoffAmount(String(row.outstanding_amount))}}}>Write-off</MenuItem>
        </Menu>
      </CollapsibleLedgerSection>

      <CollapsibleLedgerSection
        title="Bill Ledger"
        open={sectionOpen.billLedger}
        onToggle={() => toggleSection('billLedger')}
        summary={
          <>
            <Chip size="small" variant="outlined" label={billStatus ?? `${ledgerRows.length} bills`} sx={{ fontWeight: 800 }} />
            <Chip size="small" color={totalOutstanding > 0 ? 'error' : 'success'} label={billStatus ?? `Outstanding Rs ${money(totalOutstanding)}`} sx={{ fontWeight: 800 }} />
          </>
        }
      >
        <Box sx={billGridSx}>
          <table className="table customer-ledger-grid">
            <thead>
              <tr>
                <th className="expand-col"></th>
                <SortableHeader label="Bill" sortKey="bill_id" sort={ledgerSort} onSort={(key) => setLedgerSort((prev) => nextSort(prev, key))} className="bill-col" />
                <SortableHeader label="Date" sortKey="bill_date" sort={ledgerSort} onSort={(key) => setLedgerSort((prev) => nextSort(prev, key))} className="date-col" />
                <SortableHeader label="Total" sortKey="total_amount" sort={ledgerSort} onSort={(key) => setLedgerSort((prev) => nextSort(prev, key))} className="amount-col" />
                <SortableHeader label="Paid" sortKey="paid_amount" sort={ledgerSort} onSort={(key) => setLedgerSort((prev) => nextSort(prev, key))} className="amount-col" />
                <SortableHeader label="Write-off" sortKey="writeoff_amount" sort={ledgerSort} onSort={(key) => setLedgerSort((prev) => nextSort(prev, key))} className="amount-col" />
                <SortableHeader label="Pending" sortKey="outstanding_amount" sort={ledgerSort} onSort={(key) => setLedgerSort((prev) => nextSort(prev, key))} className="amount-col" />
                <SortableHeader label="Status" sortKey="payment_status" sort={ledgerSort} onSort={(key) => setLedgerSort((prev) => nextSort(prev, key))} className="status-col" />
                <th className="notes-col">Notes</th>
              </tr>
            </thead>
            <tbody>
              {sortedLedgerRows.map((row) => {
                const billId = Number(row.bill_id)
                const isExpanded = Boolean(expandedLedgerRows[billId])
                return (
                  <Fragment key={row.bill_id}>
                    <tr className={billStatusClass(row.payment_status)}>
                      <td className="expand-col">
                        <IconButton
                          size="small"
                          onClick={() => setExpandedLedgerRows((prev) => (prev[billId] ? {} : { [billId]: true }))}
                        >
                          {isExpanded ? <KeyboardArrowDownIcon fontSize="small" /> : <KeyboardArrowRightIcon fontSize="small" />}
                        </IconButton>
                      </td>
                      <td>
                        <Stack gap={0.25}>
                          <Link
                            component="button"
                            underline="hover"
                            onClick={() => openBillDetail(billId)}
                            sx={{ fontWeight: 800 }}
                          >
                            Bill #{row.bill_number || row.bill_id}
                          </Link>
                        </Stack>
                      </td>
                      <td className="date-col">
                        <LedgerDateCell value={row.bill_date} />
                      </td>
                      <td className="amount-col"><MoneyCell value={row.total_amount} tone="total" /></td>
                      <td className="amount-col"><MoneyCell value={row.paid_amount} tone="paid" /></td>
                      <td className="amount-col"><MoneyCell value={row.writeoff_amount} tone="writeoff" /></td>
                      <td className="amount-col"><MoneyCell value={row.outstanding_amount} tone="pending" strong /></td>
                      <td>{statusChip(row.payment_status)}</td>
                      <td className="notes-col">
                        <Typography variant="body2" className="clip-text">{row.notes || '-'}</Typography>
                      </td>
                    </tr>
                    {isExpanded ? (
                      <tr className="detail-row">
                        <td colSpan={9}>
                          <Stack gap={1}>
                            <Typography variant="body2" sx={{ whiteSpace: 'normal', wordBreak: 'break-word' }}>
                              <b>Notes:</b> {row.notes || '-'}
                            </Typography>
                            <Stack direction={{ xs: 'column', sm: 'row' }} gap={1.5} flexWrap="wrap" useFlexGap>
                              <Typography variant="caption">Customer: <b>{row.customer_name || '-'}</b></Typography>
                              <Typography variant="caption">Bill date: <b>{row.bill_date || '-'}</b></Typography>
                              <Typography variant="caption">Total: <b>Rs {money(row.total_amount)}</b></Typography>
                              <Typography variant="caption">Paid: <b>Rs {money(row.paid_amount)}</b></Typography>
                              <Typography variant="caption">Write-off: <b>Rs {money(row.writeoff_amount)}</b></Typography>
                              <Typography variant="caption">Pending: <b>Rs {money(row.outstanding_amount)}</b></Typography>
                            </Stack>
                          </Stack>
                        </td>
                      </tr>
                    ) : null}
                  </Fragment>
                )
              })}
              {ledgerRows.length === 0 && (
                <tr>
                  <td colSpan={9}>
                    <Box p={2} color="text.secondary">
                      {selectedParty ? billStatus ?? 'No debtor ledger rows for this customer yet.' : 'Select a customer to view the ledger.'}
                    </Box>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </Box>
      </CollapsibleLedgerSection>

      <CollapsibleLedgerSection
        title="Exchange History"
        open={sectionOpen.exchanges}
        onToggle={() => toggleSection('exchanges')}
        summary={
          <>
            <Chip size="small" variant="outlined" label={`${exchangeRows.length} exchanges`} sx={{ fontWeight: 800 }} />
            <Chip size="small" color="success" variant="outlined" label={`Collected Rs ${money(totalExchangePaid)}`} sx={{ fontWeight: 800 }} />
            <Chip size="small" color="secondary" variant="outlined" label={`Refunded Rs ${money(totalExchangeRefunded)}`} sx={{ fontWeight: 800 }} />
          </>
        }
      >
        <Box sx={receiptGridSx}>
          <table className="table customer-ledger-grid">
            <thead>
              <tr>
                <th>Exchange</th>
                <th className="date-col">Date</th>
                <th>Source Bill</th>
                <th>Sales Return</th>
                <th>New Bill</th>
                <th className="amount-col">Return Value</th>
                <th className="amount-col">Net Difference</th>
                <th className="mode-col">Mode</th>
                <th className="amount-col">Cash</th>
                <th className="amount-col">Online</th>
                <th className="amount-col">Credit</th>
                <th className="amount-col">Refund</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {exchangeRows.map((row) => {
                const net = Number(row.exchange_net_due || 0)
                const refund = Number(row.exchange_refund_cash || 0) + Number(row.exchange_refund_online || 0) + Number(row.exchange_refund_credit || 0)
                return (
                  <tr key={`exchange-${row.exchange_id}`}>
                    <td><Typography fontWeight={800}>Exchange #{row.exchange_id}</Typography></td>
                    <td className="date-col"><LedgerDateCell value={row.date_time} /></td>
                    <td>
                      {row.source_bill_id ? <Link component="button" underline="hover" onClick={() => openBillDetail(Number(row.source_bill_id))} sx={{ fontWeight: 800 }}>Bill #{row.source_bill_id}</Link> : '-'}
                    </td>
                    <td><Typography fontWeight={700}>Return #{row.return_id}</Typography></td>
                    <td>
                      {row.exchange_new_bill_id ? <Link component="button" underline="hover" onClick={() => openBillDetail(Number(row.exchange_new_bill_id))} sx={{ fontWeight: 800 }}>Bill #{row.exchange_new_bill_id}</Link> : '-'}
                    </td>
                    <td className="amount-col"><MoneyCell value={row.subtotal_return} strong /></td>
                    <td className="amount-col">
                      <Typography fontWeight={800} color={net > 0 ? 'error.main' : net < 0 ? 'success.main' : 'text.primary'}>
                        {net > 0 ? `Pay Rs ${money(net)}` : net < 0 ? `Refund Rs ${money(Math.abs(net))}` : 'Even'}
                      </Typography>
                    </td>
                    <td>{modeChip(row.exchange_payment_mode || 'cash')}</td>
                    <td className="amount-col"><MoneyCell value={row.exchange_payment_cash || 0} /></td>
                    <td className="amount-col"><MoneyCell value={row.exchange_payment_online || 0} /></td>
                    <td className="amount-col"><MoneyCell value={row.exchange_payment_credit || row.exchange_refund_credit || 0} /></td>
                    <td className="amount-col"><MoneyCell value={refund} /></td>
                    <td><IconButton aria-label={`Edit exchange ${row.exchange_id}`} onClick={() => navigate(`/exchange?edit=${row.exchange_id}`)}><EditIcon fontSize="small" /></IconButton></td>
                  </tr>
                )
              })}
              {exchangeRows.length === 0 ? (
                <tr><td colSpan={13}><Box p={2} color="text.secondary">{selectedParty ? 'No exchanges for this customer yet.' : 'Select a customer to view exchanges.'}</Box></td></tr>
              ) : null}
            </tbody>
          </table>
        </Box>
      </CollapsibleLedgerSection>

      <CollapsibleLedgerSection
        title="Sales Return History"
        open={sectionOpen.returns}
        onToggle={() => toggleSection('returns')}
        summary={
          <>
            <Chip size="small" variant="outlined" label={`${returnRows.length} returns`} sx={{ fontWeight: 800 }} />
            <Chip size="small" color="warning" variant="outlined" label={`Credit Rs ${money(totalReturnCredit)}`} sx={{ fontWeight: 800 }} />
            <Chip size="small" color="secondary" variant="outlined" label={`Refund Rs ${money(totalReturnRefund)}`} sx={{ fontWeight: 800 }} />
          </>
        }
      >
        <Box sx={receiptGridSx}>
          <table className="table customer-ledger-grid">
            <thead>
              <tr>
                <th className="expand-col"></th>
                <SortableHeader label="Sales Return" sortKey="return_id" sort={returnSort} onSort={(key) => setReturnSort((prev) => nextSort(prev, key))} className="receipt-col" />
                <SortableHeader label="Date" sortKey="date_time" sort={returnSort} onSort={(key) => setReturnSort((prev) => nextSort(prev, key))} className="date-col" />
                <SortableHeader label="Source Bill" sortKey="source_bill_id" sort={returnSort} onSort={(key) => setReturnSort((prev) => nextSort(prev, key))} className="bill-col" />
                <SortableHeader label="Mode" sortKey="refund_mode" sort={returnSort} onSort={(key) => setReturnSort((prev) => nextSort(prev, key))} className="mode-col" />
                <SortableHeader label="Credit" sortKey="credit_amount" sort={returnSort} onSort={(key) => setReturnSort((prev) => nextSort(prev, key))} className="amount-col" />
                <SortableHeader label="Cash Refund" sortKey="refund_cash" sort={returnSort} onSort={(key) => setReturnSort((prev) => nextSort(prev, key))} className="amount-col" />
                <SortableHeader label="Online Refund" sortKey="refund_online" sort={returnSort} onSort={(key) => setReturnSort((prev) => nextSort(prev, key))} className="amount-col" />
                <SortableHeader label="Sales Return Total" sortKey="settlement_total" sort={returnSort} onSort={(key) => setReturnSort((prev) => nextSort(prev, key))} className="amount-col" />
                <th className="allocation-col">Exchange</th>
                <th className="allocation-col">Notes</th>
              </tr>
            </thead>
            <tbody>
              {sortedReturnRows.map((row) => {
                const returnId = Number(row.return_id)
                const items = row.items || []
                const lineRefunds = allocatedLineRefunds(row)
                const isExpanded = Boolean(expandedReturns[returnId])
                return (
                  <Fragment key={row.return_id}>
                    <tr>
                      <td className="expand-col">
                        <IconButton
                          size="small"
                          onClick={() => setExpandedReturns((prev) => (prev[returnId] ? {} : { [returnId]: true }))}
                        >
                          {isExpanded ? <KeyboardArrowDownIcon fontSize="small" /> : <KeyboardArrowRightIcon fontSize="small" />}
                        </IconButton>
                      </td>
                      <td>
                        <Stack gap={0.25}>
                          <Typography fontWeight={800}>Sales Return #{row.return_id}</Typography>
                          <Typography variant="caption" color="text.secondary">
                            {items.length} item{items.length === 1 ? '' : 's'}
                          </Typography>
                        </Stack>
                      </td>
                      <td className="date-col">
                        <LedgerDateCell value={row.date_time} />
                      </td>
                      <td>
                        {row.source_bill_id ? (
                          <Link
                            component="button"
                            underline="hover"
                            onClick={() => openBillDetail(Number(row.source_bill_id))}
                            sx={{ fontWeight: 800 }}
                          >
                            Bill #{row.source_bill_id}
                          </Link>
                        ) : '-'}
                      </td>
                      <td>{modeChip(row.refund_mode)}</td>
                      <td className="amount-col"><MoneyCell value={row.credit_amount} strong={Number(row.credit_amount || 0) > 0} /></td>
                      <td className="amount-col"><MoneyCell value={row.refund_cash} /></td>
                      <td className="amount-col"><MoneyCell value={row.refund_online} /></td>
                      <td className="amount-col"><MoneyCell value={actualReturnSettlement(row)} strong /></td>
                      <td className="allocation-col">
                        {row.exchange_id ? (
                          <Typography variant="body2" className="clip-text">
                            Exchange #{row.exchange_id}
                            {row.exchange_new_bill_id ? ` / New Bill #${row.exchange_new_bill_id}` : ''}
                          </Typography>
                        ) : '-'}
                      </td>
                      <td className="allocation-col">
                        <Typography variant="body2" className="clip-text">{row.notes || '-'}</Typography>
                      </td>
                    </tr>
                    {isExpanded ? (
                      <tr className="detail-row">
                        <td colSpan={11}>
                          <Stack gap={1}>
                            <Stack direction={{ xs: 'column', sm: 'row' }} gap={1.5} flexWrap="wrap" useFlexGap>
                              <Typography variant="caption">Return value: <b>Rs {money(row.subtotal_return)}</b></Typography>
                              <Typography variant="caption">Credit: <b>Rs {money(row.credit_amount)}</b></Typography>
                              <Typography variant="caption">Refund: <b>Rs {money(Number(row.refund_cash || 0) + Number(row.refund_online || 0))}</b></Typography>
                              <Typography variant="caption">Notes: <b>{row.notes || '-'}</b></Typography>
                            </Stack>
                            <Box sx={{ overflowX: 'auto' }}>
                              <table className="table">
                                <thead>
                                  <tr>
                                    <th>Product</th>
                                    <th>Brand</th>
                                    <th className="amount-col">Qty</th>
                                    <th className="amount-col">MRP</th>
                                    <th className="amount-col">SP</th>
                                    <th className="amount-col">Return Value</th>
                                    <th className="amount-col">Line Refund</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {items.map((item, idx) => {
                                    const qty = Number(item.quantity || 0)
                                    const lineTotal = Number(item.line_total || 0)
                                    return <tr key={`${row.return_id}-${item.item_id}-${idx}`}>
                                      <td>{item.item_name || `Item #${item.item_id}`}</td>
                                      <td>{item.brand || '-'}</td>
                                      <td className="amount-col">{qty}</td>
                                      <td className="amount-col">{money(item.mrp)}</td>
                                      <td className="amount-col">{money(qty > 0 ? lineTotal / qty : 0)}</td>
                                      <td className="amount-col">{money(lineTotal)}</td>
                                      <td className="amount-col">{money(lineRefunds[idx])}</td>
                                    </tr>
                                  })}
                                  {items.length === 0 ? (
                                    <tr>
                                      <td colSpan={7}>
                                        <Box p={1} color="text.secondary">No item lines found for this return.</Box>
                                      </td>
                                    </tr>
                                  ) : null}
                                </tbody>
                              </table>
                            </Box>
                          </Stack>
                        </td>
                      </tr>
                    ) : null}
                  </Fragment>
                )
              })}
              {returnRows.length === 0 && (
                <tr>
                  <td colSpan={11}>
                    <Box p={2} color="text.secondary">
                      {selectedParty ? 'No returns recorded for this customer yet.' : 'Select a customer to view returns.'}
                    </Box>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </Box>
      </CollapsibleLedgerSection>

      <CollapsibleLedgerSection
        title="Receipt / Payment History"
        open={sectionOpen.receipts}
        onToggle={() => toggleSection('receipts')}
        summary={
          <>
            <Chip size="small" variant="outlined" label={`${activeReceiptHistory.length} receipts`} sx={{ fontWeight: 800 }} />
            {activeAdvanceReturns.length ? <Chip size="small" color="warning" variant="outlined" label={`${activeAdvanceReturns.length} returns · Rs ${money(-activeAdvanceReturns.reduce((sum,row)=>sum+row.total,0))}`} sx={{ fontWeight: 800 }} /> : null}
            <Chip size="small" color="success" variant="outlined" label={`Receipts Rs ${money(receiptHistoryTotal)}`} sx={{ fontWeight: 800 }} />
            {exchangeCreditAvailable > 0 ? <Chip size="small" color="warning" label={`Customer credit Rs ${money(exchangeCreditAvailable)}`} sx={{ fontWeight: 800 }} /> : null}
            <Chip size="small" color="info" variant="outlined" label={balanceIsLoading ? balanceStatus : `Unused advance Rs ${money(unusedAdvance)}`} sx={{ fontWeight: 800 }} />
          </>
        }
      >
        <Box sx={receiptGridSx}>
          <table className="table customer-ledger-grid">
            <thead>
              <tr>
                <th className="expand-col"></th>
                <SortableHeader label="Receipt / Payment" sortKey="receiptId" sort={receiptSort} onSort={(key) => setReceiptSort((prev) => nextSort(prev, key))} className="receipt-col" />
                <SortableHeader label="Date" sortKey="when" sort={receiptSort} onSort={(key) => setReceiptSort((prev) => nextSort(prev, key))} className="date-col" />
                <SortableHeader label="Mode" sortKey="mode" sort={receiptSort} onSort={(key) => setReceiptSort((prev) => nextSort(prev, key))} className="mode-col" />
                <SortableHeader label="Cash" sortKey="cash" sort={receiptSort} onSort={(key) => setReceiptSort((prev) => nextSort(prev, key))} className="amount-col" />
                <SortableHeader label="Online" sortKey="online" sort={receiptSort} onSort={(key) => setReceiptSort((prev) => nextSort(prev, key))} className="amount-col" />
                <SortableHeader label="Total" sortKey="total" sort={receiptSort} onSort={(key) => setReceiptSort((prev) => nextSort(prev, key))} className="amount-col" />
                <SortableHeader label="Applied" sortKey="adjusted" sort={receiptSort} onSort={(key) => setReceiptSort((prev) => nextSort(prev, key))} className="amount-col" />
                <SortableHeader label="Advance" sortKey="onAccount" sort={receiptSort} onSort={(key) => setReceiptSort((prev) => nextSort(prev, key))} className="amount-col" />
                <th className="receipt-allocation">Allocation</th>
                <th className="action-col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {sortedReceiptHistory.map((receipt) => {
                const isExpanded = Boolean(expandedReceipts[receipt.id])
                const whenParts = formatLedgerDateTime(receipt.when)
                const rowClass = receipt.isDeleted
                  ? 'receipt-deleted'
                  : Number(receipt.onAccount || 0) > 0
                    ? 'receipt-on-account'
                    : 'receipt-applied'
                return (
                  <Fragment key={receipt.id}>
                    <tr
                      id={`customer-transaction-${receipt.id}`}
                      className={rowClass}
                      style={{ opacity: receipt.isDeleted ? 0.68 : 1, backgroundColor: Number(params.get('payment_id') || params.get('receipt_id') || 0) === Number(receipt.receiptId) ? '#fff8e1' : undefined }}
                    >
                      <td className="expand-col">
                        <IconButton
                          size="small"
                          onClick={() => setExpandedReceipts((prev) => (prev[receipt.id] ? {} : { [receipt.id]: true }))}
                        >
                          {isExpanded ? <KeyboardArrowDownIcon fontSize="small" /> : <KeyboardArrowRightIcon fontSize="small" />}
                        </IconButton>
                      </td>
                      <td className="receipt-col">
                        <Stack direction="row" gap={0.75} alignItems="center" flexWrap="wrap" useFlexGap>
                          <Typography variant="body2" fontWeight={700} lineHeight={1.2}>{receipt.source} #{receipt.refundId ?? receipt.receiptId}</Typography>
                          {receipt.isDeleted ? <Chip size="small" color="error" variant="outlined" label={receipt.sourceType === 'advance_refund' ? 'Reversed' : 'Deleted'} /> : null}
                        </Stack>
                      </td>
                      <td className="date-col">
                        <Stack gap={0.1}>
                          <Typography variant="body2" fontWeight={700} lineHeight={1.15}>{whenParts.date}</Typography>
                          {whenParts.time ? (
                            <Typography variant="caption" color="text.secondary" lineHeight={1.1}>{whenParts.time}</Typography>
                          ) : null}
                        </Stack>
                      </td>
                      <td>
                        {modeChip(receipt.mode)}
                      </td>
                      <td className="amount-col"><MoneyCell value={receipt.cash} /></td>
                      <td className="amount-col"><MoneyCell value={receipt.online} /></td>
                      <td className="amount-col"><MoneyCell value={receipt.total} tone="total" strong /></td>
                      <td className="amount-col"><MoneyCell value={receipt.adjusted} tone="paid" /></td>
                      <td className="amount-col"><MoneyCell value={receipt.onAccount} tone={Number(receipt.onAccount || 0) > 0 ? 'total' : 'paid'} /></td>
                      <td className="allocation-col">
                        <Typography variant="body2" sx={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}>{renderBillRefs(receipt.allocation)}</Typography>
                      </td>
                      <td className="action-col">
                        <Stack gap={0.75} alignItems="stretch">
                          {receipt.sourceType === 'party_receipt' && !receipt.isDeleted && refundableForReceipt(receipt) > 0 ? (
                            <Button size="small" variant="contained" color="warning" onClick={() => openAdvanceReturn(receipt)} disabled={balanceIsLoading || refundAdvanceM.isPending}>
                              {receipt.mode === 'credit' ? 'Refund Credit' : `Return Rs ${money(refundableForReceipt(receipt))}`}
                            </Button>
                          ) : null}
                          <Button size="small" variant="outlined" onClick={(event)=>{setReceiptActionsAnchor(event.currentTarget);setReceiptActionsRow(receipt)}}>Actions</Button>
                        </Stack>
                      </td>
                    </tr>
                    {isExpanded ? (
                      <tr className="detail-row">
                        <td colSpan={11}>
                          <Stack gap={1}>
                            <Typography variant="body2" sx={{ whiteSpace: 'normal', wordBreak: 'break-word' }}>
                              <b>Allocation:</b> {renderBillRefs(receipt.allocation)}
                            </Typography>
                            {receipt.note ? (
                              <Typography variant="body2" color="text.secondary" sx={{ whiteSpace: 'normal', wordBreak: 'break-word' }}>
                                <b>Note:</b> {receipt.note}
                              </Typography>
                            ) : null}
                            <Stack direction={{ xs: 'column', sm: 'row' }} gap={1.5} flexWrap="wrap" useFlexGap>
                              <Typography variant="caption">Cash: <b>Rs {money(receipt.cash)}</b></Typography>
                              <Typography variant="caption">Online: <b>Rs {money(receipt.online)}</b></Typography>
                              <Typography variant="caption">Applied: <b>Rs {money(receipt.adjusted)}</b></Typography>
                              <Typography variant="caption">Advance: <b>Rs {money(receipt.onAccount)}</b></Typography>
                              {receipt.isDeleted ? (
                                <Typography variant="caption" color="error">
                                  Deleted at: <b>{receipt.deletedAt || '-'}</b>
                                </Typography>
                              ) : null}
                            </Stack>
                          </Stack>
                        </td>
                      </tr>
                    ) : null}
                  </Fragment>
                )
              })}
              {receiptHistory.length === 0 && (
                <tr>
                  <td colSpan={11}>
                    <Box p={2} color="text.secondary">
                      {selectedParty ? receiptStatus ?? 'No receipts recorded for this customer yet.' : 'Select a customer to view receipts.'}
                    </Box>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
          <Menu anchorEl={receiptActionsAnchor} open={Boolean(receiptActionsAnchor)} onClose={()=>{setReceiptActionsAnchor(null);setReceiptActionsRow(null)}}>
            <MenuItem disabled={!receiptActionsRow || receiptActionsRow.sourceType!=='party_receipt' || receiptActionsRow.isDeleted || receiptActionsRow.hasCrossCustomerAllocation || Boolean(receiptActionsRow.exchangeId || receiptActionsRow.salesReturnId)} onClick={()=>{const row=receiptActionsRow;setReceiptActionsAnchor(null);setReceiptActionsRow(null);if(row)openEditReceipt(row)}}>Edit Receipt</MenuItem>
            <MenuItem disabled={!receiptActionsRow || receiptActionsRow.isDeleted || Number(receiptActionsRow.onAccount||0)<=0} onClick={()=>{const row=receiptActionsRow;setReceiptActionsAnchor(null);setReceiptActionsRow(null);if(row)openApplyAdvance(row)}}>{receiptActionsRow?.mode === 'credit' ? 'Apply Credit to Bill' : 'Adjust Advance'}</MenuItem>
            <MenuItem disabled={!receiptActionsRow || receiptActionsRow.sourceType!=='party_receipt' || receiptActionsRow.isDeleted || refundableForReceipt(receiptActionsRow)<=0} onClick={()=>{const row=receiptActionsRow;setReceiptActionsAnchor(null);setReceiptActionsRow(null);if(row)openAdvanceReturn(row)}}>{receiptActionsRow?.mode === 'credit' ? 'Refund Credit' : 'Return Advance'}</MenuItem>
            {receiptActionsRow?.isDeleted && receiptActionsRow.sourceType === 'party_receipt' && !receiptActionsRow.exchangeId && !receiptActionsRow.salesReturnId ? <MenuItem onClick={()=>{const row=receiptActionsRow;setReceiptActionsAnchor(null);setReceiptActionsRow(null);if(row)setRecoverReceiptTarget(row)}}>Recover Receipt</MenuItem> : !receiptActionsRow?.isDeleted && !receiptActionsRow?.exchangeId && !receiptActionsRow?.salesReturnId ? <MenuItem sx={{color:'error.main'}} onClick={()=>{const row=receiptActionsRow;setReceiptActionsAnchor(null);setReceiptActionsRow(null);if(row)setDeleteTarget(row)}}>{receiptActionsRow?.sourceType === 'advance_refund' ? 'Reverse Advance Return' : 'Delete'}</MenuItem> : null}
          </Menu>
        </Box>
      </CollapsibleLedgerSection>

      <Dialog open={Boolean(refundTarget)} onClose={()=>!refundAdvanceM.isPending&&setRefundTarget(null)} fullWidth maxWidth="sm">
        <DialogTitle>{refundTarget?.all ? `Return All Advance · ${selectedParty?.name}` : refundTarget?.mode === 'credit' ? 'Refund Customer Credit' : 'Return Customer Advance'}</DialogTitle>
        <DialogContent dividers><Stack gap={2} sx={{pt:1}}>
          <Alert severity="info">Available {refundTarget?.mode === 'credit' ? 'customer credit' : 'refundable advance'}: Rs {money(refundAvailable)}. This accounts for the opening balance and outstanding bills.</Alert>
          <TextField select label="Pay from" value={refundBook} onChange={e=>{setRefundBook(e.target.value as 'CASH'|'BANK'|'SPLIT');setRefundCashAmount('')}}><MenuItem value="CASH">Cashbook</MenuItem><MenuItem value="BANK">Bankbook</MenuItem><MenuItem value="SPLIT">Split: Cashbook + Bankbook</MenuItem></TextField>
          {refundBook==='SPLIT'?<Stack direction={{xs:'column',sm:'row'}} gap={2}><TextField fullWidth label="Cash amount" type="number" value={refundCashAmount} onChange={e=>setRefundCashAmount(normalizeAmountInput(e.target.value))} inputProps={{min:0.01,max:Math.max(0,Number(refundAmount||0)-0.01),step:'0.01'}}/><TextField fullWidth label="Bank amount" value={money(Math.max(0,Number(refundAmount||0)-Number(refundCashAmount||0)))} InputProps={{readOnly:true}}/></Stack>:null}
          {refundBook!=='CASH'?<TextField select label="Bank mode" value={refundBankMode} onChange={e=>setRefundBankMode(e.target.value as any)}>{['UPI','NEFT','RTGS','IMPS'].map(v=><MenuItem key={v} value={v}>{v}</MenuItem>)}</TextField>:null}
          {refundTarget?.all && <Typography>One payout, applied to the oldest available advances first. Customer credits stay separate.</Typography>}
          <TextField label="Amount" type="number" InputProps={{readOnly: refundTarget?.all}} value={refundAmount} onChange={e=>setRefundAmount(normalizeAmountInput(e.target.value))} inputProps={{min:0.01,max:refundAvailable,step:'0.01'}} />
          <TextField label="Return date" type="date" value={refundDate} onChange={e=>setRefundDate(e.target.value)} InputLabelProps={{shrink:true}} />
          <TextField label="Note" value={refundNote} onChange={e=>setRefundNote(e.target.value)} multiline minRows={2} />
        </Stack></DialogContent>
        <DialogActions><Button onClick={()=>setRefundTarget(null)} disabled={refundAdvanceM.isPending}>Cancel</Button><Button variant="contained" color="warning" disabled={balanceIsLoading||refundAdvanceM.isPending||Number(refundAmount)<=0||Number(refundAmount)>refundAvailable||(refundBook==='SPLIT'&&(Number(refundCashAmount||0)<=0||Number(refundCashAmount||0)>=Number(refundAmount||0)))} onClick={()=>refundAdvanceM.mutate()}>{refundAdvanceM.isPending?'Saving…':refundTarget?.all ? 'Confirm Return All' : refundTarget?.mode === 'credit' ? 'Refund Credit' : 'Return Advance'}</Button></DialogActions>
      </Dialog>

      <Dialog
        open={receiptAdvanceConfirmOpen}
        onClose={() => !receiptM.isPending && setReceiptAdvanceConfirmOpen(false)}
        fullWidth
        maxWidth="sm"
      >
        <DialogTitle>Record Advance?</DialogTitle>
        <DialogContent dividers>
          <Stack gap={2}>
            <Alert severity="warning">
              Rs {money(adjustmentTotal)} will be applied against bills. The remaining Rs {money(onAccountAmount)} will be recorded as customer advance.
            </Alert>
            <Typography variant="body2" color="text.secondary">
              If you continue, the unapplied amount will be posted as customer advance / credit balance in this customer account. It can be adjusted against bills later from Adjust Advance.
            </Typography>
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setReceiptAdvanceConfirmOpen(false)} disabled={receiptM.isPending}>
            Correct Amount
          </Button>
          <Button
            variant="contained"
            color="warning"
            onClick={() => saveReceipt(true)}
            disabled={receiptM.isPending}
          >
            Save Rs {money(onAccountAmount)} as Advance
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog open={receiptOpen} onClose={() => setReceiptOpen(false)} fullWidth maxWidth="lg">
        <DialogTitle>Record Receipt</DialogTitle>
        <DialogContent dividers>
          <Stack gap={2}>
            <Stack direction={{ xs: 'column', md: 'row' }} gap={2}>
              <TextField
                label="Receipt Amount"
                type="number"
                value={receiptAmount}
                onChange={(e) => handleReceiptAmountChange(e.target.value)}
                helperText="Enter the full amount received, then allocate it across bills and pending loans."
                fullWidth
              />
              <TextField
                select
                label="Mode"
                value={mode}
                onChange={(e) => setReceiptMode(e.target.value as 'cash' | 'online' | 'split')}
                fullWidth
              >
                <MenuItem value="cash">Cash</MenuItem>
                <MenuItem value="online">Online</MenuItem>
                <MenuItem value="split">Split</MenuItem>
              </TextField>
              {mode === 'split' ? (
                <>
                  <TextField
                    label="Cash"
                    type="number"
                    value={cashAmount}
                    onChange={(e) => setSplitCash(e.target.value)}
                    fullWidth
                  />
                  <TextField
                    label="Online"
                    type="number"
                    value={onlineAmount}
                    onChange={(e) => setSplitOnline(e.target.value)}
                    fullWidth
                  />
                </>
              ) : null}
              <TextField label="Date" type="date" value={paymentDate} onChange={(e) => setPaymentDate(e.target.value)} InputLabelProps={{ shrink: true }} fullWidth />
            </Stack>
            <TextField label="Note" value={note} onChange={(e) => setNote(e.target.value)} multiline minRows={2} fullWidth />

            <Autocomplete
              options={(partiesQ.data || []).filter(p => p.id !== selectedParty?.id)}
              value={otherReceiptParty || null}
              filterOptions={filterCustomers}
              getOptionKey={party => party.id}
              getOptionLabel={party => [party.name, party.phone].filter(Boolean).join(' • ')}
              isOptionEqualToValue={(a, b) => a.id === b.id}
              onChange={(_, party) => {
                setOtherReceiptPartyId(String(party?.id || ''))
                setAdjustmentDrafts(Object.fromEntries(openBills.map(bill => [bill.bill_id, adjustmentDrafts[bill.bill_id] || '0'])))
              }}
              renderInput={input => <TextField {...input} label="Also adjust bills for" placeholder="Optional name or phone" />}
            />

            <Stack direction={{ xs: 'column', md: 'row' }} gap={1} justifyContent="space-between" alignItems={{ md: 'center' }}>
              <Typography variant="h6">Outstanding Bills</Typography>
              <Stack direction="row" gap={1}>
                <Button variant="outlined" onClick={fillAdjustmentsFromReceipt} disabled={receiptTotal <= loanAdjustmentTotal || receiptEntryBills.length === 0}>
                  Auto Fill Bills
                </Button>
                <Button variant="outlined" color="inherit" onClick={clearReceiptAdjustments} disabled={receiptEntryBills.length === 0 && openLoans.length === 0}>
                  Clear
                </Button>
              </Stack>
            </Stack>
            <Box sx={{ overflowX: 'auto' }}>
              <table className="table">
                <thead>
                  <tr>
                    <th>Bill</th>
                    <th>Customer</th>
                    <th>Outstanding</th>
                    <th>Remaining Receipt</th>
                    <th>Adjust Now</th>
                  </tr>
                </thead>
                <tbody>
                  {receiptEntryBills.map((bill) => {
                    const billId = Number(bill.bill_id)
                    const billDate = formatLedgerDateTime(bill.bill_date)
                    const usedElsewhere = Object.entries(adjustmentDrafts).reduce((sum, [id, value]) => {
                      return Number(id) === billId ? sum : sum + Number(value || 0)
                    }, loanAdjustmentTotal)
                    const remainingForThis = Math.max(0, receiptTotal - usedElsewhere)
                    return (
                    <tr key={bill.bill_id}>
                      <td style={{ textAlign: 'left', minWidth: 180 }}>
                        <Stack gap={0.25} alignItems="flex-start">
                          <Link
                            component="button"
                            underline="hover"
                            onClick={() => openBillDetail(Number(bill.bill_id))}
                            sx={{ p: 0, fontWeight: 800, textAlign: 'left' }}
                          >
                            Bill #{bill.bill_number || bill.bill_id}
                          </Link>
                          <Typography variant="caption" color="text.secondary">
                            {billDate.time ? `${billDate.date} | ${billDate.time}` : billDate.date}
                          </Typography>
                        </Stack>
                      </td>
                      <td style={{ textAlign: 'left', minWidth: 160 }}>{bill.customer_name || '-'}</td>
                      <td><Typography fontWeight={800}>Rs {money(bill.outstanding_amount)}</Typography></td>
                      <td>Rs {money(remainingForThis)}</td>
                      <td>
                        <TextField
                          type="number"
                          value={adjustmentDrafts[Number(bill.bill_id)] ?? '0'}
                          onChange={(e) => setDraft(Number(bill.bill_id), e.target.value)}
                          onFocus={() => fillBillAdjustmentOnFocus(bill)}
                          onBlur={(e) => clampBillAdjustment(bill, e.currentTarget.value)}
                          helperText="Focus to fill"
                          sx={{ width: 150 }}
                        />
                      </td>
                    </tr>
                    )
                  })}
                  {receiptEntryBills.length === 0 && (
                    <tr>
                      <td colSpan={5}>
                        <Box p={2} color="text.secondary">No open bills to adjust.</Box>
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </Box>

            <Divider />
            <Typography variant="h6">Loan repayment (optional)</Typography>
            <Typography variant="body2">Enter a loan amount only if the customer is repaying a loan. It posts separately to Customer Loan Accounts.</Typography>
            {loansQ.isError && <Alert severity="error" action={<Button onClick={() => void loansQ.refetch()}>Retry</Button>}>Could not load loans.</Alert>}
            <Box sx={{ overflowX: 'auto' }}>
              <table className="table">
                <thead>
                  <tr>
                    <th>Loan</th>
                    <th>Date</th>
                    <th>Original Amount</th>
                    <th>Outstanding</th>
                    <th>Remaining Receipt</th>
                    <th>Receive Now</th>
                  </tr>
                </thead>
                <tbody>
                  {openLoans.map((loan) => {
                    const key = `${loan.loan_book}:${loan.loan_entry_id}`
                    const usedElsewhere = adjustmentTotal + Object.entries(loanAdjustmentDrafts).reduce(
                      (sum, [otherKey, value]) => otherKey === key ? sum : sum + Number(value || 0),
                      0,
                    )
                    const remainingForThis = Math.max(0, receiptTotal - usedElsewhere)
                    return (
                      <tr key={key}>
                        <td style={{ textAlign: 'left', minWidth: 170 }}>
                          <Stack gap={0.25} alignItems="flex-start">
                            <Typography fontWeight={800}>Loan #{loan.loan_entry_id}</Typography>
                            <Typography variant="caption" color="text.secondary">{loan.loan_book} book{loan.note ? ` · ${loan.note}` : ''}</Typography>
                          </Stack>
                        </td>
                        <td>{String(loan.loan_date || '').slice(0, 10) || '-'}</td>
                        <td><Typography fontWeight={700}>Rs {money(loan.principal_amount)}</Typography></td>
                        <td><Typography fontWeight={800} color="error.main">Rs {money(loan.outstanding_amount)}</Typography></td>
                        <td>Rs {money(remainingForThis)}</td>
                        <td>
                          <TextField
                            type="number"
                            value={loanAdjustmentDrafts[key] ?? '0'}
                            onChange={(e) => setLoanAdjustmentDrafts((prev) => ({ ...prev, [key]: normalizeAmountInput(e.target.value) }))}
                            inputProps={{ min: 0, step: 0.01, 'aria-label': `Repay ${loan.loan_book} loan #${loan.loan_entry_id}` }}
                            onBlur={(e) => {
                              const value = Math.max(0, Math.min(Number(e.currentTarget.value || 0), Number(loan.outstanding_amount || 0), remainingForThis))
                              setLoanAdjustmentDrafts((prev) => ({ ...prev, [key]: money(value) }))
                            }}
                            helperText="Focus to fill"
                            sx={{ width: 150 }}
                          />
                        </td>
                      </tr>
                    )
                  })}
                  {openLoans.length === 0 && !loansQ.isError && (
                    <tr><td colSpan={6}><Box p={2} color="text.secondary">{loansQ.isFetching ? 'Loading loans…' : 'No pending loans for this customer.'}</Box></td></tr>
                  )}
                </tbody>
              </table>
            </Box>
          </Stack>
        </DialogContent>
        <DialogActions
          sx={{
            justifyContent: 'space-between',
            alignItems: { xs: 'stretch', md: 'center' },
            gap: 1.5,
            flexDirection: { xs: 'column', md: 'row' },
            bgcolor: '#f7faf8',
            borderTop: '1px solid',
            borderColor: 'divider',
            px: 2,
            py: 1.5,
          }}
        >
          <Stack direction={{ xs: 'column', sm: 'row' }} gap={1.5} flexWrap="wrap" useFlexGap>
            <Typography variant="body2">
              Receipt Total: <Box component="span" sx={{ fontWeight: 900, color: 'success.dark' }}>{money(receiptTotal)}</Box>
            </Typography>
            <Typography variant="body2">
              Applied to Bills: <Box component="span" sx={{ fontWeight: 900, color: 'warning.dark' }}>{money(adjustmentTotal)}</Box>
            </Typography>
            <Typography variant="body2">
              Applied to Loans: <Box component="span" sx={{ fontWeight: 900, color: 'warning.dark' }}>{money(loanAdjustmentTotal)}</Box>
            </Typography>
            <Typography variant="body2">
              Advance / On Account: <Box component="span" sx={{ fontWeight: 900, color: 'error.dark' }}>{money(onAccountAmount)}</Box>
            </Typography>
          </Stack>
          <Stack direction="row" gap={1} justifyContent="flex-end">
            <Button onClick={() => setReceiptOpen(false)}>Cancel</Button>
            <Button variant="contained" onClick={() => saveReceipt()} disabled={receiptM.isPending}>
              Save Receipt
            </Button>
          </Stack>
        </DialogActions>
      </Dialog>

      <Dialog open={advancePickerOpen} onClose={() => setAdvancePickerOpen(false)} fullWidth maxWidth="sm">
        <DialogTitle>{advancePickerKind === 'credit' ? 'Choose Customer Credit' : 'Choose Advance Receipt'}</DialogTitle>
        <DialogContent dividers>
          <Stack gap={1}>
            {pickerBalances.map((receipt) => (
              <Button
                key={receipt.id}
                variant="outlined"
                color="inherit"
                onClick={() => {
                  setAdvancePickerOpen(false)
                  openApplyAdvance(receipt, advanceTargetBillId)
                  setAdvanceTargetBillId(null)
                }}
                sx={{ justifyContent: 'space-between', textTransform: 'none' }}
              >
                <span>{receipt.mode === 'credit' ? receipt.source : `Receipt #${receipt.receiptId}`} | {String(receipt.when || '').slice(0, 10)}</span>
                <b>Available Rs {money(receipt.onAccount)}</b>
              </Button>
            ))}
            {pickerBalances.length === 0 ? (
              <Typography color="text.secondary">No unused {advancePickerKind === 'credit' ? 'customer credit' : 'advance'} is available.</Typography>
            ) : null}
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => {setAdvancePickerOpen(false);setAdvanceTargetBillId(null)}}>Cancel</Button>
        </DialogActions>
      </Dialog>

      <Dialog open={Boolean(applyTarget)} onClose={() => !applyReceiptM.isPending && setApplyTarget(null)} fullWidth maxWidth="lg">
        <DialogTitle>{applyTarget?.mode === 'credit' ? 'Apply Customer Credit to Bills' : 'Apply Advance to Bills'}</DialogTitle>
        <DialogContent dividers>
          <Stack gap={2}>
            <Stack direction={{ xs: 'column', md: 'row' }} gap={2} justifyContent="space-between">
              <Typography>
                Receipt #{applyTarget?.receiptId || '-'} available: <b>Rs {money(applyAvailable)}</b>
              </Typography>
              <TextField
                label="Apply Date"
                type="date"
                value={applyDate}
                onChange={(e) => setApplyDate(e.target.value)}
                InputLabelProps={{ shrink: true }}
                sx={{ minWidth: 180 }}
              />
            </Stack>
            <TextField
              label="Note"
              value={applyNote}
              onChange={(e) => setApplyNote(e.target.value)}
              multiline
              minRows={2}
              fullWidth
            />
            <Stack direction={{ xs: 'column', md: 'row' }} gap={1} justifyContent="space-between" alignItems={{ md: 'center' }}>
              <Typography variant="h6">Bill Adjustments</Typography>
              <Stack direction="row" gap={1}>
                <Button variant="outlined" onClick={fillApplyFromAdvance} disabled={applyAvailable <= 0 || openBillsForReceipt.length === 0}>
                  Auto Fill Bills
                </Button>
                <Button variant="outlined" color="inherit" onClick={clearApplyAdjustments} disabled={openBillsForReceipt.length === 0}>
                  Clear
                </Button>
              </Stack>
            </Stack>
            <Box sx={{ overflowX: 'auto' }}>
              <table className="table">
                <thead>
                  <tr>
                    <th>Bill</th>
                    <th>Outstanding</th>
                    <th>Remaining Advance</th>
                    <th>Apply Now</th>
                  </tr>
                </thead>
                <tbody>
                  {openBillsForReceipt.map((bill) => {
                    const billId = Number(bill.bill_id)
                    const billDate = formatLedgerDateTime(bill.bill_date)
                    const usedElsewhere = Object.entries(applyDrafts).reduce((sum, [id, value]) => {
                      return Number(id) === billId ? sum : sum + Number(value || 0)
                    }, 0)
                    const remainingForThis = Math.max(0, applyAvailable - usedElsewhere)
                    return (
                      <tr key={bill.bill_id}>
                        <td style={{ textAlign: 'left', minWidth: 180 }}>
                          <Stack gap={0.25} alignItems="flex-start">
                            <Link
                              component="button"
                              underline="hover"
                              onClick={() => openBillDetail(Number(bill.bill_id))}
                              sx={{ p: 0, fontWeight: 800, textAlign: 'left' }}
                            >
                              Bill #{bill.bill_number || bill.bill_id}
                            </Link>
                            <Typography variant="caption" color="text.secondary">
                              {billDate.time ? `${billDate.date} | ${billDate.time}` : billDate.date}
                            </Typography>
                          </Stack>
                        </td>
                        <td><Typography fontWeight={800}>Rs {money(bill.outstanding_amount)}</Typography></td>
                        <td>Rs {money(remainingForThis)}</td>
                        <td>
                          <TextField
                            type="number"
                            value={applyDrafts[Number(bill.bill_id)] ?? '0'}
                            onChange={(e) => setApplyDraft(Number(bill.bill_id), e.target.value)}
                            onFocus={() => fillApplyAdjustmentOnFocus(bill)}
                            onBlur={(e) => clampApplyAdjustment(bill, e.currentTarget.value)}
                            helperText="Focus to fill"
                            sx={{ width: 150 }}
                          />
                        </td>
                      </tr>
                    )
                  })}
                  {openBillsForReceipt.length === 0 && (
                    <tr>
                      <td colSpan={4}>
                        <Box p={2} color="text.secondary">No open bills to adjust.</Box>
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </Box>
            <Stack direction={{ xs: 'column', md: 'row' }} gap={3}>
              <Typography>Available Advance: {money(applyAvailable)}</Typography>
              <Typography>Applied to Bills: {money(applyAdjustmentTotal)}</Typography>
              <Typography fontWeight={700}>Remaining Advance: {money(applyRemaining)}</Typography>
            </Stack>
            {applyReceiptM.isError ? (
              <Typography color="error">{(applyReceiptM.error as any)?.response?.data?.detail || (applyReceiptM.error as any)?.message || 'Apply failed'}</Typography>
            ) : null}
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setApplyTarget(null)} disabled={applyReceiptM.isPending}>Cancel</Button>
          <Button
            variant="contained"
            onClick={saveApplyAdvance}
            disabled={applyReceiptM.isPending}
          >
            {applyTarget?.mode === 'credit' ? 'Apply Credit' : 'Apply Advance'}
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog open={Boolean(editReceiptTarget)} onClose={() => !editReceiptM.isPending && setEditReceiptTarget(null)} fullWidth maxWidth="sm">
        <DialogTitle>Edit Receipt #{editReceiptTarget?.receiptId || ''}</DialogTitle>
        <DialogContent dividers>
          <Stack gap={2}>
            <Stack direction={{ xs: 'column', md: 'row' }} gap={2}>
              <TextField
                label="Receipt Amount"
                type="number"
                value={editReceiptAmount}
                onChange={(e) => handleEditReceiptAmountChange(e.target.value)}
                helperText={`Already applied: Rs ${money(editReceiptApplied)}`}
                fullWidth
              />
              <TextField
                select
                label="Mode"
                value={editReceiptMode}
                onChange={(e) => setEditReceiptModeValue(e.target.value as 'cash' | 'online' | 'split')}
                fullWidth
              >
                <MenuItem value="cash">Cash</MenuItem>
                <MenuItem value="online">Online</MenuItem>
                <MenuItem value="split">Split</MenuItem>
              </TextField>
              <TextField
                label="Date"
                type="date"
                value={editReceiptDate}
                onChange={(e) => setEditReceiptDate(e.target.value)}
                InputLabelProps={{ shrink: true }}
                fullWidth
              />
            </Stack>
            {editReceiptMode === 'split' ? (
              <Stack direction={{ xs: 'column', md: 'row' }} gap={2}>
                <TextField
                  label="Cash"
                  type="number"
                  value={editReceiptCash}
                  onChange={(e) => setEditSplitCash(e.target.value)}
                  fullWidth
                />
                <TextField
                  label="Online"
                  type="number"
                  value={editReceiptOnline}
                  onChange={(e) => setEditSplitOnline(e.target.value)}
                  fullWidth
                />
              </Stack>
            ) : null}
            <TextField
              label="Note"
              value={editReceiptNote}
              onChange={(e) => setEditReceiptNote(e.target.value)}
              multiline
              minRows={2}
              fullWidth
            />
            <Paper variant="outlined" sx={{ p: 1.5 }}>
              <Typography fontWeight={800} mb={1}>Amounts Adjusted Against Bills</Typography>
              {editReceiptAllocations.length > 0 ? (
                <Stack gap={0.75}>
                  {editReceiptAllocations.map((line) => (
                    <Stack key={line.id} direction="row" justifyContent="space-between" gap={2}>
                      <Link component="button" underline="hover" onClick={() => openBillDetail(Number(line.bill_id))} sx={{ fontWeight: 700 }}>
                        Bill #{line.bill_id}
                      </Link>
                      <TextField size="small" type="number" value={editAdjustmentDrafts[Number(line.bill_id)] ?? '0'} onChange={(event)=>setEditAdjustmentDrafts(prev=>({...prev,[Number(line.bill_id)]:normalizeAmountInput(event.target.value)}))} inputProps={{min:0,step:0.01}} sx={{width:150}} />
                    </Stack>
                  ))}
                  {openBillsForReceipt.filter((bill) => !editReceiptAllocations.some((line) => Number(line.bill_id) === Number(bill.bill_id))).map((bill) => (
                    <Stack key={`open-${bill.bill_id}`} direction="row" justifyContent="space-between" alignItems="center" gap={2}>
                      <Link component="button" underline="hover" onClick={() => openBillDetail(Number(bill.bill_id))} sx={{ fontWeight: 700 }}>
                        Bill #{bill.bill_number || bill.bill_id} · Pending Rs {money(bill.outstanding_amount)}
                      </Link>
                      <TextField size="small" type="number" value={editAdjustmentDrafts[Number(bill.bill_id)] ?? '0'} onChange={(event)=>setEditAdjustmentDrafts(prev=>({...prev,[Number(bill.bill_id)]:normalizeAmountInput(event.target.value)}))} inputProps={{min:0,max:bill.outstanding_amount,step:0.01}} sx={{width:150}} />
                    </Stack>
                  ))}
                  <Divider />
                  <Stack direction="row" justifyContent="space-between" gap={2}>
                    <Typography fontWeight={800}>Total Applied</Typography>
                    <Typography fontWeight={900}>Rs {money(editReceiptApplied)}</Typography>
                  </Stack>
                </Stack>
              ) : (
                <Typography variant="body2" color="text.secondary">No amount from this receipt is currently adjusted against a bill.</Typography>
              )}
            </Paper>
            <Stack direction={{ xs: 'column', md: 'row' }} gap={2}>
              <Typography>Receipt Total: {money(editReceiptTotal)}</Typography>
              <Typography>Applied to Bills: {money(editReceiptApplied)}</Typography>
              <Typography fontWeight={700}>Advance / On Account: {money(editReceiptAdvance)}</Typography>
            </Stack>
            {editReceiptM.isError ? (
              <Typography color="error">{(editReceiptM.error as any)?.response?.data?.detail || (editReceiptM.error as any)?.message || 'Update failed'}</Typography>
            ) : null}
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setEditReceiptTarget(null)} disabled={editReceiptM.isPending}>Cancel</Button>
          <Button
            variant="contained"
            onClick={saveEditReceipt}
            disabled={editReceiptM.isPending}
          >
            Save Changes
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog open={Boolean(recoverReceiptTarget)} onClose={() => !recoverReceiptM.isPending && setRecoverReceiptTarget(null)} fullWidth maxWidth="xs">
        <DialogTitle>Recover Receipt</DialogTitle>
        <DialogContent dividers>
          <Stack gap={1}>
            <Typography>
              Customer receipt #{recoverReceiptTarget?.receiptId} for Rs {money(Number(recoverReceiptTarget?.total || 0))}
            </Typography>
            <Typography variant="body2" color="text.secondary">
              Linked bill balances and statuses will be recalculated from the recovered receipt.
            </Typography>
            {recoverReceiptM.isError ? (
              <Typography color="error">{(recoverReceiptM.error as any)?.response?.data?.detail || (recoverReceiptM.error as any)?.message || 'Recover failed'}</Typography>
            ) : null}
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setRecoverReceiptTarget(null)} disabled={recoverReceiptM.isPending}>Cancel</Button>
          <Button
            color="success"
            variant="contained"
            onClick={saveRecoverReceipt}
            disabled={!recoverReceiptTarget || !selectedParty || recoverReceiptM.isPending}
          >
            Recover
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog open={Boolean(deleteTarget)} onClose={() => !deleteReceiptM.isPending && setDeleteTarget(null)} fullWidth maxWidth="xs">
        <DialogTitle>
          {deleteTarget?.sourceType === 'advance_refund'
            ? 'Reverse Advance Return'
            : deleteTarget?.sourceType === 'party_receipt' && Number(deleteTarget?.adjusted || 0) <= 0 && Number(deleteTarget?.onAccount || 0) > 0
            ? 'Delete Advance Payment'
            : deleteTarget?.sourceType === 'party_receipt'
              ? 'Delete Receipt'
              : 'Delete Bill Payment'}
        </DialogTitle>
        <DialogContent dividers>
          <Stack gap={1}>
            <Typography>
              {deleteTarget?.source || 'Receipt'} #{deleteTarget?.refundId || deleteTarget?.receiptId} for Rs {money(Math.abs(Number(deleteTarget?.total || 0)))}
            </Typography>
            <Typography variant="body2" color="text.secondary">
              {deleteTarget?.sourceType === 'advance_refund'
                ? 'This reverses the advance return, restores the customer advance, removes the linked Cashbook/Bankbook withdrawal, and reverses its accounting voucher.'
                : deleteTarget?.sourceType === 'party_receipt' && Number(deleteTarget?.adjusted || 0) <= 0 && Number(deleteTarget?.onAccount || 0) > 0
                ? 'This removes the unused advance from the customer ledger and cash/bank receipt history.'
                : deleteTarget?.sourceType === 'party_receipt'
                  ? 'This deletes the full receipt. Any bill allocations from this receipt will be reversed, and bill balances/statuses will be recalculated.'
                  : 'This deletes the direct bill payment, and the bill balance/status will be recalculated.'}
            </Typography>
            {deleteReceiptM.isError ? (
              <Typography color="error">{(deleteReceiptM.error as any)?.response?.data?.detail || (deleteReceiptM.error as any)?.message || 'Delete failed'}</Typography>
            ) : null}
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDeleteTarget(null)} disabled={deleteReceiptM.isPending}>Cancel</Button>
          <Button
            color="error"
            variant="contained"
            onClick={() => deleteTarget && deleteReceiptM.mutate(deleteTarget)}
            disabled={!deleteTarget || deleteReceiptM.isPending}
          >
            {deleteTarget?.sourceType === 'advance_refund' ? 'Reverse Return' : 'Delete'}
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog open={billOpen} onClose={() => setBillOpen(false)} fullWidth maxWidth="md">
        <DialogTitle sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          Bill Details {billDetail?.id ? `#${billDetail.bill_number || billDetail.id}` : ''}
          <IconButton onClick={() => setBillOpen(false)} size="small">
            <CloseIcon />
          </IconButton>
        </DialogTitle>
        <DialogContent dividers>
          {billLoading ? (
            <Typography color="text.secondary">Loading…</Typography>
          ) : !billDetail ? (
            <Typography color="error">Failed to load bill details.</Typography>
          ) : (
            <Stack gap={2}>
              <Stack direction={{ xs: 'column', md: 'row' }} justifyContent="space-between" gap={1}>
                <Typography variant="subtitle1">
                  Bill Number: <b>{billDetail.bill_number || billDetail.id}</b>
                </Typography>
                <Typography variant="subtitle1">
                  Date/Time: <b>{billDetail.date_time || billDetail.created_at || '-'}</b>
                </Typography>
              </Stack>

              <Divider />

              <Box sx={{ overflowX: 'auto' }}>
                <table className="table">
                  <thead>
                    <tr>
                      <th style={{ minWidth: 220 }}>Item</th>
                      <th style={{ width: 100 }}>Expiry</th>
                      <th style={{ width: 60 }}>Qty</th>
                      <th style={{ width: 80 }}>MRP</th>
                      <th style={{ width: 80 }}>SP</th>
                      <th style={{ width: 100 }}>Line Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(billDetail.items || []).map((it: any, idx: number) => {
                      const qty = Number(it.quantity || 0)
                      const lineTotal = Number(it.line_total || 0)
                      return <tr key={idx}>
                        <td>
                          <Stack gap={0.25}>
                            <Typography variant="body2">
                              {it.item_name || it.name || it.item?.name || `#${it.item_id}`}
                            </Typography>
                            <Typography variant="caption" color="text.secondary">
                              {[String(it.category_name || '').trim() ? `Category: ${String(it.category_name).trim()}` : '', `Brand: ${String(it.brand || '').trim() || '-'}`].filter(Boolean).join(' · ')}
                            </Typography>
                          </Stack>
                        </td>
                        <td>{String(it.expiry_date || '-').slice(0, 10)}</td>
                        <td>{qty}</td>
                        <td>{money(it.mrp)}</td>
                        <td>{money(qty > 0 ? lineTotal / qty : 0)}</td>
                        <td>{money(lineTotal)}</td>
                      </tr>
                    })}
                    {(billDetail.items || []).length === 0 ? (
                      <tr>
                        <td colSpan={6}>
                          <Box p={2} color="text.secondary">
                            No items.
                          </Box>
                        </td>
                      </tr>
                    ) : null}
                  </tbody>
                </table>
              </Box>

              <Stack gap={0.5} sx={{ ml: 'auto', maxWidth: 420 }}>
                <Typography>
                  Total: <b>{money(billDetail.total_amount || 0)}</b>
                </Typography>
                <Typography>
                  Payment Mode: <b>{billDetail.payment_mode || '-'}</b>
                </Typography>
                <Typography>
                  Payment Status: <b>{billDetail.payment_status || '-'}</b>
                </Typography>
                <Typography>
                  Paid Amount: <b>{money(billDetail.paid_amount || 0)}</b>
                </Typography>
                <Typography>
                  Write-off Amount: <b>{money(billDetail.writeoff_amount || 0)}</b>
                </Typography>
                <Typography>
                  Pending Amount:{' '}
                  <b>{money(Math.max(0, Number(billDetail.total_amount || 0) - Number(billDetail.paid_amount || 0) - Number(billDetail.writeoff_amount || 0)))}</b>
                </Typography>
                {billDetail.notes ? (
                  <Typography sx={{ mt: 1 }}>
                    Notes: <i>{billDetail.notes}</i>
                  </Typography>
                ) : null}
                {!billDetail.is_deleted ? (
                  <Box sx={{ pt: 1 }}>
                    <Button size="small" variant="outlined" startIcon={<EditIcon />} onClick={() => openBillEditor(billDetail?.id)}>
                      Edit Bill
                    </Button>
                  </Box>
                ) : null}
              </Stack>

              <Divider />
              <BillPaymentsPanel
                bill={billDetail}
                onBillUpdated={async (updatedBill) => {
                  setBillDetail(updatedBill)
                  refreshLedgerQueries()
                }}
              />
            </Stack>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={customerEditOpen} onClose={() => !updateCustomerM.isPending && setCustomerEditOpen(false)} fullWidth maxWidth="sm">
        <DialogTitle>Edit Customer</DialogTitle>
        <DialogContent dividers>
          <Stack gap={2} mt={1}>
            <TextField
              label="Name"
              value={customerEditName}
              onChange={(event) => setCustomerEditName(event.target.value)}
              required
              fullWidth
            />
            <TextField
              label="Phone (optional)"
              value={customerEditPhone}
              onChange={(event) => setCustomerEditPhone(event.target.value.replace(/\D/g, '').slice(0, 10))}
              inputProps={{ maxLength: 10, inputMode: 'numeric' }}
              fullWidth
            />
            <TextField
              label="Address (optional)"
              value={customerEditAddress}
              onChange={(event) => setCustomerEditAddress(event.target.value)}
              fullWidth
            />
            <TextField
              label="Opening Balance"
              type="number"
              value={customerEditOpening}
              onChange={(event) => setCustomerEditOpening(event.target.value)}
              inputProps={{ step: '0.01' }}
              helperText="Positive = customer owed us (DR). Negative = customer advance / we owed them (CR)."
              fullWidth
            />
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setCustomerEditOpen(false)} disabled={updateCustomerM.isPending}>Cancel</Button>
          <Button variant="contained" onClick={() => updateCustomerM.mutate()} disabled={updateCustomerM.isPending}>
            {updateCustomerM.isPending ? 'Saving...' : 'Save Customer'}
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog open={!!writeoffBill} onClose={()=>!writeoffM.isPending&&setWriteoffBill(null)} fullWidth maxWidth="xs">
        <DialogTitle>Write off Open Bill</DialogTitle>
        <DialogContent><Stack spacing={2} sx={{mt:1}}><Alert severity="warning">Bill #{writeoffBill?.bill_id} has Rs {money(writeoffBill?.outstanding_amount)} pending.</Alert><TextField autoFocus label="Write-off amount" type="number" value={writeoffAmount} onChange={e=>setWriteoffAmount(e.target.value)} inputProps={{min:0.01,max:writeoffBill?.outstanding_amount,step:0.01}} /></Stack></DialogContent>
        <DialogActions><Button onClick={()=>setWriteoffBill(null)}>Cancel</Button><Button variant="contained" color="warning" disabled={writeoffM.isPending||Number(writeoffAmount)<=0||Number(writeoffAmount)>Number(writeoffBill?.outstanding_amount)} onClick={()=>writeoffM.mutate()}>Confirm Write-off</Button></DialogActions>
      </Dialog>

    </Stack>
    )
  }

  function statusChip(status: string) {
    const normalized = String(status || 'UNPAID').toUpperCase()
    const sx =
      normalized === 'PAID'
        ? { bgcolor: 'success.main', color: '#fff' }
        : normalized === 'PARTIAL'
          ? { bgcolor: 'warning.main', color: '#fff' }
          : { bgcolor: 'error.main', color: '#fff' }
    return <Chip size="small" label={normalized} sx={{ ...sx, fontWeight: 800 }} />
  }

  function modeChip(receiptMode: string) {
    const normalized = String(receiptMode || '').toUpperCase()
    const color = normalized === 'CASH' ? 'success' : normalized === 'ONLINE' ? 'primary' : 'secondary'
    return <Chip size="small" color={color as any} variant="outlined" label={normalized.replaceAll('_', ' ') || '-'} sx={{ fontWeight: 800 }} />
  }
