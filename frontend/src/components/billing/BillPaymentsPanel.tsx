import { useMemo, useState } from 'react'
import {
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  MenuItem,
  Tooltip,
  Stack,
  TextField,
  Typography,
} from '@mui/material'
import CloseIcon from '@mui/icons-material/Close'
import DeleteIcon from '@mui/icons-material/Delete'
import EditOutlinedIcon from '@mui/icons-material/EditOutlined'
import RestoreIcon from '@mui/icons-material/Restore'
import ReplyIcon from '@mui/icons-material/Reply'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  editBillPayment,
  getBill,
  listBillPayments,
  receivePayment,
  recoverBillPayment,
  undoBillPayment,
  type BillPaymentRow,
} from '../../services/billing'
import { refundPartyAdvance } from '../../services/parties'
import { todayRange } from '../../lib/date'
import BillSupplyPrintButton from './BillSupplyPrintButton'

function money(n: number | string | undefined | null) {
  return Number(n || 0).toFixed(2)
}

function round2(n: number) {
  return Math.round(n * 100) / 100
}

type Props = {
  hidePrint?: boolean
  bill: any
  onBillUpdated?: (bill: any) => void | Promise<void>
}

export default function BillPaymentsPanel({ bill, onBillUpdated, hidePrint }: Props) {
  const { from: todayFrom } = todayRange()
  const queryClient = useQueryClient()
  const [openPayDlg, setOpenPayDlg] = useState(false)
  const [payMode, setPayMode] = useState<'cash' | 'online' | 'split'>('cash')
  const [cash, setCash] = useState<number | ''>('')
  const [online, setOnline] = useState<number | ''>('')
  const [note, setNote] = useState('')
  const [paymentDate, setPaymentDate] = useState(todayFrom)
  const [editPaymentRow, setEditPaymentRow] = useState<BillPaymentRow | null>(null)
  const [deletePaymentRow, setDeletePaymentRow] = useState<BillPaymentRow | null>(null)
  const [recoverPaymentRow, setRecoverPaymentRow] = useState<BillPaymentRow | null>(null)
  const [returnAdvanceRow, setReturnAdvanceRow] = useState<BillPaymentRow | null>(null)
  const [returnBook, setReturnBook] = useState<'CASH' | 'BANK' | 'SPLIT'>('CASH')
  const [returnBankMode, setReturnBankMode] = useState<'UPI' | 'NEFT' | 'RTGS' | 'IMPS'>('UPI')
  const [returnAmount, setReturnAmount] = useState<number | ''>('')
  const [returnCashAmount, setReturnCashAmount] = useState<number | ''>('')
  const [returnDate, setReturnDate] = useState(todayFrom)
  const [returnNote, setReturnNote] = useState('')

  const qPayments = useQuery({
    queryKey: ['bill-payments-panel', bill?.id],
    queryFn: () => listBillPayments(Number(bill.id)),
    enabled: Boolean(bill?.id),
  })

  const payPending = useMemo(
    () => round2(Math.max(0, Number(bill?.total_amount || 0) - Number(bill?.paid_amount || 0) - Number(bill?.writeoff_amount || 0))),
    [bill]
  )

  const payments = Array.isArray(qPayments.data) ? qPayments.data : []
  const activePayments = useMemo(() => payments.filter((p) => !p?.is_deleted), [payments])
  const deletedPayments = useMemo(() => payments.filter((p) => p?.is_deleted), [payments])

  function invalidatePaymentConsumers() {
    queryClient.invalidateQueries({ queryKey: ['customer-ledger'] })
    queryClient.invalidateQueries({ queryKey: ['customer-open-bills'] })
    queryClient.invalidateQueries({ queryKey: ['customer-receipts'] })
    queryClient.invalidateQueries({ queryKey: ['customer-parties'] })
    queryClient.invalidateQueries({ queryKey: ['customer-receipt-adjustments'] })
    queryClient.invalidateQueries({ queryKey: ['customer-ledger-bill-payments'] })
    queryClient.invalidateQueries({ queryKey: ['credit-bills'] })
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
    queryClient.invalidateQueries({ queryKey: ['accounting-vouchers'] })
  }

  async function syncBillAndPayments() {
    if (!bill?.id) return
    const nextBill = await getBill(Number(bill.id))
    await qPayments.refetch()
    await onBillUpdated?.(nextBill)
    invalidatePaymentConsumers()
  }

  function resetPayForm() {
    setPayMode('cash')
    setCash('')
    setOnline('')
    setNote('')
    setPaymentDate(todayFrom)
  }

  function paymentDateOnly(raw: any) {
    const s = String(raw || '')
    return s.length >= 10 ? s.slice(0, 10) : todayFrom
  }

  function openReceivePayment() {
    resetPayForm()
    setOpenPayDlg(true)
  }

  function openEditPayment(payment: BillPaymentRow) {
    setEditPaymentRow(payment)
    setPayMode((payment?.mode as any) || 'cash')
    setCash(Number(payment?.cash_amount || 0) || '')
    setOnline(Number(payment?.online_amount || 0) || '')
    setNote(payment?.note || '')
    setPaymentDate(paymentDateOnly(payment?.received_at))
  }

  function isPartyReceiptPayment(payment: BillPaymentRow) {
    return Boolean(payment?.is_receipt_managed) || /^party receipt #/i.test(String(payment?.note || '').trim())
  }

  function isInitialBillPayment(payment: BillPaymentRow) {
    return String(payment?.note || '').trim().toLowerCase() === 'auto: payment at bill creation'
  }

  function handleSplitCash(raw: string) {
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

  function handleSplitOnline(raw: string) {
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
      if (!bill?.id) throw new Error('Bill missing')
      const cashAmt = Number(cash || 0)
      const onlineAmt = Number(online || 0)

      if (payMode === 'cash' && onlineAmt !== 0) throw new Error('Online must be 0 for cash mode')
      if (payMode === 'online' && cashAmt !== 0) throw new Error('Cash must be 0 for online mode')
      if (payMode !== 'split' && cashAmt + onlineAmt <= 0) throw new Error('Amount must be > 0')
      if (payMode === 'split' && cashAmt + onlineAmt <= 0) throw new Error('Split must have some amount')

      return receivePayment(Number(bill.id), {
        mode: payMode,
        cash_amount: cashAmt,
        online_amount: onlineAmt,
        note: note || undefined,
        payment_date: paymentDate || undefined,
      })
    },
    onSuccess: async () => {
      setOpenPayDlg(false)
      resetPayForm()
      await syncBillAndPayments()
    },
  })

  const mEditPay = useMutation({
    mutationFn: async () => {
      if (!bill?.id || !editPaymentRow?.id) throw new Error('Payment missing')
      const cashAmt = Number(cash || 0)
      const onlineAmt = Number(online || 0)

      if (payMode === 'cash' && onlineAmt !== 0) throw new Error('Online must be 0 for cash mode')
      if (payMode === 'online' && cashAmt !== 0) throw new Error('Cash must be 0 for online mode')
      if (payMode !== 'split' && cashAmt + onlineAmt <= 0) throw new Error('Amount must be > 0')
      if (payMode === 'split' && cashAmt + onlineAmt <= 0) throw new Error('Split must have some amount')

      return editBillPayment(Number(bill.id), Number(editPaymentRow.id), {
        mode: payMode,
        cash_amount: cashAmt,
        online_amount: onlineAmt,
        note: note || undefined,
        payment_date: paymentDate || undefined,
      })
    },
    onSuccess: async () => {
      setEditPaymentRow(null)
      resetPayForm()
      await syncBillAndPayments()
    },
  })

  const mDeletePay = useMutation({
    mutationFn: async () => {
      if (!bill?.id || !deletePaymentRow?.id) throw new Error('Payment missing')
      return undoBillPayment(Number(bill.id), Number(deletePaymentRow.id))
    },
    onSuccess: async () => {
      setDeletePaymentRow(null)
      await syncBillAndPayments()
    },
  })

  const mRecoverPay = useMutation({
    mutationFn: async () => {
      if (!bill?.id || !recoverPaymentRow?.id) throw new Error('Payment missing')
      return recoverBillPayment(Number(bill.id), Number(recoverPaymentRow.id))
    },
    onSuccess: async () => {
      setRecoverPaymentRow(null)
      await syncBillAndPayments()
    },
  })

  const mReturnAdvance = useMutation({
    mutationFn: async () => {
      if (!returnAdvanceRow?.receipt_party_id || !returnAdvanceRow?.receipt_id) throw new Error('Customer advance receipt is missing')
      const amount = round2(Number(returnAmount || 0))
      const available = round2(Number(returnAdvanceRow.receipt_unallocated_amount || 0))
      if (amount <= 0) throw new Error('Return amount must be greater than 0')
      if (amount > available + 0.0001) throw new Error(`Return amount cannot exceed Rs.${money(available)}`)
      const cashAmount = returnBook === 'CASH' ? amount : returnBook === 'SPLIT' ? round2(Number(returnCashAmount || 0)) : 0
      const bankAmount = returnBook === 'BANK' ? amount : returnBook === 'SPLIT' ? round2(amount - cashAmount) : 0
      if (returnBook === 'SPLIT' && (cashAmount <= 0 || bankAmount <= 0)) throw new Error('Split return requires both cash and bank amounts')
      return refundPartyAdvance(Number(returnAdvanceRow.receipt_party_id), Number(returnAdvanceRow.receipt_id), {
        book: returnBook,
        amount,
        cash_amount: cashAmount,
        bank_amount: bankAmount,
        refund_date: returnDate || undefined,
        bank_mode: returnBook === 'BANK' ? returnBankMode : undefined,
        note: returnNote.trim() || `Advance returned for Bill #${bill?.bill_number || bill?.id}`,
      })
    },
    onSuccess: async () => {
      setReturnAdvanceRow(null)
      setReturnAmount('')
      setReturnNote('')
      await syncBillAndPayments()
    },
  })

  function openReturnAdvance(payment: BillPaymentRow) {
    setReturnAdvanceRow(payment)
    setReturnBook('CASH')
    setReturnBankMode('UPI')
    setReturnAmount(round2(Number(payment.receipt_unallocated_amount || 0)))
    setReturnCashAmount('')
    setReturnDate(todayFrom)
    setReturnNote('')
  }

  function mutationError(error: unknown, fallback: string) {
    const candidate = error as { response?: { data?: { detail?: string } }; message?: string }
    return candidate?.response?.data?.detail || candidate?.message || fallback
  }

  return (
    <>
      <Stack direction={{ xs: 'column', sm: 'row' }} justifyContent="space-between" alignItems={{ xs: 'stretch', sm: 'center' }} gap={1}>
        <Typography variant="subtitle1">Payment History</Typography>
        <Stack direction={{ xs: 'column', sm: 'row' }} alignItems={{ xs: 'stretch', sm: 'center' }} justifyContent="flex-end" gap={1}>
          {!hidePrint && <BillSupplyPrintButton bill={bill} />}
          {!bill?.is_deleted ? (
            payPending > 0.0001 ? (
              <Button variant="contained" onClick={openReceivePayment} disabled={mPay.isPending}>
                Receive Payment
              </Button>
            ) : (
              <Typography variant="body2" color="text.secondary">
                Bill fully paid
              </Typography>
            )
          ) : null}
        </Stack>
      </Stack>
      {qPayments.isLoading ? (
        <Typography color="text.secondary">Loading payments…</Typography>
      ) : (
        <Box sx={{ overflowX: 'auto' }}>
          <table className="table">
            <thead>
              <tr>
                <th style={{ width: 120 }}>Date</th>
                <th>Mode</th>
                <th>Cash</th>
                <th>Online</th>
                <th>Credit</th>
                <th>Status</th>
                <th style={{ minWidth: 220 }}>Note</th>
                <th style={{ width: 92 }}></th>
              </tr>
            </thead>
            <tbody>
              {activePayments.map((p) => {
                const managedByReceipt = isPartyReceiptPayment(p)
                return (
                  <tr key={p.id}>
                    <td style={{ maxWidth: 120, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {p.received_at ? String(p.received_at).slice(0, 10) : '-'}
                    </td>
                    <td>{p.mode || '-'}</td>
                    <td>{money(p.cash_amount)}</td>
                    <td>{money(p.online_amount)}</td>
                    <td>{money(p.credit_amount)}</td>
                    <td>{managedByReceipt ? 'Receipt' : 'Active'}</td>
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
                        <Tooltip title={isInitialBillPayment(p) ? 'Use Edit Bill to change the initial settlement' : 'Edit payment'} arrow>
                          <span>
                            <IconButton size="small" onClick={() => openEditPayment(p)} disabled={managedByReceipt || isInitialBillPayment(p) || bill?.is_deleted || mEditPay.isPending || mDeletePay.isPending || mRecoverPay.isPending} color="primary" sx={{ p: 0.25 }}>
                              <EditOutlinedIcon fontSize="small" />
                            </IconButton>
                          </span>
                        </Tooltip>
                        {managedByReceipt && Number(p.receipt_unallocated_amount || 0) > 0.0001 ? (
                          <Tooltip title={`Return Rs.${money(p.receipt_unallocated_amount)} customer advance`} arrow>
                            <span>
                              <IconButton size="small" onClick={() => openReturnAdvance(p)} disabled={bill?.is_deleted || mReturnAdvance.isPending} color="warning" sx={{ p: 0.25 }}>
                                <ReplyIcon fontSize="small" />
                              </IconButton>
                            </span>
                          </Tooltip>
                        ) : null}
                        <Tooltip title="Delete payment" arrow>
                          <span>
                            <IconButton size="small" onClick={() => setDeletePaymentRow(p)} disabled={bill?.is_deleted || mEditPay.isPending || mDeletePay.isPending || mRecoverPay.isPending} color="error" sx={{ p: 0.25 }}>
                              <DeleteIcon fontSize="small" />
                            </IconButton>
                          </span>
                        </Tooltip>
                      </Box>
                    </td>
                  </tr>
                )
              })}
              {deletedPayments.map((p) => {
                return (
                  <tr key={p.id} style={{ opacity: 0.72 }}>
                    <td style={{ maxWidth: 120, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {p.received_at ? String(p.received_at).slice(0, 10) : '-'}
                    </td>
                    <td>{p.mode || '-'}</td>
                    <td>{money(p.cash_amount)}</td>
                    <td>{money(p.online_amount)}</td>
                    <td>{money(p.credit_amount)}</td>
                    <td>
                      Deleted{p.deleted_at ? ` ${String(p.deleted_at).slice(0, 10)}` : ''}
                    </td>
                    <td style={{ minWidth: 220 }}>{p.note || ''}</td>
                    <td align="right">
                      <Tooltip title="Recover payment" arrow>
                        <span>
                          <IconButton size="small" onClick={() => setRecoverPaymentRow(p)} disabled={bill?.is_deleted || mEditPay.isPending || mDeletePay.isPending || mRecoverPay.isPending} color="primary" sx={{ p: 0.25 }}>
                            <RestoreIcon fontSize="small" />
                          </IconButton>
                        </span>
                      </Tooltip>
                    </td>
                  </tr>
                )
              })}
              {payments.length === 0 && (
                <tr>
                  <td colSpan={8}>
                    <Box p={2} color="text.secondary">
                      No payments yet.
                    </Box>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </Box>
      )}

      <Dialog open={Boolean(editPaymentRow)} onClose={() => !mEditPay.isPending && setEditPaymentRow(null)} fullWidth maxWidth="sm">
        <DialogTitle sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          Edit Payment
          <IconButton onClick={() => !mEditPay.isPending && setEditPaymentRow(null)} size="small">
            <CloseIcon />
          </IconButton>
        </DialogTitle>
        <DialogContent dividers>
          <Stack gap={2}>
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
              <TextField label="Cash Amount" type="number" value={cash} onChange={(e) => setCash(e.target.value === '' ? '' : Number(e.target.value))} />
            )}
            {(payMode === 'online' || payMode === 'split') && (
              <TextField label="Online Amount" type="number" value={online} onChange={(e) => setOnline(e.target.value === '' ? '' : Number(e.target.value))} />
            )}
            <TextField label="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
            <TextField label="Payment Date" type="date" value={paymentDate} onChange={(e) => setPaymentDate(e.target.value)} InputLabelProps={{ shrink: true }} />
            <Box textAlign="right">
              <Button variant="contained" onClick={() => mEditPay.mutate()} disabled={mEditPay.isPending}>
                Save Changes
              </Button>
            </Box>
            {mEditPay.isError ? (
              <Typography color="error">{(mEditPay.error as any)?.message || 'Edit failed'}</Typography>
            ) : null}
          </Stack>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(deletePaymentRow)} onClose={() => !mDeletePay.isPending && setDeletePaymentRow(null)} fullWidth maxWidth="xs">
        <DialogTitle sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          Delete Payment
          <IconButton onClick={() => !mDeletePay.isPending && setDeletePaymentRow(null)} size="small">
            <CloseIcon />
          </IconButton>
        </DialogTitle>
        <DialogContent dividers>
          <Stack gap={2}>
            <Typography>
              Payment #{deletePaymentRow?.id} for Rs.{money(Number(deletePaymentRow?.cash_amount || 0) + Number(deletePaymentRow?.online_amount || 0) + Number(deletePaymentRow?.credit_amount || 0))}
            </Typography>
            <Typography variant="body2" color="text.secondary">
              The bill payment status will be recalculated.
            </Typography>
            <Box textAlign="right">
              <Button color="error" variant="contained" onClick={() => mDeletePay.mutate()} disabled={mDeletePay.isPending}>
                Delete Payment
              </Button>
            </Box>
            {mDeletePay.isError ? (
              <Typography color="error">{(mDeletePay.error as any)?.message || 'Delete failed'}</Typography>
            ) : null}
          </Stack>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(recoverPaymentRow)} onClose={() => !mRecoverPay.isPending && setRecoverPaymentRow(null)} fullWidth maxWidth="xs">
        <DialogTitle sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          Recover Payment
          <IconButton onClick={() => !mRecoverPay.isPending && setRecoverPaymentRow(null)} size="small">
            <CloseIcon />
          </IconButton>
        </DialogTitle>
        <DialogContent dividers>
          <Stack gap={2}>
            <Typography>
              Payment #{recoverPaymentRow?.id} for Rs.{money(Number(recoverPaymentRow?.cash_amount || 0) + Number(recoverPaymentRow?.online_amount || 0))}
            </Typography>
            <Typography variant="body2" color="text.secondary">
              The bill payment status will be recalculated.
            </Typography>
            <Box textAlign="right">
              <Button variant="contained" onClick={() => mRecoverPay.mutate()} disabled={mRecoverPay.isPending || bill?.is_deleted}>
                Recover Payment
              </Button>
            </Box>
            {mRecoverPay.isError ? (
              <Typography color="error">{(mRecoverPay.error as any)?.message || 'Recover failed'}</Typography>
            ) : null}
          </Stack>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(returnAdvanceRow)} onClose={() => !mReturnAdvance.isPending && setReturnAdvanceRow(null)} fullWidth maxWidth="sm">
        <DialogTitle>Return Customer Advance</DialogTitle>
        <DialogContent dividers>
          <Stack gap={2}>
            <Typography>
              This bill payment left Rs.{money(returnAdvanceRow?.receipt_unallocated_amount)} as customer advance.
            </Typography>
            <TextField select label="Return from" value={returnBook} onChange={(e) => { setReturnBook(e.target.value as 'CASH' | 'BANK' | 'SPLIT'); setReturnCashAmount('') }}>
              <MenuItem value="CASH">Cashbook</MenuItem>
              <MenuItem value="BANK">Bankbook</MenuItem>
              <MenuItem value="SPLIT">Split: Cashbook + Bankbook</MenuItem>
            </TextField>
            {returnBook === 'SPLIT' ? (
              <Stack direction={{ xs: 'column', sm: 'row' }} gap={2}>
                <TextField fullWidth label="Cash amount" type="number" value={returnCashAmount} onChange={(e) => setReturnCashAmount(e.target.value === '' ? '' : Number(e.target.value))} inputProps={{ min: 0.01, max: Math.max(0, Number(returnAmount || 0) - 0.01), step: 0.01 }} />
                <TextField fullWidth label="Bank amount" value={money(Math.max(0, Number(returnAmount || 0) - Number(returnCashAmount || 0)))} InputProps={{ readOnly: true }} />
              </Stack>
            ) : null}
            {returnBook === 'BANK' || returnBook === 'SPLIT' ? (
              <TextField select label="Bank mode" value={returnBankMode} onChange={(e) => setReturnBankMode(e.target.value as typeof returnBankMode)}>
                {['UPI', 'NEFT', 'RTGS', 'IMPS'].map((mode) => <MenuItem key={mode} value={mode}>{mode}</MenuItem>)}
              </TextField>
            ) : null}
            <TextField label="Amount" type="number" value={returnAmount} onChange={(e) => setReturnAmount(e.target.value === '' ? '' : Number(e.target.value))} inputProps={{ min: 0.01, max: Number(returnAdvanceRow?.receipt_unallocated_amount || 0), step: 0.01 }} />
            <TextField label="Return date" type="date" value={returnDate} onChange={(e) => setReturnDate(e.target.value)} InputLabelProps={{ shrink: true }} />
            <TextField label="Note (optional)" value={returnNote} onChange={(e) => setReturnNote(e.target.value)} multiline minRows={2} />
            {mReturnAdvance.isError ? <Typography color="error">{mutationError(mReturnAdvance.error, 'Advance return failed')}</Typography> : null}
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setReturnAdvanceRow(null)} disabled={mReturnAdvance.isPending}>Cancel</Button>
          <Button variant="contained" color="warning" onClick={() => mReturnAdvance.mutate()} disabled={mReturnAdvance.isPending || Number(returnAmount || 0) <= 0 || Number(returnAmount || 0) > Number(returnAdvanceRow?.receipt_unallocated_amount || 0) || (returnBook === 'SPLIT' && (Number(returnCashAmount || 0) <= 0 || Number(returnCashAmount || 0) >= Number(returnAmount || 0)))}>
            {mReturnAdvance.isPending ? 'Returning…' : 'Return Advance'}
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog open={openPayDlg} onClose={() => setOpenPayDlg(false)} fullWidth maxWidth="sm">
        <DialogTitle sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          Receive Payment (Bill #{bill?.bill_number || bill?.id})
          <IconButton onClick={() => setOpenPayDlg(false)} size="small">
            <CloseIcon />
          </IconButton>
        </DialogTitle>
        <DialogContent dividers>
          <Stack gap={2}>
            <Typography color="text.secondary">
              Total Rs.{money(bill?.total_amount)} | Paid Rs.{money(bill?.paid_amount)} | Pending Rs.{money(payPending)}
            </Typography>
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
              <TextField label="Cash Amount" type="number" value={cash} onChange={(e) => handleSplitCash(e.target.value)} />
            )}
            {(payMode === 'online' || payMode === 'split') && (
              <TextField label="Online Amount" type="number" value={online} onChange={(e) => handleSplitOnline(e.target.value)} />
            )}
            <TextField label="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
            <TextField label="Payment Date" type="date" value={paymentDate} onChange={(e) => setPaymentDate(e.target.value)} InputLabelProps={{ shrink: true }} />
            <Box textAlign="right">
              <Button variant="contained" onClick={() => mPay.mutate()} disabled={mPay.isPending}>
                Save Payment
              </Button>
            </Box>
            {mPay.isError ? <Typography color="error">{(mPay.error as any)?.message || 'Payment failed'}</Typography> : null}
          </Stack>
        </DialogContent>
      </Dialog>
    </>
  )
}
