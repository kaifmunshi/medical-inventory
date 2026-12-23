// src/services/billing.ts
import api from './api'

// ---------- Create Bill (request) ----------
export interface BillItemIn {
  item_id: number
  quantity: number
  mrp: number
  custom_unit_price?: number
}

export interface BillCreate {
  items: BillItemIn[]
  discount_percent?: number
  tax_percent?: number
  date_time?: string
  customer_id?: number
  party_id?: number
  payment_mode: 'cash' | 'online' | 'split' | 'credit'
  payment_cash?: number
  payment_online?: number
  payment_credit?: number
  final_amount?: number
  notes?: string
}

export interface BillUpdate {
  items: Array<{ item_id: number; quantity: number; custom_unit_price?: number }>
  discount_percent?: number
  date_time?: string
  customer_id?: number
  party_id?: number
  payment_mode: 'cash' | 'online' | 'split' | 'credit'
  payment_cash?: number
  payment_online?: number
  payment_credit?: number
  final_amount?: number
  notes?: string
  old_bill_password?: string
}

export async function createBill(payload: BillCreate) {
  const { data } = await api.post('/billing/', payload)
  return data
}

export async function updateBill(id: number, payload: BillUpdate) {
  const { data } = await api.put(`/billing/${id}`, payload)
  return data as Bill
}

export async function undoLatestBillEdit(id: number) {
  const { data } = await api.post(`/billing/${id}/undo-latest-edit`)
  return data as Bill
}

export async function mapBillCustomer(id: number, payload: { customer_id?: number; party_id?: number; notes?: string }) {
  const { data } = await api.patch(`/billing/${id}/customer`, payload)
  return data as Bill
}

// ---------- Read single Bill (response) ----------
export interface BillItem {
  stock?: number
  category_id?: number | null
  item_id: number
  item_name: string
  category_name?: string | null
  brand?: string | null
  batch_number?: string | null
  expiry_date?: string | null
  mrp: number
  quantity: number
  line_total: number
  inventory_lot_id?: number | null
  opened_from_lot_id?: number | null
  is_loose_stock?: boolean
  stock_unit_label?: string | null
  parent_unit_name?: string | null
  child_unit_name?: string | null
  conversion_qty?: number | null
  loose_sale_enabled?: boolean
}

export interface Bill {
  customer_name?: string | null
  id: number
  bill_number?: string | null
  date_time: string
  customer_id?: number | null
  party_id?: number | null
  discount_percent: number
  subtotal: number
  total_amount: number
  original_total_amount?: number | null
  credit_return_total?: number
  payment_mode: 'cash' | 'online' | 'split' | 'credit'
  payment_cash: number
  payment_online: number
  payment_credit: number
  notes: string

  // credit bill fields
  is_credit: boolean
  payment_status: 'PAID' | 'UNPAID' | 'PARTIAL'
  paid_amount: number
  writeoff_amount: number
  paid_at: string | null
  is_deleted: boolean
  deleted_at: string | null

  items: BillItem[]
}

export async function getBill(id: number | string) {
  const { data } = await api.get<Bill>(`/billing/${id}/`, { params: typeof id === 'number' ? { by_id: true } : undefined })
  return data
}

// ---------- List Bills ----------
export async function listBills(params: {
  q?: string
  from_date?: string
  to_date?: string
  limit?: number
  offset?: number
  deleted_filter?: 'active' | 'deleted' | 'all'
}) {
  const { data } = await api.get<Bill[]>('/billing/', { params })
  return data
}

export async function listAllBills(params: {
  q?: string
  from_date?: string
  to_date?: string
  deleted_filter?: 'active' | 'deleted' | 'all'
} = {}) {
  const out: Bill[] = []
  let offset = 0
  const limit = 500

  while (true) {
    const rows = await listBills({ ...params, limit, offset })
    out.push(...(rows || []))
    if (!rows || rows.length < limit) break
    offset += limit
  }

  return out
}

export async function getCreditPendingTotal(): Promise<number> {
  const { data } = await api.get<{ pending: number }>('/billing/credit-pending-total')
  return Number(data?.pending || 0)
}

export async function softDeleteBill(billId: number) {
  const { data } = await api.delete(`/billing/${billId}`)
  return data as { bill_id: number; is_deleted: boolean; deleted_at: string | null }
}

export async function recoverBill(billId: number) {
  const { data } = await api.post(`/billing/${billId}/recover`)
  return data as { bill_id: number; is_deleted: boolean; deleted_at: string | null }
}

