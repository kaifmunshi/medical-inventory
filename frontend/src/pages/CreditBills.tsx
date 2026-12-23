// F:\medical-inventory\frontend\src\pages\CreditBills.tsx
import { Fragment, useMemo, useState, type MouseEvent } from 'react'
import {
  Box,
  Button,
  Chip,
  Dialog,
  DialogContent,
  DialogTitle,
  Divider,
  IconButton,
  Link,
  Menu,
  MenuItem,
  Paper,
  Stack,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material'
import CloseIcon from '@mui/icons-material/Close'
import EditOutlinedIcon from '@mui/icons-material/EditOutlined'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  editBillPayment,
  getBill,
  listAllBills,
  receivePayment,
  listBillPayments,
} from '../services/billing'
import { fetchCustomers } from '../services/customers'
import { applyPartyReceipt, fetchParties, fetchPartyReceipts } from '../services/parties'
import { getExchangeByReturn, listExchangeRecords } from '../services/returns'
import { todayRange } from '../lib/date'
import { fetchFinancialYears } from '../services/settings'
import type { FinancialYear, Party, PartyReceipt } from '../lib/types'

function itemsPreview(items: any[], max = 6) {
  const names = (items || []).map(
    (it: any) => it.item_name || it.name || it.item?.name || `#${it.item_id}`
  )
  if (names.length <= max) return names.join(', ') || '—'
  const head = names.slice(0, max).join(', ')
  return `${head} +${names.length - max} more`
}

function money(n: number | string | undefined | null) {
  const v = Number(n || 0)
  return v.toFixed(2)
}

function round2(n: number) {
  return Math.round(n * 100) / 100
}

function creditDateTimeParts(value: unknown) {
  const raw = String(value || '').trim()
  if (!raw) return { date: '—', time: '' }
  const normalized = raw.replace(' ', 'T')
  const [date, rawTime = ''] = normalized.split('T')
  return {
    date,
    time: rawTime.slice(0, 5),
  }
}

function computeBillProration(bill: any) {
  const items = (bill?.items || []) as any[]
  const sub = items.reduce((s: number, it: any) => s + Number(it.mrp) * Number(it.quantity), 0)

  const discPct = Number(bill?.discount_percent || 0)
  const taxPct = Number(bill?.tax_percent || 0)

  const discAmt = (sub * discPct) / 100
  const afterDisc = sub - discAmt
  const taxAmt = (afterDisc * taxPct) / 100
  const computedTotal = afterDisc + taxAmt

  const finalTotal =
    bill?.total_amount !== undefined && bill?.total_amount !== null
      ? Number(bill.total_amount)
      : computedTotal

  const factor = computedTotal > 0 ? finalTotal / computedTotal : 1
  return { discPct, taxPct, computedTotal, finalTotal, factor }
}

function chargedLine(bill: any, item: any) {
  if (item?.line_total !== undefined && item?.line_total !== null) return round2(Number(item.line_total || 0))
  const { factor } = computeBillProration(bill)
  return round2(Number(item?.mrp || 0) * Number(item?.quantity || 0) * factor)
}

function lineDiscountPercent(mrp: number, sp: number) {
  if (Number(mrp) <= 0) return 0
  const pct = ((Number(mrp) - Number(sp)) / Number(mrp)) * 100
  return round2(Math.min(100, Math.max(0, pct)))
}

function isPaidStatus(s: any) {
  return String(s || '').toUpperCase() === 'PAID'
}

function extractCustomerMeta(notes: any) {
  const raw = String(notes || '').trim()
  const lines = raw.split(/\r?\n/)
  const first = String(lines[0] || '').trim()
  if (!first.toLowerCase().startsWith('customer:')) {
    return {
      key: '__walk_in__',
      label: 'Walk-in / Unmapped',
      name: '',
      notePreview: raw,
    }
  }
  const payload = first.slice(first.indexOf(':') + 1).trim()
  const parts = payload
    .split('|')
    .map((part) => part.trim())
    .filter(Boolean)
  const name = String(parts[0] || '').trim()
  const label = parts.join(' • ') || 'Customer'
  const freeNotes = lines.slice(1).join('\n').trim()
  return {
    key: name ? name.toLowerCase() : label.toLowerCase(),
    label,
    name,
    notePreview: freeNotes || label,
  }
}

function normalizedName(value: unknown) {
  return String(value || '').trim().replace(/\s+/g, ' ').toLowerCase()
}

function previousFinancialYear(years: FinancialYear[], activeYear: FinancialYear | null) {
  if (!activeYear) return null
  return (
    [...years]
      .filter((year) => year.end_date < activeYear.start_date)
      .sort((a, b) => b.start_date.localeCompare(a.start_date))[0] || null
  )
}

const CREDIT_BILLS_CACHE_OPTIONS = {
  staleTime: 0,
  gcTime: 30 * 60 * 1000,
  refetchOnMount: 'always',
  refetchOnWindowFocus: true,
} as const

// ✅ small colored status chip
function StatusChip({ status }: { status: any }) {
  const s = String(status || '').toUpperCase()

  const sx =
    s === 'WRITTEN OFF'
      ? { bgcolor: 'warning.dark', color: '#fff' }
      : s === 'PAID'
      ? { bgcolor: 'success.main', color: '#fff' }
      : s === 'PARTIAL'
        ? { bgcolor: 'warning.main', color: '#fff' }
        : s === 'UNPAID'
          ? { bgcolor: 'error.main', color: '#fff' }
          : { bgcolor: 'grey.300', color: 'text.primary' }

  return <Chip size="small" label={s || '-'} sx={sx} />
}

