import api from './api'
import type { CustomerReturnLedgerRow, DebtorLedgerRow, OpenBill, Party, PartyReceipt, ReceiptBillAdjustment } from '../lib/types'

export interface PartyPayload {
  name: string
  party_group: 'SUNDRY_DEBTOR' | 'SUNDRY_CREDITOR'
  phone?: string
  address_line?: string
  gst_number?: string
  notes?: string
  opening_balance?: number
  opening_balance_type?: 'DR' | 'CR'
}

export async function fetchLedgerDirectory() {
  return (await api.get<Party[]>('/parties/customer-ledger-directory')).data
}

export async function fetchParties(params?: {
  q?: string
  party_group?: 'SUNDRY_DEBTOR' | 'SUNDRY_CREDITOR'
  is_active?: boolean
}): Promise<Party[]> {
  const res = await api.get<Party[]>('/parties', { params })
  return res.data
}

export async function fetchParty(id: number): Promise<Party> {
  const res = await api.get<Party>(`/parties/lookup/${id}`)
  return res.data
}

export async function createParty(payload: PartyPayload): Promise<Party> {
  const res = await api.post<Party>('/parties', payload)
  return res.data
}

export async function updateParty(id: number, payload: Partial<PartyPayload> & { is_active?: boolean }): Promise<Party> {
  const res = await api.patch<Party>(`/parties/${id}`, payload)
  return res.data
}

export async function deleteParty(id: number): Promise<void> {
  await api.delete(`/parties/${id}`)
}

export async function fetchClosingBalance(partyId: number): Promise<number> {
  const { data } = await api.get<{ closing_balance: number }>(`/parties/${partyId}/closing-balance`)
  if (!Number.isFinite(data?.closing_balance)) throw new Error('Invalid closing balance')
  return data.closing_balance
}

export async function fetchDebtorLedger(partyId: number, directoryLoaded = false): Promise<DebtorLedgerRow[]> {
  const res = await api.get<DebtorLedgerRow[]>(`/parties/${partyId}/debtor-ledger`, { params: { directory_loaded: directoryLoaded } })
  return res.data
}

export async function fetchOpenBills(partyId: number): Promise<OpenBill[]> {
  const res = await api.get<OpenBill[]>(`/parties/${partyId}/open-bills`)
  return res.data
}

export async function fetchCustomerReturns(partyId: number, directoryLoaded = false): Promise<CustomerReturnLedgerRow[]> {
  const res = await api.get<CustomerReturnLedgerRow[]>(`/parties/${partyId}/returns`, { params: { directory_loaded: directoryLoaded } })
  return res.data
}

export async function fetchPartyReceipts(partyId: number, params?: {
  directory_loaded?: boolean
  deleted_filter?: 'active' | 'deleted' | 'all'
}): Promise<PartyReceipt[]> {
  const res = await api.get<PartyReceipt[]>(`/parties/${partyId}/receipts`, { params })
  return res.data
}

export async function fetchReceipts(params?: {
  from_date?: string
  to_date?: string
  limit?: number
  offset?: number
}): Promise<PartyReceipt[]> {
  const res = await api.get<PartyReceipt[]>('/parties/receipts', { params })
  return res.data
}

export async function fetchReceiptAdjustments(partyId: number): Promise<ReceiptBillAdjustment[]> {
  const res = await api.get<ReceiptBillAdjustment[]>(`/parties/${partyId}/receipt-adjustments`)
  return res.data
}

export async function createPartyReceipt(
  partyId: number,
  payload: {
    mode: 'cash' | 'online' | 'split'
    cash_amount?: number
    online_amount?: number
    note?: string
    payment_date?: string
    allow_cross_customer?: boolean
    adjustments: Array<{ bill_id: number; amount: number }>
    loan_adjustments?: Array<{ loan_book: 'CASH' | 'BANK' | 'OPENING'; loan_entry_id: number; amount: number }>
  },
): Promise<PartyReceipt | null> {
  const res = await api.post<PartyReceipt | null>(`/parties/${partyId}/receipts`, payload)
  return res.data
}

export async function applyPartyReceipt(
  partyId: number,
  receiptId: number,
  payload: {
    payment_date?: string
    note?: string
    adjustments: Array<{ bill_id: number; amount: number }>
  },
): Promise<PartyReceipt> {
  const res = await api.post<PartyReceipt>(`/parties/${partyId}/receipts/${receiptId}/apply`, payload)
  return res.data
}

export async function refundPartyAdvance(partyId: number, receiptId: number | 'all', payload: {
  book: 'CASH' | 'BANK' | 'SPLIT'
  amount: number
  cash_amount?: number
  bank_amount?: number
  refund_date?: string
  note?: string
  bank_mode?: 'UPI' | 'NEFT' | 'RTGS' | 'IMPS'
}) {
  const res = await api.post(receiptId === 'all' ? `/parties/${partyId}/advance-refunds/all` : `/parties/${partyId}/receipts/${receiptId}/refund`, payload)
  return res.data
}

export async function deleteAdvanceRefund(partyId: number, refundId: number) {
  const res = await api.delete(`/parties/${partyId}/advance-refunds/${refundId}`)
  return res.data
}

export async function updatePartyReceipt(
  partyId: number,
  receiptId: number,
  payload: {
    mode: 'cash' | 'online' | 'split'
    cash_amount?: number
    online_amount?: number
    note?: string
    payment_date?: string
    adjustments?: Array<{ bill_id: number; amount: number }>
  },
): Promise<PartyReceipt> {
  const res = await api.patch<PartyReceipt>(`/parties/${partyId}/receipts/${receiptId}`, payload)
  return res.data
}

export async function recoverPartyReceipt(partyId: number, receiptId: number): Promise<PartyReceipt> {
  const res = await api.post<PartyReceipt>(`/parties/${partyId}/receipts/${receiptId}/recover`)
  return res.data
}

export async function deletePartyReceipt(partyId: number, receiptId: number): Promise<PartyReceipt> {
  const res = await api.delete<PartyReceipt>(`/parties/${partyId}/receipts/${receiptId}`)
  return res.data
}