// ---------- Receive Payment on Credit Bill ----------
export interface ReceivePaymentIn {
  mode: 'cash' | 'online' | 'split'
  cash_amount?: number
  online_amount?: number
  writeoff_amount?: number
  is_writeoff?: boolean
  note?: string
  payment_date?: string
}

export interface ReceivePaymentOut {
  bill_id: number
  payment_status: 'PAID' | 'UNPAID' | 'PARTIAL'
  paid_amount: number
  writeoff_amount: number
  total_amount: number
  pending_amount: number
}

export async function receivePayment(billId: number, payload: ReceivePaymentIn) {
  const { data } = await api.post<ReceivePaymentOut>(`/billing/${billId}/receive-payment`, payload)
  return data
}

// ---------- List Payments for a Bill ----------
export interface BillPaymentRow {
  id: number
  bill_id: number
  received_at: string
  mode: 'cash' | 'online' | 'split' | 'credit' | 'writeoff'
  cash_amount: number
  online_amount: number
  credit_amount?: number
  writeoff_amount: number
  note?: string | null
  is_writeoff: boolean
  is_deleted: boolean
  deleted_at?: string | null
  is_receipt_managed?: boolean
  receipt_id?: number | null
  receipt_adjustment_id?: number | null
  receipt_party_id?: number | null
  receipt_unallocated_amount?: number
}

export async function listBillPayments(billId: number) {
  const { data } = await api.get<BillPaymentRow[]>(`/billing/${billId}/payments`)
  return data
}

export async function undoBillPayment(billId: number, paymentId: number) {
  const { data } = await api.delete<ReceivePaymentOut>(`/billing/${billId}/payments/${paymentId}`)
  return data
}

export async function recoverBillPayment(billId: number, paymentId: number) {
  const { data } = await api.post<ReceivePaymentOut>(`/billing/${billId}/payments/${paymentId}/recover`)
  return data
}

export async function editBillPayment(billId: number, paymentId: number, payload: ReceivePaymentIn) {
  const { data } = await api.put<ReceivePaymentOut>(`/billing/${billId}/payments/${paymentId}`, payload)
  return data
}

// ---------- NEW: List Payments (date-range) for Dashboard ----------
export async function listPayments(params: {
  from_date?: string
  to_date?: string
  bill_ids?: number[]
  limit?: number
  offset?: number
}) {
  const { bill_ids, ...rest } = params
  const { data } = await api.get<BillPaymentRow[]>(`/billing/payments`, {
    params: { ...rest, bill_ids: bill_ids?.join(',') },
  })
  return data
}

export async function listBillsPaged(params: {
  from_date?: string
  to_date?: string
  q?: string
  limit?: number
  offset?: number
  deleted_filter?: 'active' | 'deleted' | 'all'
  bill_filter?: 'all' | 'credit' | 'unmapped' | 'unmapped_credit'
}) {
  const res = await api.get('/billing/paged', { params })
  return res.data as { items: any[]; next_offset?: number | null }
}

// ---------- Payments Summary (Collected Today) ----------
export type PaymentsSummary = {
  cash_collected: number
  online_collected: number
  total_collected: number
  count: number
}

export async function getPaymentsSummary(params: { from_date?: string; to_date?: string }) {
  const { data } = await api.get<PaymentsSummary>('/billing/payments/summary', { params })
  return data
}

export async function getSalesAggregate(params: {
  from_date: string
  to_date: string
  group_by: 'day' | 'month'
  deleted_filter?: 'active' | 'deleted' | 'all'
}) {
  const res = await api.get('/billing/summary/aggregate', { params })
  return res.data as Array<{
    period: string
    bills_count: number
    gross_sales: number
    paid_total: number
    pending_total: number
  }>
}

// -------------------- NEW: Item Sales Report --------------------

export type ItemSalesRow = {
  item_id: number
  item_name: string
  brand?: string | null
  is_loose_stock?: boolean
  stock_unit_label?: string | null
  qty_sold: number
  gross_sales: number
  last_sold_at?: string | null
}

export async function getItemSalesReport(params: {
  from_date: string
  to_date: string
  q?: string
  limit?: number
  offset?: number
}) {
  const res = await api.get('/billing/reports/item-sales', { params })
  return res.data as { items: ItemSalesRow[]; next_offset?: number | null }
}