export default function CreditBills() {
  const { from: todayFrom, to: todayTo } = todayRange()
  const queryClient = useQueryClient()

  // ✅ UI inputs (user changes freely)
  const [uiFrom, setUiFrom] = useState(todayFrom)
  const [uiTo, setUiTo] = useState(todayTo)

  // ✅ Applied date range (sent to API). null => ALL bills
  const [appliedFrom, setAppliedFrom] = useState<string | null>(null)
  const [appliedTo, setAppliedTo] = useState<string | null>(null)

  const [q, setQ] = useState('')

  // Bill detail dialog
  const [openDetailDlg, setOpenDetailDlg] = useState(false)
  const [detail, setDetail] = useState<any | null>(null)
  const [detailPayments, setDetailPayments] = useState<any[]>([])
  const [detailLoadingPayments, setDetailLoadingPayments] = useState(false)
  const [openExchangeDlg, setOpenExchangeDlg] = useState(false)
  const [exchangeDetail, setExchangeDetail] = useState<any | null>(null)
  const [editPaymentRow, setEditPaymentRow] = useState<any | null>(null)

  // Receive payment dialog
  const [openPayDlg, setOpenPayDlg] = useState(false)
  const [payBill, setPayBill] = useState<any | null>(null)
  const [payEntryType, setPayEntryType] = useState<'payment' | 'writeoff'>('payment')
  const [payMode, setPayMode] = useState<'cash' | 'online' | 'split'>('cash')
  const [cash, setCash] = useState<number | ''>('')
  const [online, setOnline] = useState<number | ''>('')
  const [writeoffAmount, setWriteoffAmount] = useState<number | ''>('')
  const [note, setNote] = useState('')
  const [paymentDate, setPaymentDate] = useState(todayFrom)
  const [advanceBill, setAdvanceBill] = useState<any | null>(null)
  const [advanceReceiptId, setAdvanceReceiptId] = useState('')
  const [advanceAmount, setAdvanceAmount] = useState<number | ''>('')
  const [advanceDate, setAdvanceDate] = useState(todayFrom)
  const [advanceNote, setAdvanceNote] = useState('')
  const [rowActionsAnchor, setRowActionsAnchor] = useState<HTMLElement | null>(null)
  const [rowActionsBill, setRowActionsBill] = useState<any | null>(null)
  const payPending = useMemo(
    () =>
      round2(
        Math.max(
          0,
          Number(payBill?.total_amount || 0) - Number(payBill?.paid_amount || 0) - Number(payBill?.writeoff_amount || 0),
        ),
      ),
    [payBill]
  )

  function invalidatePaymentConsumers() {
    queryClient.invalidateQueries({ queryKey: ['customer-ledger'] })
    queryClient.invalidateQueries({ queryKey: ['customer-open-bills'] })
    queryClient.invalidateQueries({ queryKey: ['customer-receipts'] })
    queryClient.invalidateQueries({ queryKey: ['customer-receipt-adjustments'] })
    queryClient.invalidateQueries({ queryKey: ['customer-ledger-bill-payments'] })
    queryClient.invalidateQueries({ queryKey: ['bill-payments-panel'] })
    queryClient.invalidateQueries({ queryKey: ['cashbook-payments-day'] })
    queryClient.invalidateQueries({ queryKey: ['cashbook-all-payments'] })
    queryClient.invalidateQueries({ queryKey: ['cashbook-day'] })
    queryClient.invalidateQueries({ queryKey: ['cashbook-all-entries'] })
    queryClient.invalidateQueries({ queryKey: ['cashbook-daily-summary'] })
    queryClient.invalidateQueries({ queryKey: ['bankbook-payments-day'] })
    queryClient.invalidateQueries({ queryKey: ['bankbook-all-payments'] })
    queryClient.invalidateQueries({ queryKey: ['bankbook-day'] })
    queryClient.invalidateQueries({ queryKey: ['bankbook-all-entries'] })
    queryClient.invalidateQueries({ queryKey: ['bankbook-daily-summary'] })
    queryClient.invalidateQueries({ queryKey: ['dash-credit-pending-total'] })
    queryClient.invalidateQueries({ queryKey: ['rpt-sales'] })
  }

  function openRowActions(event: MouseEvent<HTMLElement>, row: any) {
    event.stopPropagation()
    setRowActionsAnchor(event.currentTarget)
    setRowActionsBill(row)
  }

  function closeRowActions() {
    setRowActionsAnchor(null)
    setRowActionsBill(null)
  }

  const qBills = useQuery({
    queryKey: ['credit-bills', appliedFrom, appliedTo],
    // date range applies only when user clicks a range button.
    queryFn: () =>
      listAllBills({
        from_date: appliedFrom || undefined,
        to_date: appliedTo || undefined,
      }),
    ...CREDIT_BILLS_CACHE_OPTIONS,
  })
  const yearsQ = useQuery({
    queryKey: ['credit-bills-financial-years'],
    queryFn: fetchFinancialYears,
    ...CREDIT_BILLS_CACHE_OPTIONS,
  })
  const customersQ = useQuery({
    queryKey: ['credit-bills-customers'],
    queryFn: () => fetchCustomers({ limit: 1000 }),
    ...CREDIT_BILLS_CACHE_OPTIONS,
  })
  const debtorPartiesQ = useQuery({
    queryKey: ['credit-bills-debtor-parties'],
    queryFn: () => fetchParties({ party_group: 'SUNDRY_DEBTOR', is_active: true }),
    ...CREDIT_BILLS_CACHE_OPTIONS,
  })
  const activeYear = useMemo(() => (yearsQ.data || []).find((year) => year.is_active) || null, [yearsQ.data])
  const prevYear = useMemo(() => previousFinancialYear(yearsQ.data || [], activeYear), [activeYear, yearsQ.data])
  const customerById = useMemo(() => {
    const map = new Map<number, any>()
    for (const customer of customersQ.data || []) {
      map.set(Number(customer.id), customer)
    }
    return map
  }, [customersQ.data])
  const debtorPartyById = useMemo(() => {
    const map = new Map<number, Party>()
    for (const party of debtorPartiesQ.data || []) map.set(Number(party.id), party)
    return map
  }, [debtorPartiesQ.data])
  const debtorPartyByLegacyCustomerId = useMemo(() => {
    const map = new Map<number, Party>()
    for (const party of debtorPartiesQ.data || []) {
      if (Number(party.legacy_customer_id || 0) > 0) map.set(Number(party.legacy_customer_id), party)
    }
    return map
  }, [debtorPartiesQ.data])
  const debtorPartyByName = useMemo(() => {
    const map = new Map<string, Party>()
    for (const party of debtorPartiesQ.data || []) {
      const name = normalizedName(party.name)
      if (name) map.set(name, party)
    }
    return map
  }, [debtorPartiesQ.data])
  const qExchanges = useQuery({
    queryKey: ['credit-bills-exchanges', appliedFrom, appliedTo],
    queryFn: async () => {
      const out: any[] = []
      let offset = 0
      const limit = 500
      while (true) {
        const rows = await listExchangeRecords({
          from_date: appliedFrom || undefined,
          to_date: appliedTo || undefined,
          limit,
          offset,
        })
        out.push(...(rows || []))
        if (!rows || rows.length < limit) break
        offset += limit
      }
      return out
    },
    ...CREDIT_BILLS_CACHE_OPTIONS,
  })

  const creditRows = useMemo(() => {
    const bills = (qBills.data || []) as any[]
    const exchangeByNewBillId = new Map<number, any>()
    for (const ex of (qExchanges.data || []) as any[]) {
      exchangeByNewBillId.set(Number(ex.new_bill_id), ex)
    }

    // Search over bill number, internal id, notes, customer, and item names.
    const t = q.trim().toLowerCase()
    const searched =
      !t
        ? bills
        : bills.filter((b) => {
            const customerMeta = extractCustomerMeta(b.notes)
            // id
            if (String(b.id ?? '').includes(t)) return true
            if (String(b.bill_number ?? '').toLowerCase().includes(t)) return true
            // notes
            if (String(b.notes ?? '').toLowerCase().includes(t)) return true
            if (String(customerMeta.label || '').toLowerCase().includes(t)) return true
            // items
            return (b.items || []).some((it: any) => {
              const name = String(it.item_name || it.name || it.item?.name || '')
              return name.toLowerCase().includes(t)
            })
          })

    // ✅ credit bills = UNPAID or PARTIAL (or is_credit true)
    const filtered = searched.filter((b) => {
      const status = String(b.payment_status || '').toUpperCase()
      if (status === 'UNPAID' || status === 'PARTIAL') return true
      if (b.is_credit === true) return true
      if (String(b.payment_mode || '').toLowerCase() === 'credit') return true
      return false
    })

    return filtered.map((b) => {
      const total = Number(b.total_amount || 0)
      const paid = Number(b.paid_amount || 0)
      const writeoff = Number(b.writeoff_amount || 0)
      const pendingNum = Math.max(0, total - paid - writeoff)
      const status = pendingNum <= 0.0001 && writeoff > 0 ? 'WRITTEN OFF' : ((b.payment_status || (pendingNum > 0 ? 'UNPAID' : 'PAID')) as string)
      const linkedCustomer = Number(b.customer_id || 0) > 0 ? customerById.get(Number(b.customer_id)) : null
      const customerMeta = linkedCustomer
        ? {
            key: `customer:${linkedCustomer.id}`,
            label: [linkedCustomer.name, linkedCustomer.phone].filter(Boolean).join(' • ') || `Customer #${linkedCustomer.id}`,
            name: linkedCustomer.name || '',
            notePreview: extractCustomerMeta(b.notes).notePreview,
          }
        : extractCustomerMeta(b.notes)

      return {
        raw: b,
        id: b.id,
        bill_number: b.bill_number || String(b.id),
        notes: String(b.notes || ''),
        notePreview: customerMeta.notePreview,
        customerKey: customerMeta.key,
        customerLabel: customerMeta.label,
        customerName: customerMeta.name,
        date: b.date_time || b.created_at || '',
        total: money(total),
        paid: money(paid),
        writeoff: money(writeoff),
        pending: money(pendingNum),
        pendingNum,
        status,
        mode: b.payment_mode || '',
        exchange: exchangeByNewBillId.get(Number(b.id)) || null,
        itemsPreview: itemsPreview(b.items || []),
      }
    })
  }, [qBills.data, qExchanges.data, q, customerById])

  const creditGroups = useMemo(() => {
    const groups = new Map<string, any>()
    for (const row of creditRows) {
      const key = String(row.customerKey || '__walk_in__')
      if (!groups.has(key)) {
        groups.set(key, {
          key,
          customerLabel: row.customerLabel || 'Walk-in / Unmapped',
          bills: [],
          totalNum: 0,
          paidNum: 0,
          writeoffNum: 0,
          pendingNum: 0,
        })
      }
      const group = groups.get(key)
      group.bills.push(row)
      group.totalNum += Number(row.raw?.total_amount || 0)
      group.paidNum += Number(row.raw?.paid_amount || 0)
      group.writeoffNum += Number(row.raw?.writeoff_amount || 0)
      group.pendingNum += Number(row.pendingNum || 0)
    }
    return Array.from(groups.values()).sort((a, b) => String(a.customerLabel).localeCompare(String(b.customerLabel)))
  }, [creditRows])

  const visibleSummary = useMemo(
    () => ({
      bills: creditRows.length,
      customers: creditGroups.length,
      total: round2(creditRows.reduce((sum, row) => sum + Number(row.raw?.total_amount || 0), 0)),
      paid: round2(creditRows.reduce((sum, row) => sum + Number(row.raw?.paid_amount || 0), 0)),
      writeoff: round2(creditRows.reduce((sum, row) => sum + Number(row.raw?.writeoff_amount || 0), 0)),
      pending: round2(creditRows.reduce((sum, row) => sum + Number(row.pendingNum || 0), 0)),
    }),
    [creditGroups.length, creditRows],
  )

  async function openBillDetail(row: any) {
    let b = row.raw
    try {
      b = await getBill(row.id)
    } catch {}
    setDetail(b)
    setOpenDetailDlg(true)

    // load payment history
    setDetailLoadingPayments(true)
    try {
      const pays = await listBillPayments(row.id)
      setDetailPayments(pays || [])
    } catch {
      setDetailPayments([])
    } finally {
      setDetailLoadingPayments(false)
    }
  }

  async function openExchangeDetail(ex: any) {
    try {
      const d = await getExchangeByReturn(Number(ex?.return_id))
      setExchangeDetail(d)
      setOpenExchangeDlg(true)
    } catch {
      setExchangeDetail(null)
      setOpenExchangeDlg(true)
    }
  }

  async function refreshDetailIfOpen(billId: number) {
    if (!openDetailDlg) return
    if (!detail?.id) return
    if (Number(detail.id) !== Number(billId)) return

    try {
      const b = await getBill(billId)
      setDetail(b)
    } catch {}

    setDetailLoadingPayments(true)
    try {
      const pays = await listBillPayments(billId)
      setDetailPayments(pays || [])
    } catch {
      setDetailPayments([])
    } finally {
      setDetailLoadingPayments(false)
    }
  }

  function debtorPartyForBill(bill: any) {
    const directParty = debtorPartyById.get(Number(bill?.party_id || 0))
    if (directParty) return directParty

    const customerId = Number(bill?.customer_id || 0)
    const legacyParty = debtorPartyByLegacyCustomerId.get(customerId)
    if (legacyParty) return legacyParty

    const customerName = customerId > 0 ? customerById.get(customerId)?.name : extractCustomerMeta(bill?.notes).name
    return debtorPartyByName.get(normalizedName(customerName)) || null
  }

  const advanceParty = advanceBill ? debtorPartyForBill(advanceBill) : null
  const advanceBillPending = useMemo(
    () => round2(Math.max(0, Number(advanceBill?.total_amount || 0) - Number(advanceBill?.paid_amount || 0) - Number(advanceBill?.writeoff_amount || 0))),
    [advanceBill],
  )
  const advanceReceiptsQ = useQuery({
    queryKey: ['credit-bill-advance-receipts', advanceParty?.id],
    queryFn: () => fetchPartyReceipts(Number(advanceParty?.id)),
    enabled: Boolean(advanceParty?.id),
  })
  const availableAdvanceReceipts = useMemo(
    () => (advanceReceiptsQ.data || []).filter((receipt) => !receipt.is_deleted && Number(receipt.unallocated_amount || 0) > 0.0001),
    [advanceReceiptsQ.data],
  )
  const selectedAdvanceReceipt = useMemo<PartyReceipt | null>(
    () => availableAdvanceReceipts.find((receipt) => Number(receipt.id) === Number(advanceReceiptId)) || null,
    [advanceReceiptId, availableAdvanceReceipts],
  )

  function closeAdvanceDialog() {
    setAdvanceBill(null)
    setAdvanceReceiptId('')
    setAdvanceAmount('')
    setAdvanceDate(todayFrom)
    setAdvanceNote('')
  }

  function openAdjustAdvance(bill: any) {
    setAdvanceBill(bill)
    setAdvanceReceiptId('')
    setAdvanceAmount('')
    setAdvanceDate(todayFrom)
    setAdvanceNote('')
  }

  function detailHasPendingBalance(bill: any) {
    return (
      Number(bill?.total_amount || 0) - Number(bill?.paid_amount || 0) - Number(bill?.writeoff_amount || 0) > 0.0001
    )
  }

  function openReceivePayment(row: any) {
    const b = row.raw
    setPayBill(b)
    setPayEntryType('payment')
    setPayMode('cash')
    setCash('')
    setOnline('')
    setWriteoffAmount('')
    setNote('')
    setPaymentDate(todayFrom)
    setOpenPayDlg(true)
  }

  function openReceivePaymentForBill(bill: any) {
    if (!bill?.id) return
    setPayBill(bill)
    setPayEntryType('payment')
    setPayMode('cash')
    setCash('')
    setOnline('')
    setWriteoffAmount('')
    setNote('')
    setPaymentDate(todayFrom)
    setOpenPayDlg(true)
  }

  function openWriteoff(row: any) {
    const b = row.raw
    const pending = round2(Math.max(0, Number(b?.total_amount || 0) - Number(b?.paid_amount || 0) - Number(b?.writeoff_amount || 0)))
    setPayBill(b)
    setPayEntryType('writeoff')
    setPayMode('cash')
    setCash('')
    setOnline('')
    setWriteoffAmount(pending > 0 ? pending : '')
    setNote('Customer bill write-off')
    setPaymentDate(todayFrom)
    setOpenPayDlg(true)
  }

  function paymentDateOnly(raw: any) {
    const s = String(raw || '')
    return s.length >= 10 ? s.slice(0, 10) : todayFrom
  }

  function openEditPayment(payment: any) {
    setEditPaymentRow(payment)
    const isWriteoff = Boolean(payment?.is_writeoff)
    setPayEntryType(isWriteoff ? 'writeoff' : 'payment')
    setPayMode((payment?.mode as any) === 'writeoff' ? 'cash' : ((payment?.mode as any) || 'cash'))
    setCash(isWriteoff ? '' : Number(payment?.cash_amount || 0) || '')
    setOnline(isWriteoff ? '' : Number(payment?.online_amount || 0) || '')
    setWriteoffAmount(isWriteoff ? Number(payment?.writeoff_amount || 0) || '' : '')
    setNote(payment?.note || '')
    setPaymentDate(paymentDateOnly(payment?.received_at))
  }

  function handleSplitCashInPayDialog(raw: string) {
    if (payMode !== 'split') {
      setCash(raw === '' ? '' : Number(raw))
      return
    }
    if (raw === '') {
      setCash('')
      setOnline(payPending > 0 ? payPending : '')
      return
    }
    const c = Math.min(payPending, Math.max(0, round2(Number(raw))))
    setCash(c)
    setOnline(round2(Math.max(0, payPending - c)))
  }

  function handleSplitOnlineInPayDialog(raw: string) {
    if (payMode !== 'split') {
      setOnline(raw === '' ? '' : Number(raw))
      return
    }
    if (raw === '') {
      setOnline('')
      setCash(payPending > 0 ? payPending : '')
      return
    }
    const o = Math.min(payPending, Math.max(0, round2(Number(raw))))
    setOnline(o)
    setCash(round2(Math.max(0, payPending - o)))
  }

  const mPay = useMutation({
    mutationFn: async () => {
      if (!payBill?.id) throw new Error('Bill missing')

      const cashAmt = Number(cash || 0)
      const onlineAmt = Number(online || 0)
      const writeoffAmt = Number(writeoffAmount || 0)

      if (payEntryType === 'writeoff') {
        if (writeoffAmt <= 0) throw new Error('Write-off amount must be > 0')
      } else {
        if (payMode === 'cash' && onlineAmt !== 0) throw new Error('Online must be 0 for cash mode')
        if (payMode === 'online' && cashAmt !== 0) throw new Error('Cash must be 0 for online mode')
        if (payMode !== 'split' && cashAmt + onlineAmt <= 0) throw new Error('Amount must be > 0')
        if (payMode === 'split' && cashAmt + onlineAmt <= 0) throw new Error('Split must have some amount')
      }

      return receivePayment(payBill.id, {
        mode: payMode,
        cash_amount: payEntryType === 'writeoff' ? 0 : cashAmt,
        online_amount: payEntryType === 'writeoff' ? 0 : onlineAmt,
        writeoff_amount: payEntryType === 'writeoff' ? writeoffAmt : 0,
        is_writeoff: payEntryType === 'writeoff',
        note: note || undefined,
        payment_date: paymentDate || undefined,
      })
    },
    onSuccess: async (_out) => {
      const billId = payBill?.id
      setPayEntryType('payment')
      setPayMode('cash')
      setCash('')
      setOnline('')
      setWriteoffAmount('')
      setNote('')
      setOpenPayDlg(false)
      setPayBill(null)
      await qBills.refetch()
      if (billId) await refreshDetailIfOpen(billId)
      invalidatePaymentConsumers()
    },
  })

  const mEditPay = useMutation({
    mutationFn: async () => {
      if (!detail?.id) throw new Error('Bill missing')
      if (!editPaymentRow?.id) throw new Error('Payment missing')

      const cashAmt = Number(cash || 0)
      const onlineAmt = Number(online || 0)
      const writeoffAmt = Number(writeoffAmount || 0)

      if (payEntryType === 'writeoff') {
        if (writeoffAmt <= 0) throw new Error('Write-off amount must be > 0')
      } else {
        if (payMode === 'cash' && onlineAmt !== 0) throw new Error('Online must be 0 for cash mode')
        if (payMode === 'online' && cashAmt !== 0) throw new Error('Cash must be 0 for online mode')
        if (payMode !== 'split' && cashAmt + onlineAmt <= 0) throw new Error('Amount must be > 0')
        if (payMode === 'split' && cashAmt + onlineAmt <= 0) throw new Error('Split must have some amount')
      }

      return editBillPayment(Number(detail.id), Number(editPaymentRow.id), {
        mode: payMode,
        cash_amount: payEntryType === 'writeoff' ? 0 : cashAmt,
        online_amount: payEntryType === 'writeoff' ? 0 : onlineAmt,
        writeoff_amount: payEntryType === 'writeoff' ? writeoffAmt : 0,
        is_writeoff: payEntryType === 'writeoff',
        note: note || undefined,
        payment_date: paymentDate || undefined,
      })
    },
    onSuccess: async () => {
      const billId = Number(detail?.id || 0)
      setEditPaymentRow(null)
      await qBills.refetch()
      if (billId) await refreshDetailIfOpen(billId)
      invalidatePaymentConsumers()
    },
  })

  const mApplyAdvance = useMutation({
    mutationFn: async () => {
      if (!advanceBill?.id) throw new Error('Bill missing')
      if (!advanceParty?.id) throw new Error('Customer account is not linked to this bill')
      if (!selectedAdvanceReceipt?.id) throw new Error('Select an advance receipt')

      const amount = round2(Number(advanceAmount || 0))
      const available = Number(selectedAdvanceReceipt.unallocated_amount || 0)
      if (amount <= 0) throw new Error('Adjustment amount must be greater than 0')
      if (amount > advanceBillPending + 0.0001) throw new Error('Adjustment exceeds this bill balance')
      if (amount > available + 0.0001) throw new Error('Adjustment exceeds the available advance')

      return applyPartyReceipt(Number(advanceParty.id), Number(selectedAdvanceReceipt.id), {
        payment_date: advanceDate || undefined,
        note: advanceNote || undefined,
        adjustments: [{ bill_id: Number(advanceBill.id), amount }],
      })
    },
    onSuccess: async () => {
      const billId = Number(advanceBill?.id || 0)
      const partyId = Number(advanceParty?.id || 0)
      closeAdvanceDialog()
      await qBills.refetch()
      if (billId) await refreshDetailIfOpen(billId)
      if (partyId) queryClient.invalidateQueries({ queryKey: ['credit-bill-advance-receipts', partyId] })
      invalidatePaymentConsumers()
    },
  })

  // ✅ show "Last Payment Mode" based on latest payment entry (if any)
  const lastPayment = useMemo(() => {
    const pays = Array.isArray(detailPayments) ? detailPayments.filter((p: any) => !p?.is_deleted) : []
    if (pays.length === 0) return null
    return pays[0]
  }, [detailPayments])

  const activeDetailPayments = useMemo(
    () => (detailPayments || []).filter((p: any) => !p?.is_deleted),
    [detailPayments]
  )

  const lastPaymentModeLabel = lastPayment?.mode ? String(lastPayment.mode) : null

  return (
    <>
      <Stack gap={2}>
        <Typography variant="h5">Credit Bills</Typography>

        <Paper sx={{ p: 2 }}>
          <Stack
            direction={{ xs: 'column', md: 'row' }}
            gap={2}
            alignItems={{ md: 'center' }}
            justifyContent="space-between"
          >
            <Stack direction={{ xs: 'column', md: 'row' }} gap={2} alignItems={{ md: 'center' }}>
              <TextField
                label="From"
                type="date"
                value={uiFrom}
                onChange={(e) => setUiFrom(e.target.value)}
                InputLabelProps={{ shrink: true }}
              />
              <TextField
                label="To"
                type="date"
                value={uiTo}
                onChange={(e) => setUiTo(e.target.value)}
                InputLabelProps={{ shrink: true }}
              />

              <Button
                variant="contained"
                onClick={() => {
                  setAppliedFrom(uiFrom)
                  setAppliedTo(uiTo)
                }}
                disabled={qBills.isFetching}
              >
                Apply Range
              </Button>

              {activeYear ? (
                <Button
                  variant="outlined"
                  onClick={() => {
                    setUiFrom(activeYear.start_date)
                    setUiTo(activeYear.end_date)
                    setAppliedFrom(activeYear.start_date)
                    setAppliedTo(activeYear.end_date)
                  }}
                  disabled={qBills.isFetching}
                >
                  Current FY
                </Button>
              ) : null}

              {prevYear ? (
                <Button
                  variant="outlined"
                  onClick={() => {
                    setUiFrom(prevYear.start_date)
                    setUiTo(prevYear.end_date)
                    setAppliedFrom(prevYear.start_date)
                    setAppliedTo(prevYear.end_date)
                  }}
                  disabled={qBills.isFetching}
                >
                  Previous FY
                </Button>
              ) : null}

              <Button
                variant="outlined"
                onClick={() => {
                  setAppliedFrom(null)
                  setAppliedTo(null)
                }}
                disabled={qBills.isFetching}
              >
                All Bills
              </Button>

              <TextField
                label="Search (customer/bill/item/notes)"
                value={q}
                onChange={(e) => setQ(e.target.value)}
              />
            </Stack>

            <Button variant="outlined" onClick={() => qBills.refetch()} disabled={qBills.isFetching}>
              Refresh
            </Button>
          </Stack>

          {/* Optional: small hint showing whether date filter is active */}
          <Box mt={1}>
            {appliedFrom && appliedTo ? (
              <Typography variant="caption" color="text.secondary">
                Showing range: <b>{appliedFrom}</b> to <b>{appliedTo}</b>
              </Typography>
            ) : (
              <Typography variant="caption" color="text.secondary">
                Showing: <b>All bills</b>
              </Typography>
            )}
          </Box>
        </Paper>

        <Paper sx={{ p: 2 }}>
          <Stack direction={{ xs: 'column', md: 'row' }} gap={1.5} useFlexGap flexWrap="wrap">
            <Chip size="small" label={`Bills ${visibleSummary.bills}`} />
            <Chip size="small" label={`Customers ${visibleSummary.customers}`} />
            <Chip size="small" color="info" variant="outlined" label={`Total ${money(visibleSummary.total)}`} />
            <Chip size="small" color="success" variant="outlined" label={`Paid ${money(visibleSummary.paid)}`} />
            <Chip size="small" color="default" variant="outlined" label={`Write-off ${money(visibleSummary.writeoff)}`} />
            <Chip size="small" color="warning" variant="outlined" label={`Pending ${money(visibleSummary.pending)}`} />
          </Stack>
        </Paper>

        <Paper sx={{ p: 2 }}>
          <Box sx={{ overflowX: 'auto' }}>
            <table className="table credit-bills-table">
              <colgroup>
                <col style={{ width: 95 }} />
                <col style={{ width: 210 }} />
                <col style={{ width: 100 }} />
                <col style={{ width: 90 }} />
                <col style={{ width: 90 }} />
                <col style={{ width: 90 }} />
                <col style={{ width: 100 }} />
                <col style={{ width: 100 }} />
                <col style={{ width: 75 }} />
                <col style={{ width: 110 }} />
              </colgroup>
              <thead>
                <tr>
                  <th>Bill Number</th>
                  <th style={{ minWidth: 220 }}>Customer</th>
                  <th>Date/Time</th>
                  <th>Total</th>
                  <th>Paid</th>
                  <th>Write-off</th>
                  <th>Pending</th>
                  <th>Status</th>
                  <th>Mode</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {creditGroups.map((group: any) => (
                  <Fragment key={`group-${group.key}`}>
                    <tr key={`group-${group.key}`} style={{ background: '#f7f8fb' }}>
                      <td colSpan={10}>
                        <Stack direction={{ xs: 'column', md: 'row' }} gap={1.5} justifyContent="space-between">
                          <Typography fontWeight={700}>{group.customerLabel}</Typography>
                          <Stack direction={{ xs: 'column', md: 'row' }} gap={2}>
                            <Typography variant="body2">Bills {group.bills.length}</Typography>
                            <Typography variant="body2">Total {money(group.totalNum)}</Typography>
                            <Typography variant="body2">Paid {money(group.paidNum)}</Typography>
                            <Typography variant="body2">Write-off {money(group.writeoffNum)}</Typography>
                            <Typography variant="body2" fontWeight={700}>Pending {money(group.pendingNum)}</Typography>
                          </Stack>
                        </Stack>
                      </td>
                    </tr>
                    {group.bills.map((r: any) => {
                      const isSettled = isPaidStatus(r.status) || Number(r.pendingNum || 0) <= 0
                      return (
                        <tr
                          key={`cb-${group.key}-${r.id}`}
                          onDoubleClick={() => openBillDetail(r)}
                          style={{ cursor: 'pointer' }}
                        >
                          <td>
                            <Tooltip title={r.itemsPreview} arrow placement="top">
                              <Link component="button" onClick={() => openBillDetail(r)} underline="hover">
                                {r.bill_number || r.id}
                              </Link>
                            </Tooltip>
                            {r.exchange ? (
                              <Chip
                                size="small"
                                label={`EXCH #${r.exchange.id}`}
                                onClick={() => openExchangeDetail(r.exchange)}
                                sx={{ ml: 1, bgcolor: '#e9f4ff', color: '#0b4b7a', fontWeight: 700 }}
                              />
                            ) : null}
                          </td>
                          <td>
                            <Stack gap={0.5}>
                              <Typography variant="body2" fontWeight={600}>{r.customerLabel}</Typography>
                              <Typography variant="caption" color="text.secondary" sx={{ whiteSpace: 'normal', wordBreak: 'break-word' }}>
                                {r.notePreview || '—'}
                              </Typography>
                            </Stack>
                          </td>
                          <td className="credit-bill-date-cell">
                            {(() => {
                              const parts = creditDateTimeParts(r.date)
                              return (
                                <Stack gap={0.15}>
                                  <span>{parts.date}</span>
                                  {parts.time ? <span>{parts.time}</span> : null}
                                </Stack>
                              )
                            })()}
                          </td>
                          <td>{r.total}</td>
                          <td>{r.paid}</td>
                          <td>{r.writeoff}</td>
                          <td>{r.pending}</td>
                          <td>
                            <StatusChip status={r.status} />
                          </td>
                          <td>{r.mode}</td>
                          <td className="credit-bill-actions-cell">
                            {isSettled ? (
                              <Typography variant="body2" color="text.secondary">
                                —
                              </Typography>
                            ) : (
                              <Button
                                size="small"
                                variant="outlined"
                                onClick={(event) => openRowActions(event, r)}
                                aria-haspopup="menu"
                              >
                                Actions
                              </Button>
                            )}
                          </td>
                        </tr>
                      )
                    })}
                  </Fragment>
                ))}

                {creditRows.length === 0 && (
                  <tr>
                    <td colSpan={10}>
                      <Box p={2} color="text.secondary">
                        No credit bills.
                      </Box>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
            <Menu
              anchorEl={rowActionsAnchor}
              open={Boolean(rowActionsAnchor)}
              onClose={closeRowActions}
              anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
              transformOrigin={{ vertical: 'top', horizontal: 'right' }}
            >
              <MenuItem
                onClick={() => {
                  const row = rowActionsBill
                  closeRowActions()
                  if (row) openReceivePayment(row)
                }}
              >
                Receive Payment
              </MenuItem>
              <MenuItem
                disabled={!rowActionsBill || !debtorPartyForBill(rowActionsBill.raw)}
                onClick={() => {
                  const row = rowActionsBill
                  closeRowActions()
                  if (row) openAdjustAdvance(row.raw)
                }}
              >
                Adjust Advance
              </MenuItem>
              <MenuItem
                onClick={() => {
                  const row = rowActionsBill
                  closeRowActions()
                  if (row) openWriteoff(row)
                }}
              >
                Write-off
              </MenuItem>
            </Menu>
          </Box>
        </Paper>
      </Stack>

      {/* ---------------- Bill Detail Dialog ---------------- */}
      <Dialog open={openDetailDlg} onClose={() => setOpenDetailDlg(false)} fullWidth maxWidth="md">
        <DialogTitle sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          Bill Details
          <IconButton onClick={() => setOpenDetailDlg(false)} size="small">
            <CloseIcon />
          </IconButton>
        </DialogTitle>

        <DialogContent dividers>
          {!detail ? (
            <Typography color="text.secondary">Loading…</Typography>
          ) : (
            <Stack gap={2}>
              <Stack direction={{ xs: 'column', md: 'row' }} justifyContent="space-between" gap={1}>
                <Typography variant="subtitle1">
                  Bill Number: <b>{detail.bill_number || detail.id}</b>
                </Typography>
                <Typography variant="subtitle1">
                  Date/Time: <b>{detail.date_time || detail.created_at || '-'}</b>
                </Typography>
              </Stack>

              <Box textAlign={{ xs: 'left', md: 'right' }}>
                {detailHasPendingBalance(detail) ? (
                  <Stack direction={{ xs: 'column', md: 'row' }} gap={1} justifyContent="flex-end">
                    <Button
                      variant="contained"
                      onClick={() => openReceivePaymentForBill(detail)}
                      disabled={mPay.isPending}
                    >
                      Receive Payment
                    </Button>
                    <Button
                      variant="outlined"
                      onClick={() => openAdjustAdvance(detail)}
                      disabled={mApplyAdvance.isPending || !debtorPartyForBill(detail)}
                    >
                      Adjust Advance
                    </Button>
                    <Button
                      variant="outlined"
                      color="warning"
                      onClick={() => openWriteoff({ raw: detail })}
                      disabled={mPay.isPending}
                    >
                      Write-off
                    </Button>
                  </Stack>
                ) : (
                  <Typography variant="body2" color="text.secondary">
                    Bill fully paid
                  </Typography>
                )}
              </Box>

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
                      <th style={{ width: 80 }}>Disc. %</th>
                      <th style={{ width: 110 }}>Computed Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(detail.items || []).map((it: any, idx: number) => {
                      const name = it.item_name || it.name || it.item?.name || `#${it.item_id}`
                      const qty = Number(it.quantity)
                      const mrp = Number(it.mrp)
                      const lineCharged = chargedLine(detail, it)
                      const sp = qty > 0 ? round2(lineCharged / qty) : 0
                      const lineDiscPct = lineDiscountPercent(mrp, sp)
                      return (
                        <tr key={idx}>
                          <td>
                            <Stack gap={0.25}>
                              <Typography variant="body2">{name}</Typography>
                              <Typography variant="caption" color="text.secondary">
                                {[String(it.category_name || '').trim() ? `Category: ${String(it.category_name).trim()}` : '', `Brand: ${String(it.brand || '').trim() || '-'}`].filter(Boolean).join(' · ')}
                              </Typography>
                            </Stack>
                          </td>
                          <td>{String(it.expiry_date || '-').slice(0, 10)}</td>
                          <td>{qty}</td>
                          <td>{money(mrp)}</td>
                          <td>{money(sp)}</td>
                          <td>{money(lineDiscPct)}</td>
                          <td>{money(lineCharged)}</td>
                        </tr>
                      )
                    })}
                    {(detail.items || []).length === 0 && (
                      <tr>
                          <td colSpan={7}>
                          <Box p={2} color="text.secondary">
                            No items.
                          </Box>
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </Box>

              <Stack gap={0.5} sx={{ ml: 'auto', maxWidth: 420 }}>
                <Typography>
                  Subtotal (MRP x Qty): <b>{money(detail.subtotal)}</b>
                </Typography>
                <Typography>
                  Discount %: <b>{money(detail.discount_percent)}</b>
                </Typography>
                <Typography>
                  Total: <b>{money(detail.total_amount)}</b>
                </Typography>
                <Typography>
                  Paid: <b>{money(detail.paid_amount)}</b>
                </Typography>
                <Typography>
                  Write-off: <b>{money(detail.writeoff_amount)}</b>
                </Typography>
                <Typography>
                  Pending:{' '}
                  <b>{money(Number(detail.total_amount || 0) - Number(detail.paid_amount || 0) - Number(detail.writeoff_amount || 0))}</b>
                </Typography>

                <Stack direction="row" alignItems="center" gap={1}>
                  <Typography>Status:</Typography>
                  <StatusChip
                    status={
                      Number(detail.total_amount || 0) - Number(detail.paid_amount || 0) - Number(detail.writeoff_amount || 0) <= 0.0001 &&
                      Number(detail.writeoff_amount || 0) > 0
                        ? 'WRITTEN OFF'
                        : detail.payment_status || '-'
                    }
                  />
                </Stack>

                <Typography>
                  Paid At: <b>{detail.paid_at || '-'}</b>
                </Typography>

                {/* keep original payment_mode, but also show last payment mode */}
                <Typography>
                  Payment Mode: <b>{detail.payment_mode || '-'}</b>
                </Typography>
                <Typography color="text.secondary">
                  Last Payment Mode: <b>{lastPaymentModeLabel ? lastPaymentModeLabel : '-'}</b>
                </Typography>
              </Stack>

              {detail.notes ? (
                <Box sx={{ width: '100%' }}>
                  <Typography variant="subtitle2" sx={{ mb: 0.5 }}>
                    Notes
                  </Typography>
                  <Typography sx={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                    {detail.notes}
                  </Typography>
                </Box>
              ) : null}

              <Divider />

              <Typography variant="subtitle1">Payment History</Typography>
              {detailLoadingPayments ? (
                <Typography color="text.secondary">Loading payments…</Typography>
              ) : (
                <Box sx={{ overflowX: 'auto' }}>
                  <table className="table">
                    <thead>
                      <tr>
                        <th style={{ width: 120 }}>Date</th>
                        <th>Type</th>
                        <th>Mode</th>
                        <th>Cash</th>
                        <th>Online</th>
                        <th>Write-off</th>
                        <th style={{ minWidth: 220 }}>Note</th>
                        <th style={{ width: 64 }}></th>
                      </tr>
                    </thead>
                    <tbody>
                      {activeDetailPayments.map((p: any) => (
                        <tr key={p.id}>
                          <td style={{ maxWidth: 120, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                            {p.received_at ? String(p.received_at).slice(0, 10) : '-'}
                          </td>
                          <td>{p.is_writeoff ? 'Write-off' : 'Receipt'}</td>
                          <td>{p.mode || '-'}</td>
                          <td>{money(p.cash_amount)}</td>
                          <td>{money(p.online_amount)}</td>
                          <td>{money(p.writeoff_amount)}</td>
                          <td style={{ minWidth: 220 }}>{p.note || ''}</td>
                          <td align="right">
                            <Box
                              sx={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'flex-end',
                                gap: 0.25,
                                whiteSpace: 'nowrap',
                              }}
                            >
                              <IconButton
                                size="small"
                                onClick={() => openEditPayment(p)}
                                disabled={mEditPay.isPending}
                                color="primary"
                                sx={{ p: 0.25 }}
                              >
                                <EditOutlinedIcon fontSize="small" />
                              </IconButton>
                            </Box>
                          </td>
                        </tr>
                      ))}
                      {activeDetailPayments.length === 0 && (
                        <tr>
                          <td colSpan={8}>
                            <Box p={2} color="text.secondary">
                              No active payments.
                            </Box>
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </Box>
              )}

            </Stack>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(editPaymentRow)} onClose={() => !mEditPay.isPending && setEditPaymentRow(null)} fullWidth maxWidth="sm">
        <DialogTitle sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          Edit Entry
          <IconButton onClick={() => !mEditPay.isPending && setEditPaymentRow(null)} size="small">
            <CloseIcon />
          </IconButton>
        </DialogTitle>
        <DialogContent dividers>
          <Stack gap={2}>
            <TextField select label="Entry Type" value={payEntryType} onChange={(e) => setPayEntryType(e.target.value as 'payment' | 'writeoff')}>
              <MenuItem value="payment">Receipt</MenuItem>
              <MenuItem value="writeoff">Write-off</MenuItem>
            </TextField>

            {payEntryType === 'payment' ? (
              <>
                <TextField
                  select
                  label="Mode"
                  value={payMode}
                  onChange={(e) => {
                    const v = e.target.value as any
                    setPayMode(v)
                    if (v === 'cash') setOnline('')
                    if (v === 'online') setCash('')
                  }}
                >
                  <MenuItem value="cash">Cash</MenuItem>
                  <MenuItem value="online">Online</MenuItem>
                  <MenuItem value="split">Split</MenuItem>
                </TextField>

                {(payMode === 'cash' || payMode === 'split') && (
                  <TextField
                    label="Cash Amount"
                    type="number"
                    value={cash}
                    onChange={(e) => setCash(e.target.value === '' ? '' : Number(e.target.value))}
                  />
                )}

                {(payMode === 'online' || payMode === 'split') && (
                  <TextField
                    label="Online Amount"
                    type="number"
                    value={online}
                    onChange={(e) => setOnline(e.target.value === '' ? '' : Number(e.target.value))}
                  />
                )}
              </>
            ) : (
              <TextField
                label="Write-off Amount"
                type="number"
                value={writeoffAmount}
                onChange={(e) => setWriteoffAmount(e.target.value === '' ? '' : Number(e.target.value))}
              />
            )}

            <TextField
              label="Note (optional)"
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />

            <TextField
              label="Payment Date"
              type="date"
              value={paymentDate}
              onChange={(e) => setPaymentDate(e.target.value)}
              InputLabelProps={{ shrink: true }}
            />

            <Box textAlign="right">
              <Button variant="contained" onClick={() => mEditPay.mutate()} disabled={mEditPay.isPending}>
                Save Changes
              </Button>
            </Box>

            {mEditPay.isError ? (
              <Typography color="error">
                {(mEditPay.error as any)?.message || 'Edit failed'}
              </Typography>
            ) : null}
          </Stack>
        </DialogContent>
      </Dialog>

      {/* ---------------- Receive Payment Dialog ---------------- */}
      <Dialog open={openPayDlg} onClose={() => setOpenPayDlg(false)} fullWidth maxWidth="sm">
        <DialogTitle sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          {payEntryType === 'writeoff' ? 'Write-off Bill' : 'Receive Payment'} (Bill #{payBill?.bill_number || payBill?.id})
          <IconButton onClick={() => setOpenPayDlg(false)} size="small">
            <CloseIcon />
          </IconButton>
        </DialogTitle>

        <DialogContent dividers>
          {!payBill ? (
            <Typography color="text.secondary">No bill selected.</Typography>
          ) : (
            <Stack gap={2}>
              <Typography color="text.secondary">
                Total ₹{money(payBill.total_amount)} | Paid ₹{money(payBill.paid_amount)} | Write-off ₹{money(payBill.writeoff_amount)} | Pending ₹
                {money(Number(payBill.total_amount || 0) - Number(payBill.paid_amount || 0) - Number(payBill.writeoff_amount || 0))}
              </Typography>

              <TextField select label="Entry Type" value={payEntryType} onChange={(e) => setPayEntryType(e.target.value as 'payment' | 'writeoff')}>
                <MenuItem value="payment">Receipt</MenuItem>
                <MenuItem value="writeoff">Write-off</MenuItem>
              </TextField>

              {payEntryType === 'payment' ? (
                <>
                  <TextField
                    select
                    label="Mode"
                    value={payMode}
                    onChange={(e) => {
                      const v = e.target.value as any
                      setPayMode(v)
                      if (v === 'cash') setOnline('')
                      if (v === 'online') setCash('')
                      if (v === 'split') {
                        setCash('')
                        setOnline(payPending > 0 ? payPending : '')
                      }
                    }}
                  >
                    <MenuItem value="cash">Cash</MenuItem>
                    <MenuItem value="online">Online</MenuItem>
                    <MenuItem value="split">Split</MenuItem>
                  </TextField>

                  {(payMode === 'cash' || payMode === 'split') && (
                    <TextField
                      label="Cash Amount"
                      type="number"
                      value={cash}
                      onChange={(e) => handleSplitCashInPayDialog(e.target.value)}
                    />
                  )}

                  {(payMode === 'online' || payMode === 'split') && (
                    <TextField
                      label="Online Amount"
                      type="number"
                      value={online}
                      onChange={(e) => handleSplitOnlineInPayDialog(e.target.value)}
                    />
                  )}
                </>
              ) : (
                <TextField
                  label="Write-off Amount"
                  type="number"
                  value={writeoffAmount}
                  onChange={(e) => setWriteoffAmount(e.target.value === '' ? '' : Number(e.target.value))}
                />
              )}

              <TextField
                label="Note (optional)"
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />

              <TextField
                label="Payment Date"
                type="date"
                value={paymentDate}
                onChange={(e) => setPaymentDate(e.target.value)}
                InputLabelProps={{ shrink: true }}
              />

              <Box textAlign="right">
                <Button variant="contained" color={payEntryType === 'writeoff' ? 'warning' : 'primary'} onClick={() => mPay.mutate()} disabled={mPay.isPending}>
                  {payEntryType === 'writeoff' ? 'Save Write-off' : 'Save Receipt'}
                </Button>
              </Box>

              {mPay.isError ? (
                <Typography color="error">
                  {(mPay.error as any)?.message || 'Payment failed'}
                </Typography>
              ) : null}
            </Stack>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(advanceBill)} onClose={() => !mApplyAdvance.isPending && closeAdvanceDialog()} fullWidth maxWidth="sm">
        <DialogTitle sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          Adjust Advance (Bill #{advanceBill?.bill_number || advanceBill?.id})
          <IconButton onClick={() => !mApplyAdvance.isPending && closeAdvanceDialog()} size="small">
            <CloseIcon />
          </IconButton>
        </DialogTitle>
        <DialogContent dividers>
          {!advanceParty ? (
            <Typography color="error">This bill is not linked to a customer account.</Typography>
          ) : advanceReceiptsQ.isLoading ? (
            <Typography color="text.secondary">Loading customer advances...</Typography>
          ) : availableAdvanceReceipts.length === 0 ? (
            <Typography color="text.secondary">No unused customer advance is available.</Typography>
          ) : (
            <Stack gap={2}>
              <Typography color="text.secondary">
                Customer: {advanceParty.name} | Bill balance: {money(advanceBillPending)}
              </Typography>
              <TextField
                select
                label="Advance Receipt"
                value={advanceReceiptId}
                onChange={(event) => {
                  const receiptId = event.target.value
                  const receipt = availableAdvanceReceipts.find((item) => Number(item.id) === Number(receiptId))
                  setAdvanceReceiptId(receiptId)
                  setAdvanceAmount(receipt ? round2(Math.min(advanceBillPending, Number(receipt.unallocated_amount || 0))) : '')
                }}
              >
                <MenuItem value="" disabled>Select an advance receipt</MenuItem>
                {availableAdvanceReceipts.map((receipt) => (
                  <MenuItem key={receipt.id} value={String(receipt.id)}>
                    #{receipt.id} | {String(receipt.received_at || '').slice(0, 10)} | Available {money(receipt.unallocated_amount)}
                  </MenuItem>
                ))}
              </TextField>
              <TextField
                label="Adjustment Amount"
                type="number"
                value={advanceAmount}
                onChange={(event) => setAdvanceAmount(event.target.value === '' ? '' : Number(event.target.value))}
                inputProps={{ min: 0, max: Math.min(advanceBillPending, Number(selectedAdvanceReceipt?.unallocated_amount || 0)), step: '0.01' }}
              />
              <TextField
                label="Adjustment Date"
                type="date"
                value={advanceDate}
                onChange={(event) => setAdvanceDate(event.target.value)}
                InputLabelProps={{ shrink: true }}
              />
              <TextField
                label="Note (optional)"
                value={advanceNote}
                onChange={(event) => setAdvanceNote(event.target.value)}
              />
              <Box textAlign="right">
                <Button
                  variant="contained"
                  onClick={() => mApplyAdvance.mutate()}
                  disabled={mApplyAdvance.isPending || !selectedAdvanceReceipt || Number(advanceAmount || 0) <= 0}
                >
                  Apply Advance
                </Button>
              </Box>
              {mApplyAdvance.isError ? (
                <Typography color="error">{(mApplyAdvance.error as Error).message || 'Advance adjustment failed'}</Typography>
              ) : null}
            </Stack>
          )}
        </DialogContent>
      </Dialog>

      {/* ---------------- Exchange Detail Dialog ---------------- */}
      <Dialog open={openExchangeDlg} onClose={() => setOpenExchangeDlg(false)} fullWidth maxWidth="md">
        <DialogTitle sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          Exchange Details
          <IconButton onClick={() => setOpenExchangeDlg(false)} size="small">
            <CloseIcon />
          </IconButton>
        </DialogTitle>
        <DialogContent dividers>
          {!exchangeDetail ? (
            <Typography color="text.secondary">Exchange details not found.</Typography>
          ) : (
            <Stack gap={2}>
              <Stack direction={{ xs: 'column', md: 'row' }} justifyContent="space-between" gap={1}>
                <Typography variant="subtitle1">
                  Sales Return ID: <b>{exchangeDetail.return_id}</b> | New Bill ID: <b>{exchangeDetail.new_bill_id}</b>
                </Typography>
                <Typography variant="subtitle1">
                  Date/Time: <b>{exchangeDetail.created_at || exchangeDetail.return?.date_time || '-'}</b>
                </Typography>
              </Stack>

              <Divider />

              <Stack direction={{ xs: 'column', md: 'row' }} gap={3}>
                <Stack gap={0.5}>
                  <Typography variant="subtitle2">Exchange Summary</Typography>
                  <Typography>Theoretical Net: <b>₹{money(exchangeDetail.theoretical_net)}</b></Typography>
                  <Typography>Rounding Adj: <b>₹{money(exchangeDetail.rounding_adjustment)}</b></Typography>
                  <Typography>Final Net Due: <b>₹{money(exchangeDetail.net_due)}</b></Typography>
                  <Typography>
                    Payment: <b>{String(exchangeDetail.payment_mode || '').toUpperCase() || '-'}</b>
                    {' '}| Cash ₹{money(exchangeDetail.payment_cash)} | Online ₹{money(exchangeDetail.payment_online)} | Credit ₹{money(exchangeDetail.payment_credit)}
                  </Typography>
                  <Typography>
                    Refund: Cash ₹{money(exchangeDetail.refund_cash)} | Online ₹{money(exchangeDetail.refund_online)} | Credit ₹{money(exchangeDetail.refund_credit)}
                  </Typography>
                </Stack>
              </Stack>

              <Divider />

              <Typography variant="subtitle2">Returned Items</Typography>
              <Box sx={{ overflowX: 'auto' }}>
                <table className="table">
                  <thead>
                    <tr>
                      <th style={{ minWidth: 220 }}>Item</th>
                      <th>Qty</th>
                      <th>MRP</th>
                      <th>Line Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(exchangeDetail.return?.items || []).map((it: any, idx: number) => (
                      <tr key={`ex-ret-${idx}`}>
                        <td>{it.item_name || `#${it.item_id}`}</td>
                        <td>{Number(it.quantity || 0)}</td>
                        <td>{money(it.mrp)}</td>
                        <td>{money(it.line_total ?? Number(it.quantity || 0) * Number(it.mrp || 0))}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </Box>

              <Typography variant="subtitle2">New Bill Items</Typography>
              <Box sx={{ overflowX: 'auto' }}>
                <table className="table">
                  <thead>
                    <tr>
                      <th style={{ minWidth: 220 }}>Item</th>
                      <th>Qty</th>
                      <th>MRP</th>
                      <th>SP</th>
                      <th>Line Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(exchangeDetail.bill?.items || []).map((it: any, idx: number) => {
                      const qty = Number(it.quantity || 0)
                      const lineTotal = Number(it.line_total ?? qty * Number(it.mrp || 0))
                      return <tr key={`ex-bill-${idx}`}>
                        <td>{it.item_name || `#${it.item_id}`}</td>
                        <td>{qty}</td>
                        <td>{money(it.mrp)}</td>
                        <td>{money(qty > 0 ? lineTotal / qty : 0)}</td>
                        <td>{money(lineTotal)}</td>
                      </tr>
                    })}
                  </tbody>
                </table>
              </Box>
            </Stack>
          )}
        </DialogContent>
      </Dialog>
    </>
  )
}
