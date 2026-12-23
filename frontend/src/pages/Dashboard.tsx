import type { RequestError } from '../lib/requestError'
// F:\medical-inventory\frontend\src\pages\Dashboard.tsx
import { useMemo, useState, useEffect } from 'react'
import {
  Grid,
  Paper,
  Typography,
  Stack,
  Dialog,
  DialogTitle,
  DialogContent,
  Table,
  TableHead,
  TableBody,
  TableRow,
  TableCell,
  Tooltip,
  Button,
  Divider,
  TextField,
  MenuItem,
  TableContainer,
  TablePagination,
  TableSortLabel,
} from '@mui/material'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { getCreditPendingTotal, getPaymentsSummary, getSalesAggregate } from '../services/billing'
import { getReturnsDashboardSummary } from '../services/returns'
import { getInventoryDashboardStats, listItemsPage } from '../services/inventory'
import { fetchCategories } from '../services/products'
import { todayRange } from '../lib/date'
import {
  createCashbookEntry,
  getCashbookSummary,
  listCashbookEntries,
  type CashbookEntry,
} from '../services/cashbook'
import { useToast } from '../components/ui/Toaster'
import type { Item } from '../lib/types'

function formatExpiry(exp?: string | null) {
  if (!exp) return '-'
  const s = String(exp)
  const iso = s.length > 10 ? s.slice(0, 10) : s
  const [y, m, d] = iso.split('-')
  if (!y || !m || !d) return iso
  return `${d}-${m}-${y}`
}

const LOW_STOCK_THRESH = 2 // ≤ 2 is low-stock
const EXPIRY_WINDOW_DAYS = 60 // within next 60 days

type ExpiringSoonSortKey = 'name' | 'brand' | 'category_name' | 'expiry_date' | 'stock' | '_daysLeft'
type ExpiredSortKey = 'name' | 'brand' | 'category_name' | 'expiry_date' | 'stock' | '_daysExpired'
type SortDirection = 'asc' | 'desc'
type ExpiringSoonItem = Item & { _daysLeft: number }
type ExpiredItem = Item & { _daysLeft: number; _daysExpired: number }

const EXPIRING_SOON_COLUMNS: Array<{ key: ExpiringSoonSortKey; label: string; align?: 'right' }> = [
  { key: 'name', label: 'Name' },
  { key: 'brand', label: 'Brand' },
  { key: 'category_name', label: 'Category' },
  { key: 'expiry_date', label: 'Expiry' },
  { key: 'stock', label: 'Qty' },
  { key: '_daysLeft', label: 'Days Left', align: 'right' },
]

const EXPIRED_COLUMNS: Array<{ key: ExpiredSortKey; label: string; align?: 'right' }> = [
  { key: 'name', label: 'Name' },
  { key: 'brand', label: 'Brand' },
  { key: 'category_name', label: 'Category' },
  { key: 'expiry_date', label: 'Expiry' },
  { key: 'stock', label: 'Qty' },
  { key: '_daysExpired', label: 'Days Expired', align: 'right' },
]

const to2 = (n: any) => Math.round(Number(n || 0) * 100) / 100

