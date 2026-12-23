import type { QueryClient } from '@tanstack/react-query'

export const FINANCIAL_QUERY_ROOTS = [
  'bills', 'credit-bills', 'customer-summary', 'customers',
  'customer-ledger', 'customer-open-bills', 'customer-receipts',
  'customer-receipt-adjustments', 'customer-ledger-bill-payments',
  'supplier-ledger', 'supplier-ledger-summary', 'supplier-ledger-purchases',
  'supplier-ledger-payments', 'supplier-ledger-purchase-returns',
  'purchases-list', 'purchase-detail', 'loans', 'customer-ledger-loans',
  'cashbook-day', 'cashbook-all-entries', 'cashbook-daily-summary',
  'cashbook-payments-day', 'cashbook-all-payments', 'cashbook-receipts-day',
  'cashbook-all-receipts', 'bankbook-day', 'bankbook-all-entries',
  'cashbook-returns-day', 'cashbook-all-returns', 'bankbook-returns-day', 'bankbook-all-returns',
  'cashbook-exchanges-day', 'cashbook-all-exchanges', 'bankbook-exchanges-day', 'bankbook-all-exchanges',
  'bankbook-daily-summary', 'bankbook-payments-day', 'bankbook-all-payments',
  'bankbook-receipts-day', 'bankbook-all-receipts', 'dash-credit-pending-total',
  'dash-sales-aggregate', 'dash-returns-summary', 'rpt-sales', 'sales-book-bills',
  'sales-book-returns', 'sales-book-cashbook', 'sales-book-bankbook', 'sales-book-payments', 'accounting-vouchers', 'voucher-day-book',
] as const

export function invalidateFinancialQueries(queryClient: QueryClient) {
  return Promise.all(FINANCIAL_QUERY_ROOTS.map((root) => queryClient.invalidateQueries({ queryKey: [root] })))
}

export const LIVE_FINANCIAL_QUERY_OPTIONS = {
  staleTime: 0,
  refetchOnMount: 'always',
  refetchOnWindowFocus: true,
} as const
