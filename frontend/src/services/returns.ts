// src/services/returns.ts
import api from './api'
import { PRODUCT_SEARCH_MIN_CHARS } from '../lib/constants'
import type { AuditLog } from '../lib/types'

// --- Types (match backend schema exactly) ---
export type ReturnLine = { item_id: number; quantity: number }

export type CreateReturnBody = {
  source_bill_id: number
  return_date?: string
  items: ReturnLine[]
  refund_mode: 'customer_credit' | 'cash' | 'online' | 'split' | 'credit' // required by backend; 'credit' adjusts the bill outstanding
  refund_cash: number                 // required by backend
  refund_online: number               // required by backend
  rounding_adjustment?: number        // actual refund minus computed return value
  notes?: string
}

export type ListReturnsParams = {
  sales_only?: boolean
  search?: string
  settlement?: string
  from_date?: string   // YYYY-MM-DD
  to_date?: string     // YYYY-MM-DD (inclusive)
  source_bill_id?: number
  limit?: number
  offset?: number
}

// Optional typing for a return record (adjust to your API as needed)
export type ReturnStockMeta = {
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

export type ReturnRecord = {
  id: number
  source_bill_id: number
  items: Array<{
    item_id: number
    quantity: number
    mrp?: number
    item_name?: string
    line_total?: number
    batch_number?: string | null
    expiry_date?: string | null
  } & ReturnStockMeta>
  refund_mode: 'customer_credit' | 'cash' | 'online' | 'credit' | 'split'
  credit_amount?: number
  refund_cash: number
  refund_online: number
  notes?: string
  created_at?: string
  date_time?: string
  subtotal_return?: number
  rounding_adjustment?: number
  return_value?: number
}

export type ReturnsDashboardSummary = {
  cash_refund: number
  online_refund: number
  total_refund: number
  credit_return: number
  count: number
}

// When searching bills, backend may return a single bill or a list.
export type BillSearchResult = any | any[]

// 🔹 NEW: summary for a bill’s return status
export type ReturnSummaryRow = {
  expiry_date?: string | null
  item_id: number
  item_name: string
  brand?: string | null
  mrp: number
  charged_unit_price?: number
  remaining_value?: number
  sold: number
  already_returned: number
  remaining: number
} & ReturnStockMeta

export type ExchangeRecord = {
  id: number
  created_at: string
  source_bill_id?: number | null
  return_id: number
  new_bill_id: number
  payment_mode: 'cash' | 'online' | 'split' | 'credit'
  payment_cash: number
  payment_online: number
  payment_credit?: number
  refund_cash: number
  refund_online: number
  refund_credit?: number
  net_due: number
  theoretical_net?: number
  rounding_adjustment?: number
  return_value?: number
}

// --- API calls ---

// Numeric id loads directly; text search uses paged bill lookup and waits for 3+ chars.
export async function findBill(idOrQuery: string) {
  const query = String(idOrQuery || '').trim()
  if (/^\d+$/.test(query)) {
    const { data } = await api.get(`/billing/${query}/`)
    return data as BillSearchResult
  }
  if (query.length < PRODUCT_SEARCH_MIN_CHARS) return []
  const { data } = await api.get('/billing/paged', { params: { q: query, limit: 50, offset: 0 } })
  const rows = (data?.items || []) as any[]
  return rows.length === 1 ? rows[0] : rows
}

// Create Return (matches Swagger schema)
export async function createReturn(body: CreateReturnBody) {
  const { data } = await api.post('/returns/', body)
  return data as ReturnRecord
}

// List Returns
export async function listReturns(params: ListReturnsParams = {}) {
  const { data } = await api.get('/returns/', { params })
  return data as ReturnRecord[]
}

export async function getReturnsDashboardSummary(params: Pick<ListReturnsParams, 'from_date' | 'to_date'> = {}) {
  const { data } = await api.get('/returns/dashboard-summary', { params })
  return data as ReturnsDashboardSummary
}

// ✅ Exchange API — matches Swagger: POST /returns/exchange
export type ExchangePayload = {
  source_bill_id: number;
  return_items: { item_id: number; quantity: number; custom_return_value?: number; opened_loose_quantity?: number }[];
  new_items: { item_id: number; quantity: number; custom_unit_price?: number }[];
  discount_percent?: number;
  // when customer pays (net > 0)
  payment_mode?: 'cash' | 'online' | 'split' | 'credit';
  payment_cash?: number;
  payment_online?: number;
  payment_credit?: number;
  // when you refund (net < 0)
  refund_mode?: 'cash' | 'online' | 'split';
  refund_cash?: number;
  refund_online?: number;
  refund_credit?: number;
  notes?: string;
  exchange_date?: string;
  rounding_adjustment?: number;
};

export async function createExchange(payload: ExchangePayload) {
  // note the trailing slash to match your other endpoints
  const { data } = await api.post('/returns/exchange/', payload);
  return data;
}

// Fetch a single return by ID
export async function getReturn(id: number) {
  const { data } = await api.get(`/returns/${id}/`)
  return data as ReturnRecord
}

export async function updateReturnRefundMode(
  id: number,
  body: {
    refund_mode: 'customer_credit' | 'cash' | 'online' | 'credit' | 'split'
    refund_cash?: number
    refund_online?: number
    return_date?: string
  },
) {
  const { data } = await api.patch(`/returns/${id}/refund`, body)
  return data as ReturnRecord
}

export async function getReturnHistory(id: number) {
  const { data } = await api.get<AuditLog[]>(`/returns/${id}/history`)
  return data
}

export async function getExchangeByReturn(returnId: number) {
  const { data } = await api.get(`/returns/${returnId}/exchange`)
  return data as any
}

export async function getExchangeByReplacementBill(billId: number) {
  const { data } = await api.get(`/returns/exchange/by-bill/${billId}`)
  return data as { id: number; return_id: number; new_bill_id: number; source_bill_id?: number | null }
}

export async function listExchangeRecords(params: {
  from_date?: string
  to_date?: string
  limit?: number
  offset?: number
}) {
  const { data } = await api.get<ExchangeRecord[]>('/returns/exchange/records', { params })
  return data
}

export async function updateExchangeSettlement(id: number, payload: {
  exchange_date: string
  return_value: number
  payment_cash: number
  payment_online: number
  payment_credit: number
  refund_cash: number
  refund_online: number
  refund_credit: number
}) {
  const { data } = await api.patch(`/returns/exchange/${id}`, payload)
  return data
}

export async function undoExchange(id: number) {
  const { data } = await api.delete(`/returns/exchange/${id}`)
  return data as { exchange_id: number; undone: boolean }
}

export async function updateExchange(id: number, payload: ExchangePayload & { exchange_date: string }) {
  const { data } = await api.put(`/returns/exchange/${id}`, payload)
  return data
}

// 🔹 NEW: fetch remaining quantity per item for a bill (sold, returned, remaining)
export async function getReturnSummary(billId: number) {
  const { data } = await api.get(`/returns/summary/${billId}`)
  return data as ReturnSummaryRow[]
}

export async function undoSalesReturn(id: number) {
  await api.delete(`/returns/${id}`)
}