// ✅ Persist key (we will force it back to hidden on leaving dashboard)
const MONEY_TOGGLE_KEY = 'dash_show_money_cards'
async function fetchAllInventoryRows() {
  const limit = 500
  let offset = 0
  const out: any[] = []

  while (true) {
    const res = await listItemsPage('', limit, offset)
    out.push(...(res.items || []))
    if (res.next_offset == null) break
    offset = res.next_offset
  }

  return out
}
export default function Dashboard() {
  const { from, to } = todayRange()
  const qc = useQueryClient()
  const toast = useToast()

  const [openLow, setOpenLow] = useState(false)
  const [openExp, setOpenExp] = useState(false)
  const [expiringSearch, setExpiringSearch] = useState('')
  const [expiringCategoryFilter, setExpiringCategoryFilter] = useState('')
  const [expiringSort, setExpiringSort] = useState<{
    key: ExpiringSoonSortKey
    direction: SortDirection
  }>({ key: '_daysLeft', direction: 'asc' })
  const [openExpired, setOpenExpired] = useState(false) // ✅ NEW
  const [expiredSearch, setExpiredSearch] = useState('')
  const [expiredCategoryFilter, setExpiredCategoryFilter] = useState('')
  const [expiredSort, setExpiredSort] = useState<{
    key: ExpiredSortKey
    direction: SortDirection
  }>({ key: '_daysExpired', direction: 'desc' })

  // ✅ NEW: zero stock dialog state
  const [openZeroStock, setOpenZeroStock] = useState(false)

  // ✅ Zero stock pagination
  const [zeroPage, setZeroPage] = useState(0)
  const [zeroRowsPerPage, setZeroRowsPerPage] = useState(10)

  // reset to first page whenever dialog opens
  useEffect(() => {
    if (openZeroStock) setZeroPage(0)
  }, [openZeroStock])

  // ✅ CHANGED: default HIDDEN (privacy)
  const [showMoneyCards, setShowMoneyCards] = useState(false)

  // ✅ CHANGED: whenever dashboard mounts, FORCE hidden
  useEffect(() => {
    setShowMoneyCards(false)
    localStorage.setItem(MONEY_TOGGLE_KEY, '0')

    // when leaving dashboard (route change), force hidden again
    return () => {
      localStorage.setItem(MONEY_TOGGLE_KEY, '0')
    }
  }, [])

  // breakdown dialog (Collected Today)
  const [openCollectedBreakdown, setOpenCollectedBreakdown] = useState(false)

  // Ctrl + Shift + S => toggle money cards
  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 's') {
        e.preventDefault()
        setShowMoneyCards((prev) => {
          const next = !prev
          localStorage.setItem(MONEY_TOGGLE_KEY, next ? '1' : '0')
          return next
        })
      }
    }
    window.addEventListener('keydown', handleKey)
    return () => window.removeEventListener('keydown', handleKey)
  }, [])

  // -------------------- Cashbook UI --------------------
  const [openCashbook, setOpenCashbook] = useState(false)
  const [cbType, setCbType] = useState<'RECEIPT' | 'WITHDRAWAL' | 'EXPENSE'>('EXPENSE')
  const [cbAmount, setCbAmount] = useState<string>('')
  const [cbNote, setCbNote] = useState<string>('')

  // Cashbook History (custom range)
  const [openCashbookHistory, setOpenCashbookHistory] = useState(false)
  const [histFrom, setHistFrom] = useState(from)
  const [histTo, setHistTo] = useState(to)
  const shouldLoadMoneyCards = showMoneyCards || openCollectedBreakdown

  const qSalesAggregate = useQuery({
    queryKey: ['dash-sales-aggregate', from, to],
    queryFn: () => getSalesAggregate({ from_date: from, to_date: to, group_by: 'day' }),
    enabled: shouldLoadMoneyCards,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  })

  const qReturnsSummary = useQuery({
    queryKey: ['dash-returns-summary', from, to],
    queryFn: () => getReturnsDashboardSummary({ from_date: from, to_date: to }),
    enabled: shouldLoadMoneyCards,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  })

  const qInventoryStats = useQuery({
    queryKey: ['dash-inventory-stats'],
    queryFn: () => getInventoryDashboardStats(),
    placeholderData: (previousData) => previousData,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  })

  // Inventory for low-stock + expiry
 const qInv = useQuery({
  queryKey: ['dash-inventory'],
  queryFn: () => fetchAllInventoryRows(),
  enabled: openZeroStock || openLow || openExp || openExpired,
  placeholderData: (previousData) => previousData,
  staleTime: 60_000,
  refetchOnWindowFocus: false,
})

  const qExpiringCategories = useQuery({
    queryKey: ['inventory-categories'],
    queryFn: () => fetchCategories({ active_only: false }),
    enabled: openExp || openExpired,
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: false,
  })

  // ✅ Inventory totals (Total Qty + Total Types) + ✅ Zero stock types list
  const {
    inventoryTotalQty,
    inventoryTotalTypesAll,
    inventoryAvailableTypes,
    zeroStockTypesCount,
    zeroStockTypesList,
  } = useMemo(() => {
    const items = (qInv.data || []) as Item[]

    type TypeAgg = { _key: string; name: string; brand: string; stock: number }
    const map = new Map<string, TypeAgg>()

    let totalQty = 0

    for (const it of items) {
      const name = String(it?.name ?? '').trim()
      const brand = it?.brand != null ? String(it.brand).trim() : ''
      const stock = Number(it?.stock ?? 0)
      if (!name) continue

      totalQty += stock

      const key = `${name.toLowerCase()}|${brand.toLowerCase()}`
      const existing = map.get(key)
      if (!existing) {
        map.set(key, { _key: key, name, brand, stock })
      } else {
        existing.stock += stock
      }
    }

    const totalTypesAll = map.size

    let availableTypes = 0
    const zeroList: TypeAgg[] = []

    for (const v of map.values()) {
      if (Number(v.stock || 0) > 0) availableTypes++
      else zeroList.push(v)
    }

    zeroList.sort((a, b) => a.name.localeCompare(b.name))

    return {
      inventoryTotalQty: totalQty,
      inventoryTotalTypesAll: totalTypesAll,
      inventoryAvailableTypes: availableTypes,
      zeroStockTypesCount: zeroList.length,
      zeroStockTypesList: zeroList,
    }
  }, [qInv.data])

  // ✅ Zero stock paged list (MUST be after zeroStockTypesList is defined)
  const zeroPagedList = useMemo(() => {
    const start = zeroPage * zeroRowsPerPage
    const end = start + zeroRowsPerPage
    return zeroStockTypesList.slice(start, end)
  }, [zeroStockTypesList, zeroPage, zeroRowsPerPage])

  // Collected Today MUST come from BillPayment rows
  const qCollected = useQuery({
    queryKey: ['dash-collected', from, to],
    queryFn: () => getPaymentsSummary({ from_date: from, to_date: to }),
    enabled: shouldLoadMoneyCards,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  })

  // Cashbook summary for today (withdrawals + misc expenses)
  const qCashbook = useQuery({
    queryKey: ['dash-cashbook', from, to],
    queryFn: () => getCashbookSummary({ from_date: from, to_date: to }),
    enabled: shouldLoadMoneyCards,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  })

  // Cashbook History list (only fetch when dialog open)
  const qCashbookHistory = useQuery({
    queryKey: ['dash-cashbook-history', histFrom, histTo],
    queryFn: () => listCashbookEntries({ from_date: histFrom, to_date: histTo, limit: 500 }),
    enabled: openCashbookHistory,
  })

  // Cashbook History summary (only fetch when dialog open)
  const qCashbookHistorySummary = useQuery({
    queryKey: ['dash-cashbook-history-summary', histFrom, histTo],
    queryFn: () => getCashbookSummary({ from_date: histFrom, to_date: histTo }),
    enabled: openCashbookHistory,
  })

  // -------------------- Money Computations --------------------
  const billedToday = useMemo(() => {
    return to2((qSalesAggregate.data || []).reduce((sum, row) => sum + Number(row.gross_sales || 0), 0))
  }, [qSalesAggregate.data])

  const collectedTodayCash = to2(qCollected.data?.cash_collected)
  const collectedTodayOnline = to2(qCollected.data?.online_collected)
  const collectedTodayTotal = to2(qCollected.data?.total_collected)

  const cashOutTodayTotal = to2(qCashbook.data?.cash_out)
  const cashOutTodayWithdrawals = to2(qCashbook.data?.withdrawals)
  const cashOutTodayExpenses = to2(qCashbook.data?.expenses)

const { returnsTodayCash, returnsTodayOnline, returnsTodayTotal, returnsTodayCredit } = useMemo(() => ({
  returnsTodayCash: to2(qReturnsSummary.data?.cash_refund),
  returnsTodayOnline: to2(qReturnsSummary.data?.online_refund),
  returnsTodayTotal: to2(qReturnsSummary.data?.total_refund),
  returnsTodayCredit: to2(qReturnsSummary.data?.credit_return),
}), [qReturnsSummary.data])

  const netCashInHandToday = useMemo(() => {
    return to2(collectedTodayCash - returnsTodayCash - cashOutTodayTotal)
  }, [collectedTodayCash, returnsTodayCash, cashOutTodayTotal])

  const netOnlineToday = useMemo(() => {
    return to2(collectedTodayOnline - returnsTodayOnline)
  }, [collectedTodayOnline, returnsTodayOnline])

  const netTotalToday = useMemo(() => {
    return to2(collectedTodayTotal - returnsTodayTotal - cashOutTodayTotal)
  }, [collectedTodayTotal, returnsTodayTotal, cashOutTodayTotal])

  const qCreditPending = useQuery({
    queryKey: ['dash-credit-pending-total'],
    queryFn: getCreditPendingTotal,
    enabled: shouldLoadMoneyCards,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  })

  const creditPendingAllDates = to2(qCreditPending.data || 0)

  // ---- Low Stock ----
  const { lowStockItems, lowStockCount } = useMemo(() => {
    const items = (qInv.data || []) as any[]

    type Agg = {
      _key: string
      name: string
      brand: string | null
      stock: number
      _variants: Array<{ id: number; mrp: number; expiry_date?: string | null; stock: number }>
    }

    const map = new Map<string, Agg>()

    for (const it of items) {
      const name = String(it?.name ?? '').trim()
      const brand = it?.brand != null ? String(it.brand).trim() : null
      const stock = Number(it?.stock ?? 0)
      const mrp = Number(it?.mrp ?? 0)
      if (!name) continue

      const key = `${name.toLowerCase()}|${(brand ?? '').toLowerCase()}`
      const existing = map.get(key)

      if (!existing) {
        map.set(key, {
          _key: key,
          name,
          brand,
          stock,
          _variants: [{ id: Number(it?.id ?? 0), mrp, expiry_date: it?.expiry_date ?? null, stock }],
        })
      } else {
        existing.stock += stock
        existing._variants.push({
          id: Number(it?.id ?? 0),
          mrp,
          expiry_date: it?.expiry_date ?? null,
          stock,
        })
      }
    }

    const aggregated = Array.from(map.values())
    const lows = aggregated
      .filter((it) => Number(it.stock || 0) <= LOW_STOCK_THRESH)
      .sort((a, b) => a.name.localeCompare(b.name))

    return { lowStockItems: lows, lowStockCount: lows.length }
  }, [qInv.data])

  // ---- Expiring Soon ----
  const { expiringSoonItems, expiringSoonCount } = useMemo(() => {
    const items = (qInv.data || []) as Item[]
    const today = new Date()
    today.setHours(0, 0, 0, 0)

    function daysUntil(exp: string | null | undefined) {
      if (!exp) return Infinity
      const d = new Date(String(exp).length <= 10 ? `${exp}T00:00:00` : String(exp))
      if (isNaN(d.getTime())) return Infinity
      d.setHours(0, 0, 0, 0)
      return Math.ceil((d.getTime() - today.getTime()) / 86400000)
    }

    const soon = items
      .map((it): ExpiringSoonItem => ({ ...it, _daysLeft: daysUntil(it.expiry_date) }))
      .filter(
        (it) =>
          Number(it.stock || 0) > 0 &&
          it._daysLeft >= 0 &&
          it._daysLeft <= EXPIRY_WINDOW_DAYS,
      )
      .sort((a, b) => a._daysLeft - b._daysLeft)

    return { expiringSoonItems: soon, expiringSoonCount: soon.length }
  }, [qInv.data])

  const visibleExpiringSoonItems = useMemo(() => {
    const query = expiringSearch.trim().toLocaleLowerCase()
    const categoryFiltered = expiringCategoryFilter
      ? expiringSoonItems.filter(
          (item) => Number(item.category_id || 0) === Number(expiringCategoryFilter),
        )
      : expiringSoonItems
    const filtered = query
      ? categoryFiltered.filter((item) =>
          [item.name, item.brand, item.category_name, formatExpiry(item.expiry_date), item.stock, item._daysLeft]
            .map((value) => String(value ?? '').toLocaleLowerCase())
            .some((value) => value.includes(query)),
        )
      : categoryFiltered

    const valueFor = (item: ExpiringSoonItem): string | number => {
      if (expiringSort.key === 'stock' || expiringSort.key === '_daysLeft') {
        return Number(item[expiringSort.key] || 0)
      }
      return String(item[expiringSort.key] ?? '').toLocaleLowerCase()
    }

    return [...filtered].sort((a, b) => {
      const aValue = valueFor(a)
      const bValue = valueFor(b)
      const comparison =
        typeof aValue === 'number' && typeof bValue === 'number'
          ? aValue - bValue
          : String(aValue).localeCompare(String(bValue), undefined, { numeric: true })
      return expiringSort.direction === 'asc' ? comparison : -comparison
    })
  }, [expiringCategoryFilter, expiringSearch, expiringSoonItems, expiringSort])

  const sortExpiringSoonBy = (key: ExpiringSoonSortKey) => {
    setExpiringSort((current) => ({
      key,
      direction: current.key === key && current.direction === 'asc' ? 'desc' : 'asc',
    }))
  }

  // ✅ NEW: ---- Expired Items ----
  const { expiredItems, expiredCount } = useMemo(() => {
    const items = (qInv.data || []) as Item[]
    const today = new Date()
    today.setHours(0, 0, 0, 0)

    function daysUntil(exp: string | null | undefined) {
      if (!exp) return Infinity
      const d = new Date(String(exp).length <= 10 ? `${exp}T00:00:00` : String(exp))
      if (isNaN(d.getTime())) return Infinity
      d.setHours(0, 0, 0, 0)
      return Math.ceil((d.getTime() - today.getTime()) / 86400000)
    }

    const expired = items
      .map((it): ExpiredItem => {
        const left = daysUntil(it.expiry_date)
        return { ...it, _daysLeft: left, _daysExpired: left === Infinity ? Infinity : Math.max(0, -left) }
      })
      .filter((it) => it._daysLeft < 0) // strictly before today
      .sort((a, b) => b._daysExpired - a._daysExpired)

    return { expiredItems: expired, expiredCount: expired.length }
  }, [qInv.data])

  const visibleExpiredItems = useMemo(() => {
    const query = expiredSearch.trim().toLocaleLowerCase()
    const categoryFiltered = expiredCategoryFilter
      ? expiredItems.filter(
          (item) => Number(item.category_id || 0) === Number(expiredCategoryFilter),
        )
      : expiredItems
    const filtered = query
      ? categoryFiltered.filter((item) =>
          [
            item.name,
            item.brand,
            item.category_name,
            formatExpiry(item.expiry_date),
            item.stock,
            item._daysExpired,
          ]
            .map((value) => String(value ?? '').toLocaleLowerCase())
            .some((value) => value.includes(query)),
        )
      : categoryFiltered

    const valueFor = (item: ExpiredItem): string | number => {
      if (expiredSort.key === 'stock' || expiredSort.key === '_daysExpired') {
        return Number(item[expiredSort.key] || 0)
      }
      return String(item[expiredSort.key] ?? '').toLocaleLowerCase()
    }

    return [...filtered].sort((a, b) => {
      const aValue = valueFor(a)
      const bValue = valueFor(b)
      const comparison =
        typeof aValue === 'number' && typeof bValue === 'number'
          ? aValue - bValue
          : String(aValue).localeCompare(String(bValue), undefined, { numeric: true })
      return expiredSort.direction === 'asc' ? comparison : -comparison
    })
  }, [expiredCategoryFilter, expiredItems, expiredSearch, expiredSort])

  const sortExpiredBy = (key: ExpiredSortKey) => {
    setExpiredSort((current) => ({
      key,
      direction: current.key === key && current.direction === 'asc' ? 'desc' : 'asc',
    }))
  }

  const displayInventoryTotalQty = qInventoryStats.data?.inventory_total_qty ?? inventoryTotalQty
  const displayInventoryTotalTypesAll = qInventoryStats.data?.inventory_total_types_all ?? inventoryTotalTypesAll
  const displayInventoryAvailableTypes = qInventoryStats.data?.inventory_available_types ?? inventoryAvailableTypes
  const displayZeroStockTypesCount = qInventoryStats.data?.zero_stock_types_count ?? zeroStockTypesCount
  const displayLowStockCount = qInventoryStats.data?.low_stock_count ?? lowStockCount
  const displayExpiringSoonCount = qInventoryStats.data?.expiring_soon_count ?? expiringSoonCount
  const displayExpiredCount = qInventoryStats.data?.expired_count ?? expiredCount

  const cardBase = {
    p: 2.5,
    borderRadius: 3,
    height: '100%',
    display: 'flex',
    flexDirection: 'column' as const,
    justifyContent: 'space-between',
    gap: 0.5,
    boxShadow: '0 18px 40px rgba(0,0,0,0.04)',
    bgcolor: 'rgba(255,255,255,0.96)',
    backdropFilter: 'blur(4px)',
  }

  // -------------------- Cashbook mutations --------------------
  const mAddCashbook = useMutation({
    mutationFn: () =>
      createCashbookEntry({
        entry_type: cbType,
        amount: Number(cbAmount || 0),
        note: cbNote?.trim() ? cbNote.trim() : undefined,
      }),
    onSuccess: () => {
      setCbAmount('')
      setCbNote('')
      setOpenCashbook(false)
      qc.invalidateQueries({ queryKey: ['dash-cashbook'] })
      qc.invalidateQueries({ queryKey: ['dash-cashbook-history'] })
      qc.invalidateQueries({ queryKey: ['dash-cashbook-history-summary'] })
    },
    onError: (err: RequestError) => {
      toast.push(String(err?.response?.data?.detail || err?.message || 'Failed to add cashbook entry'), 'error')
    },
  })

  function saveCashbookShortcut() {
    if (mAddCashbook.isPending) return
    if (Number(cbAmount || 0) <= 0) {
      toast.push('Enter an amount greater than 0 before saving', 'warning')
      return
    }
    mAddCashbook.mutate()
  }

  return (
    <Stack gap={2}>
      <Stack direction="row" alignItems="baseline" justifyContent="space-between" flexWrap="wrap" gap={1}>
        <Typography variant="h5" sx={{ fontWeight: 600 }}>
          Quick Overview
        </Typography>
      </Stack>

      <Grid container spacing={2} alignItems="stretch">
        {showMoneyCards && (
          <>
            <Grid item xs={12} sm={6} md={3}>
              <Paper sx={cardBase}>
                <Typography variant="subtitle2" color="text.secondary">
                  Billed Today
                </Typography>
                <Typography variant="h5" sx={{ fontWeight: 700 }}>
                  ₹{billedToday.toFixed(2)}
                </Typography>
                <Typography variant="caption" color="text.secondary">
                  Includes credit bills (this is billing value, not cash received)
                </Typography>
              </Paper>
            </Grid>

            <Grid item xs={12} sm={6} md={3}>
              <Paper
                sx={{
                  ...cardBase,
                  cursor: 'pointer',
                  '&:hover': { bgcolor: 'rgba(255,255,255,1)', boxShadow: '0 20px 45px rgba(0,0,0,0.06)' },
                }}
                onClick={() => setOpenCollectedBreakdown(true)}
              >
                <Typography variant="subtitle2" color="text.secondary">
                  Collected Today
                </Typography>
                <Typography variant="h5" sx={{ fontWeight: 700 }}>
                  ₹{collectedTodayTotal.toFixed(2)}
                </Typography>
                <Typography variant="caption" color="text.secondary">
                  Cash ₹{collectedTodayCash.toFixed(2)} • Online ₹{collectedTodayOnline.toFixed(2)}
                </Typography>
              </Paper>
            </Grid>

            <Grid item xs={12} sm={6} md={3}>
              <Paper sx={cardBase}>
                <Typography variant="subtitle2" color="text.secondary">
                  Credit Pending
                </Typography>
                <Typography variant="h5" sx={{ fontWeight: 700 }}>
                  ₹{creditPendingAllDates.toFixed(2)}
                </Typography>
                <Typography variant="caption" color="text.secondary">
                  Total outstanding (all dates)
                </Typography>
              </Paper>
            </Grid>

            <Grid item xs={12} sm={6} md={3}>
              <Paper sx={cardBase}>
                <Typography variant="subtitle2" color="text.secondary">
                  Sales Returns Today
                </Typography>
                <Typography variant="h5" sx={{ fontWeight: 700 }}>
                  ₹{(returnsTodayTotal + returnsTodayCredit).toFixed(2)}
                </Typography>
                <Typography variant="caption" color="text.secondary">
                  Refunds: Cash ₹{returnsTodayCash.toFixed(2)} • Online ₹{returnsTodayOnline.toFixed(2)} • Credit ₹{(returnsTodayCredit || 0).toFixed(2)}
                </Typography>
              </Paper>
            </Grid>

            {/* Cash Out Today */}
            <Grid item xs={12} sm={6} md={3}>
              <Paper sx={cardBase}>
                <Stack direction="row" alignItems="baseline" justifyContent="space-between">
                  <Typography variant="subtitle2" color="text.secondary">
                    Cash Out Today
                  </Typography>

                  <Stack direction="row" gap={1}>
                    <Button
                      size="small"
                      onClick={() => {
                        setHistFrom(from)
                        setHistTo(to)
                        setOpenCashbookHistory(true)
                      }}
                    >
                      History
                    </Button>
                    <Button size="small" onClick={() => setOpenCashbook(true)}>
                      Add
                    </Button>
                  </Stack>
                </Stack>

                <Typography variant="h5" sx={{ fontWeight: 700 }}>
                  ₹{cashOutTodayTotal.toFixed(2)}
                </Typography>

                <Stack direction="row" gap={1} flexWrap="wrap">
                  <Typography variant="caption" color="text.secondary">
                    Withdrawal ₹{cashOutTodayWithdrawals.toFixed(2)}
                  </Typography>
                  <Typography variant="caption" color="text.secondary">
                    •
                  </Typography>
                  <Typography variant="caption" color="text.secondary">
                    Expense ₹{cashOutTodayExpenses.toFixed(2)}
                  </Typography>
                </Stack>

                {/* Clear buttons intentionally removed (history delete is enough) */}
              </Paper>
            </Grid>

            {/* Net row */}
            <Grid item xs={12}>
              <Paper sx={{ ...cardBase, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                <Stack>
                  <Typography variant="subtitle2" color="text.secondary">
                    Net Today (Collected − Refunds − Cash Out)
                  </Typography>
                  <Typography variant="caption" color="text.secondary">
                    Helps you match cash drawer and online settlement for the day.
                  </Typography>
                </Stack>

                <Stack direction={{ xs: 'column', sm: 'row' }} gap={2} alignItems={{ sm: 'center' }}>
                  <Typography variant="body2">
                    Cash: <b>₹{netCashInHandToday.toFixed(2)}</b>
                  </Typography>
                  <Typography variant="body2">
                    Online: <b>₹{netOnlineToday.toFixed(2)}</b>
                  </Typography>
                  <Typography variant="body2">
                    Total: <b>₹{netTotalToday.toFixed(2)}</b>
                  </Typography>
                </Stack>
              </Paper>
            </Grid>
          </>
        )}

        {/* Always visible cards */}
        {/* ✅ Inventory card clickable -> show zero stock items */}
        <Grid item xs={12} sm={6} md={3}>
          <Tooltip title="Click to view zero stock items">
            <Paper
              sx={{
                ...cardBase,
                cursor: displayZeroStockTypesCount > 0 ? 'pointer' : 'default',
                '&:hover':
                  displayZeroStockTypesCount > 0
                    ? { bgcolor: 'rgba(255,255,255,1)', boxShadow: '0 20px 45px rgba(0,0,0,0.06)' }
                    : undefined,
              }}
              onClick={() => {
                if (displayZeroStockTypesCount > 0) setOpenZeroStock(true)
              }}
            >
              <Typography variant="subtitle2" color="text.secondary">
                Inventory
              </Typography>

              <Typography variant="h5" sx={{ fontWeight: 700 }}>
                {`${displayInventoryTotalQty} qty`}
              </Typography>

              <Typography variant="caption" color="text.secondary" fontSize={15}>
                Total {displayInventoryTotalTypesAll} • Types available {displayInventoryAvailableTypes}
              </Typography>

              <Typography variant="caption" color="text.secondary" fontSize={12.5}>
                Zero stock items: {displayZeroStockTypesCount}
              </Typography>
            </Paper>
          </Tooltip>
        </Grid>

        <Grid item xs={12} sm={6} md={3}>
          <Tooltip title="Click to view low stock details">
            <Paper
              sx={{
                ...cardBase,
                cursor: 'pointer',
                '&:hover': { bgcolor: 'rgba(255,255,255,1)', boxShadow: '0 20px 45px rgba(0,0,0,0.06)' },
              }}
              onClick={() => setOpenLow(true)}
            >
              <Typography variant="subtitle2" color="text.secondary">
                Low Stock
              </Typography>
              <Typography variant="h5" sx={{ fontWeight: 700 }}>
                {displayLowStockCount} items
              </Typography>
            </Paper>
          </Tooltip>
        </Grid>

        <Grid item xs={12} sm={6} md={3}>
          <Tooltip title={`Items expiring within ${EXPIRY_WINDOW_DAYS} days`}>
            <Paper
              sx={{
                ...cardBase,
                cursor: 'pointer',
                '&:hover': { bgcolor: 'rgba(255,255,255,1)', boxShadow: '0 20px 45px rgba(0,0,0,0.06)' },
              }}
              onClick={() => setOpenExp(true)}
            >
              <Typography variant="subtitle2" color="text.secondary">
                Expiring Soon
              </Typography>
              <Typography variant="h5" sx={{ fontWeight: 700 }}>
                {displayExpiringSoonCount} items
              </Typography>
            </Paper>
          </Tooltip>
        </Grid>

        {/* ✅ NEW CARD: Expired Items (after Expiring Soon) */}
        <Grid item xs={12} sm={6} md={3}>
          <Tooltip title="Click to view expired items">
            <Paper
              sx={{
                ...cardBase,
                cursor: 'pointer',
                '&:hover': { bgcolor: 'rgba(255,255,255,1)', boxShadow: '0 20px 45px rgba(0,0,0,0.06)' },
              }}
              onClick={() => setOpenExpired(true)}
            >
              <Typography variant="subtitle2" color="text.secondary">
                Expired Items
              </Typography>
              <Typography variant="h5" sx={{ fontWeight: 700 }}>
                {displayExpiredCount} items
              </Typography>
            </Paper>
          </Tooltip>
        </Grid>
      </Grid>

      {/* ✅ Zero Stock dialog with pagination */}
      <Dialog open={openZeroStock} onClose={() => setOpenZeroStock(false)} fullWidth maxWidth="sm">
        <DialogTitle>Zero Stock Items</DialogTitle>
        <DialogContent>
          {!Array.isArray(qInv.data) ? (
            <Typography color="text.secondary" p={1}>
              Fetching zero stock list...
            </Typography>
          ) : zeroStockTypesList.length === 0 ? (
            <Typography color="text.secondary" p={1}>
              No zero stock items.
            </Typography>
          ) : (
            <>
              <TableContainer sx={{ maxHeight: 360, borderRadius: 1, border: '1px solid rgba(0,0,0,0.08)' }}>
                <Table size="small" stickyHeader>
                  <TableHead>
                    <TableRow>
                      <TableCell>Name</TableCell>
                      <TableCell>Brand</TableCell>
                      <TableCell align="right">Stock</TableCell>
                    </TableRow>
                  </TableHead>

                  <TableBody>
                    {zeroPagedList.map((it) => (
                      <TableRow key={it._key} hover>
                        <TableCell>{it.name}</TableCell>
                        <TableCell>{it.brand || '-'}</TableCell>
                        <TableCell align="right" sx={{ color: 'error.main', fontWeight: 800 }}>
                          0
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </TableContainer>

              <TablePagination
                component="div"
                count={zeroStockTypesList.length}
                page={zeroPage}
                onPageChange={(_, nextPage) => setZeroPage(nextPage)}
                rowsPerPage={zeroRowsPerPage}
                onRowsPerPageChange={(e) => {
                  setZeroRowsPerPage(Number(e.target.value))
                  setZeroPage(0)
                }}
                rowsPerPageOptions={[5, 10, 25, 50]}
              />
            </>
          )}

          <Stack direction="row" justifyContent="flex-end" gap={1} p={1}>
  <Button
    variant="outlined"
    onClick={() => {
      qc.invalidateQueries({ queryKey: ['dash-inventory-stats'] })
      qc.invalidateQueries({ queryKey: ['dash-inventory'] })
    }}
  >
    Refresh
  </Button>

  <Button onClick={() => setOpenZeroStock(false)}>Close</Button>
</Stack>
        </DialogContent>
      </Dialog>

      {/* Cashbook Add Dialog */}
      <Dialog open={openCashbook} onClose={() => setOpenCashbook(false)} fullWidth maxWidth="xs">
        <DialogTitle>Add Cashbook Entry</DialogTitle>
        <DialogContent>
          <Stack spacing={1.5} mt={1}>
            <TextField
              select
              label="Type"
              value={cbType}
              onChange={(e) => setCbType((e.target.value as any) || 'EXPENSE')}
              fullWidth
            >
              <MenuItem value="RECEIPT">Receipt (Cash received)</MenuItem>
              <MenuItem value="EXPENSE">Expense (Tea, etc.)</MenuItem>
              <MenuItem value="WITHDRAWAL">Withdrawal (Cash taken out)</MenuItem>
            </TextField>

            <TextField
              label="Amount"
              type="number"
              value={cbAmount}
              onChange={(e) => setCbAmount(e.target.value)}
              fullWidth
              inputProps={{ min: 0, step: '0.01' }}
            />

            <TextField label="Note (optional)" value={cbNote} onChange={(e) => setCbNote(e.target.value)} fullWidth />

            <Stack direction="row" justifyContent="flex-end" gap={1} mt={1}>
              <Button onClick={() => setOpenCashbook(false)}>Cancel</Button>
              <Button variant="contained" onClick={saveCashbookShortcut} disabled={mAddCashbook.isPending}>
                {mAddCashbook.isPending ? 'Saving...' : 'Save'}
              </Button>
            </Stack>
          </Stack>
        </DialogContent>
      </Dialog>

      {/* Cashbook History Dialog */}
      <Dialog open={openCashbookHistory} onClose={() => setOpenCashbookHistory(false)} fullWidth maxWidth="md">
        <DialogTitle>Withdrawals / Expenses History</DialogTitle>
        <DialogContent>
          <Stack spacing={2} mt={1}>
            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
              <TextField
                label="From"
                type="date"
                value={histFrom}
                onChange={(e) => setHistFrom(e.target.value)}
                InputLabelProps={{ shrink: true }}
                fullWidth
              />
              <TextField
                label="To"
                type="date"
                value={histTo}
                onChange={(e) => setHistTo(e.target.value)}
                InputLabelProps={{ shrink: true }}
                fullWidth
              />
            </Stack>

            <Paper sx={{ p: 1.5, borderRadius: 2, bgcolor: 'rgba(255,255,255,0.92)' }}>
              <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2} justifyContent="space-between">
                <Typography variant="body2">
                  Total: <b>₹{to2(qCashbookHistorySummary.data?.cash_out).toFixed(2)}</b>
                </Typography>
                <Typography variant="body2">
                  Withdrawals: <b>₹{to2(qCashbookHistorySummary.data?.withdrawals).toFixed(2)}</b>
                </Typography>
                <Typography variant="body2">
                  Expenses: <b>₹{to2(qCashbookHistorySummary.data?.expenses).toFixed(2)}</b>
                </Typography>
                <Typography variant="body2">
                  Count: <b>{qCashbookHistorySummary.data?.count ?? 0}</b>
                </Typography>
              </Stack>
            </Paper>

            {qCashbookHistory.isLoading ? (
              <Typography color="text.secondary">Loading…</Typography>
            ) : (qCashbookHistory.data || []).length === 0 ? (
              <Typography color="text.secondary">No entries in selected range.</Typography>
            ) : (
              <Table size="small">
                <TableHead>
                  <TableRow>
                    <TableCell>Date/Time</TableCell>
                    <TableCell>Type</TableCell>
                    <TableCell>Note</TableCell>
                    <TableCell align="right">Amount</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {(qCashbookHistory.data as CashbookEntry[]).map((r) => (
                    <TableRow key={r.id}>
                      <TableCell>{String(r.created_at).replace('T', ' ')}</TableCell>
                      <TableCell>{r.entry_type}</TableCell>
                      <TableCell>{r.note || '-'}</TableCell>
                      <TableCell align="right">₹{to2(r.amount).toFixed(2)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}

            <Stack direction="row" justifyContent="flex-end" mt={1}>
              <Button onClick={() => setOpenCashbookHistory(false)}>Close</Button>
            </Stack>
          </Stack>
        </DialogContent>
      </Dialog>

      {/* Collected Today breakdown dialog */}
      <Dialog open={openCollectedBreakdown} onClose={() => setOpenCollectedBreakdown(false)} fullWidth maxWidth="xs">
        <DialogTitle>Collected Today (Breakdown)</DialogTitle>
        <DialogContent>
          <Stack spacing={1.5} mt={1}>
            <Stack direction="row" justifyContent="space-between">
              <Typography variant="body2" color="text.secondary">
                Cash
              </Typography>
              <Typography variant="body2" sx={{ fontWeight: 700 }}>
                ₹{collectedTodayCash.toFixed(2)}
              </Typography>
            </Stack>

            <Stack direction="row" justifyContent="space-between">
              <Typography variant="body2" color="text.secondary">
                Online
              </Typography>
              <Typography variant="body2" sx={{ fontWeight: 700 }}>
                ₹{collectedTodayOnline.toFixed(2)}
              </Typography>
            </Stack>

            <Divider />

            <Stack direction="row" justifyContent="space-between">
              <Typography variant="body2" color="text.secondary">
                Total Collected
              </Typography>
              <Typography variant="body2" sx={{ fontWeight: 800 }}>
                ₹{collectedTodayTotal.toFixed(2)}
              </Typography>
            </Stack>

            <Stack direction="row" justifyContent="space-between" mt={1}>
              <Typography variant="body2" color="text.secondary">
                Sales Returns Today (Refunds)
              </Typography>
              <Typography variant="body2" sx={{ fontWeight: 700 }}>
                ₹{returnsTodayTotal.toFixed(2)}
              </Typography>
            </Stack>

            <Stack direction="row" justifyContent="space-between" mt={1}>
              <Typography variant="body2" color="text.secondary">
                Sales Returns Today (Refunds + Credit)
              </Typography>
              <Typography variant="body2" sx={{ fontWeight: 700 }}>
                ₹{(returnsTodayTotal + returnsTodayCredit).toFixed(2)}
              </Typography>
            </Stack>

            <Stack direction="row" justifyContent="space-between">
              <Typography variant="body2" color="text.secondary">
                Cash Out Today
              </Typography>
              <Typography variant="body2" sx={{ fontWeight: 700 }}>
                ₹{cashOutTodayTotal.toFixed(2)}
              </Typography>
            </Stack>

            <Stack direction="row" justifyContent="space-between">
              <Typography variant="body2" color="text.secondary">
                Net (Collected − Refunds − Cash Out)
              </Typography>
              <Typography variant="body2" sx={{ fontWeight: 800 }}>
                ₹{netTotalToday.toFixed(2)}
              </Typography>
            </Stack>
          </Stack>

          <Stack alignItems="flex-end" mt={2}>
            <Button onClick={() => setOpenCollectedBreakdown(false)}>Close</Button>
          </Stack>
        </DialogContent>
      </Dialog>

      {/* Low Stock dialog */}
      <Dialog open={openLow} onClose={() => setOpenLow(false)} fullWidth maxWidth="sm">
        <DialogTitle>Low Stock Items (≤ {LOW_STOCK_THRESH})</DialogTitle>
        <DialogContent>
          {!Array.isArray(qInv.data) ? (
            <Typography color="text.secondary" p={1}>
              Fetching low stock list...
            </Typography>
          ) : lowStockItems.length === 0 ? (
            <Typography color="text.secondary" p={1}>
              All items are sufficiently stocked.
            </Typography>
          ) : (
            <Table size="small">
              <TableHead>
                <TableRow>
                  <TableCell>Name</TableCell>
                  <TableCell>Brand</TableCell>
                  <TableCell align="right">Stock</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {lowStockItems.map((it) => (
                  <TableRow key={it._key}>
                    <TableCell>{it.name}</TableCell>
                    <TableCell>{it.brand || '-'}</TableCell>
                    <TableCell align="right" sx={{ color: 'error.main' }}>
                      {it.stock}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          <Stack alignItems="flex-end" p={1}>
            <Button onClick={() => setOpenLow(false)}>Close</Button>
          </Stack>
        </DialogContent>
      </Dialog>

      {/* Expiring Soon dialog */}
      <Dialog open={openExp} onClose={() => setOpenExp(false)} fullWidth maxWidth="md">
        <DialogTitle>Expiring Soon (≤ {EXPIRY_WINDOW_DAYS} days)</DialogTitle>
        <DialogContent>
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5} sx={{ my: 1 }}>
            <TextField
              fullWidth
              size="small"
              label="Search expiring products"
              placeholder="Search by name, brand, category, expiry, or quantity"
              value={expiringSearch}
              onChange={(event) => setExpiringSearch(event.target.value)}
            />
            <TextField
              select
              size="small"
              label="Category"
              value={expiringCategoryFilter}
              onChange={(event) => setExpiringCategoryFilter(event.target.value)}
              sx={{ minWidth: { sm: 210 } }}
            >
              <MenuItem value="">All Categories</MenuItem>
              {(qExpiringCategories.data || []).map((category) => (
                <MenuItem key={category.id} value={String(category.id)}>
                  {category.name}
                </MenuItem>
              ))}
            </TextField>
          </Stack>
          {!Array.isArray(qInv.data) ? (
            <Typography color="text.secondary" p={1}>
              Fetching expiry list...
            </Typography>
          ) : expiringSoonItems.length === 0 ? (
            <Typography color="text.secondary" p={1}>
              No items expiring soon.
            </Typography>
          ) : visibleExpiringSoonItems.length === 0 ? (
            <Typography color="text.secondary" p={1}>
              No expiring products match your search.
            </Typography>
          ) : (
            <TableContainer>
              <Table size="small">
                <TableHead>
                  <TableRow>
                    {EXPIRING_SOON_COLUMNS.map(({ key, label, align }) => (
                      <TableCell key={key} align={align || 'left'}>
                        <TableSortLabel
                          active={expiringSort.key === key}
                          direction={expiringSort.key === key ? expiringSort.direction : 'asc'}
                          onClick={() => sortExpiringSoonBy(key)}
                        >
                          {label}
                        </TableSortLabel>
                      </TableCell>
                    ))}
                  </TableRow>
                </TableHead>
                <TableBody>
                  {visibleExpiringSoonItems.map((it) => (
                    <TableRow key={it.id}>
                      <TableCell>{it.name}</TableCell>
                      <TableCell>{it.brand || '-'}</TableCell>
                      <TableCell>{it.category_name || '-'}</TableCell>
                      <TableCell>{formatExpiry(it.expiry_date)}</TableCell>
                      <TableCell>{it.stock}</TableCell>
                      <TableCell align="right" sx={{ fontWeight: 700 }}>
                        {it._daysLeft}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableContainer>
          )}
          <Stack alignItems="flex-end" p={1}>
            <Button onClick={() => setOpenExp(false)}>Close</Button>
          </Stack>
        </DialogContent>
      </Dialog>

      {/* ✅ NEW: Expired Items dialog */}
      <Dialog open={openExpired} onClose={() => setOpenExpired(false)} fullWidth maxWidth="md">
        <DialogTitle>Expired Items</DialogTitle>
        <DialogContent>
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5} sx={{ my: 1 }}>
            <TextField
              fullWidth
              size="small"
              label="Search expired products"
              placeholder="Search by name, brand, category, expiry, or quantity"
              value={expiredSearch}
              onChange={(event) => setExpiredSearch(event.target.value)}
            />
            <TextField
              select
              size="small"
              label="Category"
              value={expiredCategoryFilter}
              onChange={(event) => setExpiredCategoryFilter(event.target.value)}
              sx={{ minWidth: { sm: 210 } }}
            >
              <MenuItem value="">All Categories</MenuItem>
              {(qExpiringCategories.data || []).map((category) => (
                <MenuItem key={category.id} value={String(category.id)}>
                  {category.name}
                </MenuItem>
              ))}
            </TextField>
          </Stack>
          {!Array.isArray(qInv.data) ? (
            <Typography color="text.secondary" p={1}>
              Fetching expired items...
            </Typography>
          ) : expiredItems.length === 0 ? (
            <Typography color="text.secondary" p={1}>
              No expired items.
            </Typography>
          ) : visibleExpiredItems.length === 0 ? (
            <Typography color="text.secondary" p={1}>
              No expired products match your search.
            </Typography>
          ) : (
            <TableContainer>
              <Table size="small">
                <TableHead>
                  <TableRow>
                    {EXPIRED_COLUMNS.map(({ key, label, align }) => (
                      <TableCell key={key} align={align || 'left'}>
                        <TableSortLabel
                          active={expiredSort.key === key}
                          direction={expiredSort.key === key ? expiredSort.direction : 'asc'}
                          onClick={() => sortExpiredBy(key)}
                        >
                          {label}
                        </TableSortLabel>
                      </TableCell>
                    ))}
                  </TableRow>
                </TableHead>
                <TableBody>
                  {visibleExpiredItems.map((it) => (
                    <TableRow key={it.id}>
                      <TableCell>{it.name}</TableCell>
                      <TableCell>{it.brand || '-'}</TableCell>
                      <TableCell>{it.category_name || '-'}</TableCell>
                      <TableCell>{formatExpiry(it.expiry_date)}</TableCell>
                      <TableCell>{it.stock}</TableCell>
                      <TableCell align="right" sx={{ fontWeight: 700, color: 'error.main' }}>
                        {it._daysExpired}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableContainer>
          )}
          <Stack alignItems="flex-end" p={1}>
            <Button onClick={() => setOpenExpired(false)}>Close</Button>
          </Stack>
        </DialogContent>
      </Dialog>
    </Stack>
  )
}
