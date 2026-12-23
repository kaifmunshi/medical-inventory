import { buildGroupKey, findExactProduct } from '../../lib/inventoryIdentity'
import { stockBreakdownForUnits } from './stockBreakdown'
import { requestError } from '../../lib/requestError'
import type { RequestError } from '../../lib/requestError'
// frontend/src/pages/Inventory/index.tsx

import {
  Alert,
  Box,
  Button,
  IconButton,
  InputAdornment,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  MenuItem,
  Paper,
  Stack,
  Switch,
  TextField,
  Typography,
  Tooltip,
  Chip,
  useMediaQuery,
} from '@mui/material'
import { useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient, useMutation } from '@tanstack/react-query'
import { useNavigate, useSearchParams } from 'react-router-dom'

import {
  listItemsPage,
  createItem,
  updateItem,
  adjustStock,
} from '../../services/inventory'

import Loading from '../../components/ui/Loading'
import ItemForm from './ItemForm'
import type { ItemFormValues } from './ItemForm'
import EditIcon from '@mui/icons-material/Edit'
import AddCircleOutlineIcon from '@mui/icons-material/AddCircleOutline'
import CloseIcon from '@mui/icons-material/Close'
import DeleteIcon from '@mui/icons-material/Delete'
import SearchRoundedIcon from '@mui/icons-material/SearchRounded'
import GridViewRoundedIcon from '@mui/icons-material/GridViewRounded'
import OpenInNewIcon from '@mui/icons-material/OpenInNew'
import Inventory2OutlinedIcon from '@mui/icons-material/Inventory2Outlined'

import AdjustStockDialog from '../../components/ui/AdjustStockDialog'
import { useToast } from '../../components/ui/Toaster'
import {
  notifyProductMasterChanged,
  subscribeProductMasterChanged,
} from '../../lib/productMasterEvents'
import {
  findSimilarProductName,
  similarProductWarningMessage,
} from '../../lib/productSimilarity'
import {
  createBrand,
  createCategory,
  createProduct,
  deleteProduct,
  fetchAllProducts,
  fetchBrands,
  fetchCategories,
  fetchProducts,
  updateProduct,
  type ProductPayload,
} from '../../services/products'

function formatExpiry(exp?: string | null) {
  if (!exp) return '-'
  const s = String(exp)
  const iso = s.length > 10 ? s.slice(0, 10) : s // "YYYY-MM-DD"
  const [y, m, d] = iso.split('-')
  if (!y || !m || !d) return iso
  return `${d}-${m}-${y}` // "DD-MM-YYYY"
}

function toIsoDateOnly(exp?: string | null) {
  if (!exp) return ''
  const s = String(exp)
  return s.length > 10 ? s.slice(0, 10) : s
}

function unitStockLabel(qty: number, unit?: string | null) {
  return `${Number(qty || 0)} ${String(unit || 'Unit').trim() || 'Unit'}`
}

export default function Inventory() {
  const toast = useToast()
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const currentSearchParams = searchParams.toString()
  const isSm = useMediaQuery('(max-width:900px)')

  const LIMIT = 50
  const q = searchParams.get('q') || ''
  const rackQ = searchParams.get('rack') || ''
  const brandFilter = searchParams.get('brand') || ''
  const categoryFilter = searchParams.get('category') || ''
  const expiryFilter = searchParams.get('expiry') === 'missing' ? 'missing' : ''
  const page = Number(searchParams.get('page'))
  const pageOffset = Number.isSafeInteger(page) && page > 0 && page <= 1000000 ? (page - 1) * LIMIT : 0
  const [effectiveInventorySearch, setSearch] = useState(q.trim())
  const [debouncedRackQ, setDebouncedRackQ] = useState(rackQ.trim())
  const waitingForInput = effectiveInventorySearch !== q.trim() || debouncedRackQ !== rackQ.trim()

  function changeFilter(key: string, value: string) {
    const next = new URLSearchParams(searchParams)
    if (value) next.set(key, value)
    else next.delete(key)
    next.delete('page')
    setSearchParams(next, { replace: true })
  }

  function setPageOffset(offset: number) {
    const next = new URLSearchParams(searchParams)
    if (offset > 0) next.set('page', String(1 + Math.floor(offset / LIMIT)))
    else next.delete('page')
    setSearchParams(next, { replace: true })
  }

  const [openForm, setOpenForm] = useState(false)
  const [editing, setEditing] = useState<any | null>(null)
  const [productOpen, setProductOpen] = useState(false)
  const [productId, setProductId] = useState<number | null>(null)
  const [productOrigin, setProductOrigin] = useState<{ id: number | null; name: string; brand: string } | null>(null)
  const [productBrandOpen, setProductBrandOpen] = useState(false)
  const [productCategoryOpen, setProductCategoryOpen] = useState(false)
  const [brandFilterOptionsOpen, setBrandFilterOptionsOpen] = useState(false)
  const [productBrandName, setProductBrandName] = useState('')
  const [productCategoryName, setProductCategoryName] = useState('')
  const [productForm, setProductForm] = useState<ProductPayload>({
    name: '',
    brand: '',
    category_id: undefined,
    default_rack_number: 0,
    printed_price: 0,
    loose_sale_enabled: false,
    parent_unit_name: '',
    child_unit_name: '',
    default_conversion_qty: undefined,
  })
  const [adjustId, setAdjustId] = useState<number | null>(null)
  const [adjustName, setAdjustName] = useState<string>('')
  const qc = useQueryClient()
  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(q.trim())
      setDebouncedRackQ(rackQ.trim())
    }, q || rackQ ? 250 : 0)
    return () => clearTimeout(timer)
  }, [q, rackQ])

  useEffect(() => {
    return subscribeProductMasterChanged(() => {
      qc.invalidateQueries({ queryKey: ['inventory-products-master'] })
      qc.invalidateQueries({ queryKey: ['inventory-items'] })
      qc.invalidateQueries({ queryKey: ['inventory-brands'] })
      qc.invalidateQueries({ queryKey: ['inventory-categories'] })
    })
  }, [qc])

  // ✅ Paged inventory query (keeps each fetch to 50 rows)
  const {
    data,
    isLoading,
    isFetching,
    isError,
    refetch,
  } = useQuery({
    enabled: !waitingForInput,
    queryKey: ['inventory-items', effectiveInventorySearch, debouncedRackQ, brandFilter, categoryFilter, expiryFilter, pageOffset],
    queryFn: async ({ signal }) => {
      try {
        const rackFilter =
          debouncedRackQ !== '' && /^\d+$/.test(debouncedRackQ)
            ? Number(debouncedRackQ)
            : undefined
        return await listItemsPage(effectiveInventorySearch, LIMIT, pageOffset, rackFilter, {
          brand: brandFilter || undefined,
          category_id: categoryFilter ? Number(categoryFilter) : undefined,
          missing_expiry: expiryFilter === 'missing' ? true : undefined,
          grouped: true,
        }, { signal })
      } catch (caught) {
        const err = requestError(caught)
        if (err?.code === 'ERR_CANCELED' || err?.name === 'CanceledError') throw err
        const msg = err?.response?.data?.detail || err?.message || 'Failed to load inventory'
        toast.push(String(msg), 'error')
        throw err
      }
    },
    staleTime: 0,
    gcTime: 5 * 60_000,
    refetchOnWindowFocus: true,
    retry: false,
  })

  const rows = useMemo(() => data?.items ?? [], [data])
  const totalRows = Number(data?.total || 0)
  const hasPrevPage = pageOffset > 0
  const hasNextPage = data?.next_offset != null
  const hasFilters = q.trim() !== '' || rackQ.trim() !== '' || brandFilter !== '' || categoryFilter !== '' || expiryFilter !== ''
  const shouldLoadBrandOptions = brandFilterOptionsOpen || productOpen || productBrandOpen || brandFilter !== ''

  const brandsQ = useQuery({
    queryKey: ['inventory-brands'],
    queryFn: () => fetchBrands({ active_only: true }),
    enabled: shouldLoadBrandOptions,
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: false,
  })
  const categoriesQ = useQuery({
    queryKey: ['inventory-categories'],
    queryFn: () => fetchCategories({ active_only: false }),
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: false,
  })
  const productsQ = useQuery({
    queryKey: ['inventory-products-master'],
    queryFn: () => fetchProducts({ active_only: true, limit: 2000 }),
    enabled: false,
  })
  const categoryNameById = useMemo(() => {
    const map = new Map<number, string>()
    for (const c of categoriesQ.data || []) map.set(Number(c.id), c.name)
    return map
  }, [categoriesQ.data])

  useEffect(() => {
    if (!data || waitingForInput || isError || isFetching || pageOffset === 0) return
    if (pageOffset < totalRows) return
    setPageOffset(Math.max(0, Math.floor((totalRows - 1) / LIMIT) * LIMIT))
  }, [data, isFetching, isError, waitingForInput, pageOffset, totalRows])

  // ✅ Group rows by (name + brand + category) (includes stock=0 batches)
  const groups = useMemo(() => {
    const map = new Map<string, any[]>()

    for (const it of rows) {
      const key = buildGroupKey(it)
      const arr = map.get(key) ?? []
      arr.push(it)
      map.set(key, arr)
    }

    const list = Array.from(map.entries()).map(([key, items]) => {
      const sorted = [...items].sort((a, b) => {
        const da = toIsoDateOnly(a?.expiry_date)
        const db = toIsoDateOnly(b?.expiry_date)
        return (da || '9999-12-31').localeCompare(db || '9999-12-31') ||
          Number(a.mrp) - Number(b.mrp) || Number(a.id) - Number(b.id)
      })

      const totalStock = sorted.reduce((sum, x) => sum + (Number(x.stock) || 0), 0)
      const stockBreakdown = stockBreakdownForUnits(sorted, totalStock)
      const matching = sorted.filter((x) => x.matches_filter !== false)
      const inStock = matching.filter((x) => Number(x?.stock ?? 0) > 0)
      // UI rule:
      // - if any in-stock batch exists, hide zero-stock batches in table rows
      // - if all batches are zero, show exactly one batch row (earliest expiry)
      const displayItems = inStock.length > 0 ? inStock : matching.slice(0, 1)

      const racks = new Set(sorted.map((x) => Number(x.rack_number ?? 0)))
      const rackLabel = [...racks].sort((a, b) => a - b).join(', ')

      const earliestExpiryIso = toIsoDateOnly(sorted[0]?.expiry_date)
      const expiryLabel = earliestExpiryIso ? formatExpiry(earliestExpiryIso) : '-'

      // ✅ MRP label + show "batches" ONLY if MRP varies
      const mrpNums = sorted.map((x) => Number(x.mrp)).filter((n) => Number.isFinite(n))

      let mrpLabel: string | number = '-'
      let hasMrpVariance = false

      if (mrpNums.length > 0) {
        const min = Math.min(...mrpNums)
        const max = Math.max(...mrpNums)
        hasMrpVariance = min !== max
        mrpLabel = min === max ? min : `${min}–${max}`
      }

      const groupCategoryId = matching.find((x) => x?.category_id != null)?.category_id

      return {
        key,
        name: sorted[0]?.name,
        brand: sorted[0]?.brand,
        category_id: groupCategoryId,
        categoryName: matching[0]?.category_name || categoryNameById.get(Number(groupCategoryId)) || (groupCategoryId ? `Category #${groupCategoryId}` : 'Uncategorized'),
        rackLabel,
        expiryLabel,
        mrpLabel,
        hasMrpVariance, // ✅ NEW
        totalStock,
        stockBreakdown,
        mrpCount: new Set(mrpNums).size,
        totalBatchCount: sorted.length, // all batches
        items: matching, // keep category edits scoped to the current filter
        displayItems, // visible in table
      }
    })

    list.sort((a, b) => {
      const an = String(a.name ?? '').toLowerCase()
      const bn = String(b.name ?? '').toLowerCase()
      if (an !== bn) return an.localeCompare(bn)
      const ab = String(a.brand ?? '').toLowerCase()
      const bb = String(b.brand ?? '').toLowerCase()
      return ab.localeCompare(bb)
    })

    return list
  }, [rows, categoryNameById])

  const pageStart = groups.length > 0 ? pageOffset + 1 : 0
  const pageEnd = groups.length > 0 ? pageOffset + groups.length : 0

  const mCreate = useMutation({
    mutationFn: (payload: ItemFormValues) => createItem(payload),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['inventory-items'] })
      qc.invalidateQueries({ queryKey: ['inventory-autocomplete'] })
      qc.invalidateQueries({ queryKey: ['dash-inventory-stats'] })
      qc.invalidateQueries({ queryKey: ['dash-inventory'] })
      toast.push('Saved', 'success')
    },
    onError: (err: RequestError) => {
      const msg = err?.response?.data?.detail || err?.message || 'Create failed'
      toast.push(String(msg), 'error')
    },
  })

  const mUpdate = useMutation({
    mutationFn: async ({ id, payload, categoryScopeItemIds, originalCategoryId }: { id: number; payload: ItemFormValues; categoryScopeItemIds?: number[]; originalCategoryId?: number | null }) => {
      const { stock: _ignoredStock, expiry_date: _ignoredExpiry, mrp: _ignoredMrp, cost_price: _ignoredCostPrice, ...safePayload } = payload
      const categoryChanged = Object.prototype.hasOwnProperty.call(safePayload, 'category_id')
        && Number(originalCategoryId || 0) !== Number((safePayload as any).category_id || 0)
      const updated = await updateItem(id, safePayload)

      if (categoryChanged && Array.isArray(categoryScopeItemIds) && categoryScopeItemIds.length > 1) {
        const categoryPayload = { category_id: (safePayload as any).category_id ?? null }
        await Promise.all(
          categoryScopeItemIds
            .filter((scopeId) => Number(scopeId) && Number(scopeId) !== Number(id))
            .map((scopeId) => updateItem(Number(scopeId), categoryPayload))
        )
      }

      return updated
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['inventory-items'] })
      qc.invalidateQueries({ queryKey: ['inventory-autocomplete'] })
      qc.invalidateQueries({ queryKey: ['inventory-products-master'] })
      qc.invalidateQueries({ queryKey: ['products-master'] })
      qc.invalidateQueries({ queryKey: ['billing-items'] })
      qc.invalidateQueries({ queryKey: ['billing-grid-items'] })
      qc.invalidateQueries({ queryKey: ['edit-bill-items'] })
      qc.invalidateQueries({ queryKey: ['inventory-brands'] })
      qc.invalidateQueries({ queryKey: ['inventory-categories'] })
      qc.invalidateQueries({ queryKey: ['dash-inventory-stats'] })
      qc.invalidateQueries({ queryKey: ['dash-inventory'] })
      notifyProductMasterChanged()
      toast.push('Item updated', 'success')
    },
    onError: (err: RequestError) => {
      const msg = err?.response?.data?.detail || err?.message || 'Update failed'
      toast.push(String(msg), 'error')
    },
  })

  const mAdjust = useMutation({
    mutationFn: ({ id, delta }: { id: number; delta: number }) => adjustStock(id, delta),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['inventory-items'] })
      qc.invalidateQueries({ queryKey: ['inventory-autocomplete'] })
      qc.invalidateQueries({ queryKey: ['dash-inventory-stats'] })
      qc.invalidateQueries({ queryKey: ['dash-inventory'] })
      toast.push('Stock adjusted', 'success')
    },
    onError: (err: RequestError) => {
      const msg = err?.response?.data?.detail || err?.message || 'Adjust stock failed'
      toast.push(String(msg), 'error')
    },
  })

  const mSaveProduct = useMutation({
    mutationFn: async () => {
      const payload: ProductPayload = {
        ...productForm,
        name: productForm.name.trim(),
        brand: productForm.brand?.trim() || undefined,
        category_id: productForm.category_id || undefined,
        default_rack_number: Number(productForm.default_rack_number || 0),
        printed_price: Number(productForm.printed_price || 0),
        parent_unit_name: productForm.parent_unit_name?.trim() || (productForm.loose_sale_enabled ? 'Pack' : 'Unit'),
        child_unit_name: productForm.loose_sale_enabled ? productForm.child_unit_name?.trim() || 'Unit' : undefined,
        default_conversion_qty: productForm.loose_sale_enabled ? Number(productForm.default_conversion_qty || 1) : undefined,
      }
      let targetId = productId || productOrigin?.id || null
      if (!targetId) {
        const originName = productOrigin?.name || payload.name
        const originBrand = productOrigin?.brand ?? (payload.brand || '')
        const knownOriginMatch = findExactProduct(productsQ.data || [], originName, originBrand, payload.category_id ?? null)
        const freshOriginMatch = knownOriginMatch || findExactProduct(
          await fetchProducts({ q: originName, active_only: false, limit: 1000 }),
          originName,
          originBrand,
          payload.category_id ?? null,
        )
        const knownPayloadMatch = freshOriginMatch || findExactProduct(productsQ.data || [], payload.name, payload.brand, payload.category_id ?? null)
        const freshPayloadMatch = knownPayloadMatch || findExactProduct(
          await fetchProducts({ q: payload.name, active_only: false, limit: 1000 }),
          payload.name,
          payload.brand,
          payload.category_id ?? null,
        )
        targetId = freshPayloadMatch?.id ? Number(freshPayloadMatch.id) : null
      }
      if (targetId) return updateProduct(targetId, payload)

      const similarMatch = findSimilarProductName(
        await fetchAllProducts({ active_only: false }),
        payload.name,
      )
      if (similarMatch && !window.confirm(similarProductWarningMessage(payload.name, similarMatch))) {
        throw new Error('Product creation cancelled')
      }
      return createProduct(payload)
    },
    onSuccess: (savedProduct) => {
      setProductId(Number(savedProduct.id))
      setProductOrigin({
        id: Number(savedProduct.id),
        name: savedProduct.name,
        brand: savedProduct.brand || '',
      })
      setProductForm({
        name: savedProduct.name,
        brand: savedProduct.brand || '',
        category_id: savedProduct.category_id || undefined,
        default_rack_number: savedProduct.default_rack_number ?? 0,
        printed_price: savedProduct.printed_price ?? 0,
        loose_sale_enabled: Boolean(savedProduct.loose_sale_enabled),
        parent_unit_name: savedProduct.parent_unit_name || '',
        child_unit_name: savedProduct.child_unit_name || '',
        default_conversion_qty: savedProduct.default_conversion_qty || undefined,
      })
      setProductOpen(false)
      qc.invalidateQueries({ queryKey: ['inventory-products-master'] })
      qc.invalidateQueries({ queryKey: ['inventory-items'] })
      qc.invalidateQueries({ queryKey: ['lots'] })
      qc.invalidateQueries({ queryKey: ['products-master'] })
      qc.invalidateQueries({ queryKey: ['billing-items'] })
      qc.invalidateQueries({ queryKey: ['billing-product-categories'] })
      notifyProductMasterChanged()
      toast.push('Product master saved', 'success')
    },
    onError: (err: RequestError) => {
      const msg = err?.response?.data?.detail || err?.message || 'Product save failed'
      if (String(msg) === 'Product creation cancelled') return
      toast.push(String(msg), 'error')
    },
  })

  function saveProductMaster() {
    if (mSaveProduct.isPending || mDeleteProduct.isPending) return
    if (!productForm.name.trim()) {
      toast.push('Product name is required', 'warning')
      return
    }
    mSaveProduct.mutate()
  }

  const mDeleteProduct = useMutation({
    mutationFn: (id: number) => deleteProduct(id),
    onSuccess: () => {
      setProductOpen(false)
      setProductId(null)
      setProductOrigin(null)
      qc.invalidateQueries({ queryKey: ['inventory-products-master'] })
      qc.invalidateQueries({ queryKey: ['inventory-items'] })
      qc.invalidateQueries({ queryKey: ['lots'] })
      qc.invalidateQueries({ queryKey: ['products-master'] })
      qc.invalidateQueries({ queryKey: ['billing-items'] })
      qc.invalidateQueries({ queryKey: ['billing-product-categories'] })
      notifyProductMasterChanged()
      toast.push('Product deleted', 'success')
    },
    onError: (err: RequestError) => {
      const msg = err?.response?.data?.detail || err?.message || 'Product delete failed'
      toast.push(String(msg), 'error')
    },
  })

  const mCreateProductBrand = useMutation({
    mutationFn: createBrand,
    onSuccess: (brand) => {
      setProductForm((prev) => ({ ...prev, brand: brand.name }))
      setProductBrandName('')
      setProductBrandOpen(false)
      qc.invalidateQueries({ queryKey: ['inventory-brands'] })
      qc.invalidateQueries({ queryKey: ['brand-master'] })
      notifyProductMasterChanged()
      toast.push('Brand added', 'success')
    },
    onError: (err: RequestError) => {
      const msg = err?.response?.data?.detail || err?.message || 'Failed to add brand'
      toast.push(String(msg), 'error')
    },
  })

  const mCreateProductCategory = useMutation({
    mutationFn: createCategory,
    onSuccess: (category) => {
      setProductForm((prev) => ({ ...prev, category_id: Number(category.id) }))
      setProductCategoryName('')
      setProductCategoryOpen(false)
      qc.invalidateQueries({ queryKey: ['inventory-categories'] })
      qc.invalidateQueries({ queryKey: ['product-categories-master'] })
      qc.invalidateQueries({ queryKey: ['billing-product-categories'] })
      notifyProductMasterChanged()
      toast.push('Category added', 'success')
    },
    onError: (err: RequestError) => {
      const msg = err?.response?.data?.detail || err?.message || 'Failed to add category'
      toast.push(String(msg), 'error')
    },
  })

  function setProductLooseSaleEnabled(next: boolean) {
    if (!next && productForm.loose_sale_enabled) {
      const ok = window.confirm(
        'Disable loose stock for this product? New parent units cannot be opened after this, but existing loose stock, bills, returns, and ledgers will remain usable.'
      )
      if (!ok) return
    }
    setProductForm((prev) => ({ ...prev, loose_sale_enabled: next }))
  }

  function handleAdd() {
    setEditing(null)
    setOpenForm(true)
  }
  function handleEdit(row: any, group?: any) {
    const scopeIds = Array.isArray(group?.items)
      ? group.items.map((item: any) => Number(item?.id)).filter(Boolean)
      : [Number(row?.id)].filter(Boolean)
    setEditing({ ...row, category_scope_item_ids: scopeIds })
    setOpenForm(true)
  }
  function handleAdjust(row: any) {
    setAdjustId(row.id)
    setAdjustName(row.name)
  }

  async function openRelatedProduct(group: any) {
    const name = String(group?.name || '')
    const brand = String(group?.brand || '')
    let product = null
    try {
      product = findExactProduct(await fetchProducts({ q: name, active_only: false, limit: 1000 }), name, brand, group?.category_id ?? null)
    } catch {
      product = findExactProduct(productsQ.data || [], name, brand, group?.category_id ?? null)
    }
    const linkedProductId =
      Number(group?.items?.find((item: any) => Number(item?.product_id || 0) > 0)?.product_id || 0) ||
      Number(group?.displayItems?.find((item: any) => Number(item?.product_id || 0) > 0)?.product_id || 0) ||
      Number(product?.id || 0) ||
      null
    setProductId(linkedProductId)
    setProductOrigin({ id: linkedProductId, name, brand })
    setProductForm({
      name,
      brand,
      category_id: product?.category_id || group?.category_id || undefined,
      default_rack_number: product?.default_rack_number ?? Number(group?.displayItems?.[0]?.rack_number || 0),
      printed_price: product?.printed_price ?? Number(group?.displayItems?.[0]?.mrp || 0),
      loose_sale_enabled: Boolean(product?.loose_sale_enabled),
      parent_unit_name: product?.parent_unit_name || '',
      child_unit_name: product?.child_unit_name || '',
      default_conversion_qty: product?.default_conversion_qty || undefined,
    })
    setProductOpen(true)
  }

  function currentInventoryPath() {
    return currentSearchParams ? `/inventory?${currentSearchParams}` : '/inventory'
  }

  function stockCardPathForGroup(group: any) {
    const params = new URLSearchParams()
    params.set('name', String(group?.name || ''))
    params.set('categoryId', String(group?.category_id ?? 0))
    if (group?.brand) params.set('brand', String(group.brand))
    params.set('tab', 'summary')
    params.set('returnTo', currentInventoryPath())
    return `/inventory/stock-card?${params.toString()}`
  }

  function stockCardPathForBatch(group: any, item: any) {
    const params = new URLSearchParams()
    params.set('name', String(group?.name || ''))
    params.set('categoryId', String(group?.category_id ?? 0))
    if (group?.brand) params.set('brand', String(group.brand))
    if (item?.id) params.set('batchId', String(item.id))
    params.set('tab', 'batch')
    params.set('returnTo', currentInventoryPath())
    return `/inventory/stock-card?${params.toString()}`
  }

  function openStockCardForGroup(group: any) {
    navigate(stockCardPathForGroup(group))
  }

  function openStockCardForBatch(group: any, item: any) {
    navigate(stockCardPathForBatch(group, item))
  }

  function renderPageControls() {
    return (
      <Stack
        direction={{ xs: 'column', sm: 'row' }}
        justifyContent="space-between"
        alignItems={{ xs: 'stretch', sm: 'center' }}
        gap={1}
        sx={{ py: 1 }}
      >
        <Typography variant="body2" color="text.secondary">
          Showing {pageStart}-{pageEnd} of {totalRows}
        </Typography>
        <Stack direction="row" gap={1} justifyContent={{ xs: 'space-between', sm: 'flex-end' }}>
          <Button
            size="small"
            variant="outlined"
            disabled={!hasPrevPage || isFetching}
            onClick={() => setPageOffset(Math.max(0, pageOffset - LIMIT))}
          >
            Previous
          </Button>
          <Button
            size="small"
            variant="outlined"
            disabled={!hasNextPage || isFetching}
            onClick={() => setPageOffset(data?.next_offset ?? pageOffset + LIMIT)}
          >
            Next
          </Button>
        </Stack>
      </Stack>
    )
  }

  return (
    <Stack gap={2} sx={{ minWidth: 0, width: '100%' }}>
      <Typography variant="h5">Inventory</Typography>

      <Paper
        sx={{
          p: { xs: 1.5, sm: 2 },
          borderRadius: 3,
          border: '1px solid rgba(20,92,59,0.14)',
          background: 'linear-gradient(180deg, #ffffff 0%, #f8fcfa 100%)',
        }}
      >
        <Stack direction={{ xs: 'column', md: 'row' }} gap={1.25} alignItems={{ md: 'center' }}>
          <TextField
            placeholder="Search by medicine name or brand"
            value={q}
            onChange={(e) => changeFilter('q', e.target.value)}
            fullWidth
            size="small"
            InputProps={{
              startAdornment: (
                <InputAdornment position="start">
                  <SearchRoundedIcon sx={{ fontSize: 20, color: 'text.secondary' }} />
                </InputAdornment>
              ),
              endAdornment: q ? (
                <InputAdornment position="end">
                  <IconButton size="small" onClick={() => changeFilter('q', '')} edge="end">
                    <CloseIcon fontSize="small" />
                  </IconButton>
                </InputAdornment>
              ) : undefined,
            }}
            sx={{
              '& .MuiOutlinedInput-root': {
                borderRadius: 2.5,
                background: '#fff',
                minHeight: 46,
              },
            }}
          />

          <TextField
            placeholder="Rack no."
            value={rackQ}
            onChange={(e) => changeFilter('rack', e.target.value.replace(/[^\d]/g, ''))}
            type="text"
            size="small"
            inputProps={{ inputMode: 'numeric', pattern: '[0-9]*' }}
            InputProps={{
              startAdornment: (
                <InputAdornment position="start">
                  <GridViewRoundedIcon sx={{ fontSize: 18, color: 'text.secondary' }} />
                </InputAdornment>
              ),
              endAdornment: rackQ ? (
                <InputAdornment position="end">
                  <IconButton size="small" onClick={() => changeFilter('rack', '')} edge="end">
                    <CloseIcon fontSize="small" />
                  </IconButton>
                </InputAdornment>
              ) : undefined,
            }}
            sx={{
              width: { xs: '100%', md: 180 },
              '& .MuiOutlinedInput-root': {
                borderRadius: 2.5,
                background: '#fff',
                minHeight: 46,
              },
            }}
          />

          <TextField
            select
            label="Brand"
            value={brandFilter}
            onChange={(e) => changeFilter('brand', e.target.value)}
            SelectProps={{ onOpen: () => setBrandFilterOptionsOpen(true) }}
            size="small"
            sx={{ width: { xs: '100%', md: 190 }, '& .MuiOutlinedInput-root': { borderRadius: 2.5, background: '#fff', minHeight: 46 } }}
          >
            <MenuItem value="">All Brands</MenuItem>
            {(brandsQ.data || []).map((brand) => (
              <MenuItem key={brand.id} value={brand.name}>
                {brand.name}
              </MenuItem>
            ))}
          </TextField>

          <TextField
            select
            label="Category"
            value={categoryFilter}
            onChange={(e) => changeFilter('category', e.target.value)}
            size="small"
            sx={{ width: { xs: '100%', md: 210 }, '& .MuiOutlinedInput-root': { borderRadius: 2.5, background: '#fff', minHeight: 46 } }}
          >
            <MenuItem value="">All Categories</MenuItem>
            <MenuItem value="0">Uncategorized</MenuItem>
            {(categoriesQ.data || []).map((category) => (
              <MenuItem key={category.id} value={String(category.id)}>
                {category.name}
              </MenuItem>
            ))}
          </TextField>

          <TextField
            select
            label="Expiry"
            value={expiryFilter}
            onChange={(e) => changeFilter('expiry', e.target.value)}
            size="small"
            sx={{ width: { xs: '100%', md: 190 }, '& .MuiOutlinedInput-root': { borderRadius: 2.5, background: '#fff', minHeight: 46 } }}
          >
            <MenuItem value="">All Expiry</MenuItem>
            <MenuItem value="missing">Without Expiry</MenuItem>
          </TextField>

          <Button
            variant="contained"
            onClick={handleAdd}
            data-enter-ignore="true"
            sx={{ minWidth: { md: 118 }, height: 46 }}
          >
            Add Item
          </Button>
        </Stack>

        <Stack
          direction={{ xs: 'column', sm: 'row' }}
          gap={0.75}
          justifyContent="space-between"
          alignItems={{ sm: 'center' }}
          sx={{ mt: 1.25 }}
        >
          <Typography variant="caption" color="text.secondary">
            Inventory is grouped by item (name + brand). Separate entries stay as batch rows; Stock Card shows every movement.
          </Typography>
          {hasFilters && (
            <Button
              size="small"
              onClick={() => {
                setSearchParams({}, { replace: true })
              }}
              sx={{ alignSelf: { xs: 'flex-start', sm: 'center' } }}
            >
              Clear filters
            </Button>
          )}
        </Stack>
      </Paper>

      <Paper sx={{ p: 2, minWidth: 0, width: '100%', overflow: 'hidden' }}>
        {waitingForInput || isLoading ? (
          <Loading />
        ) : isError ? (
          <Alert severity="error" action={<Button onClick={() => void refetch()}>Retry</Button>}>
            Inventory could not be loaded. Check the connection and retry.
          </Alert>
        ) : (
          <>
            {renderPageControls()}
            <Box
              component="div"
              sx={{
                width: '100%',
                maxWidth: '100%',
                minWidth: 0,
                overflowX: 'auto',
                WebkitOverflowScrolling: 'touch',
                '& .inventory-grid': {
                  borderCollapse: 'collapse',
                  width: '100%',
                  minWidth: { xs: 980, lg: 1080 },
                  tableLayout: 'fixed',
                },
                '& .inventory-grid th:nth-of-type(1), & .inventory-grid td:nth-of-type(1)': {
                  width: 'max(320px, calc(100% - 760px))',
                  whiteSpace: 'normal',
                  overflow: 'visible',
                  textOverflow: 'clip',
                  wordBreak: 'break-word',
                },
                '& .inventory-grid th:nth-of-type(2), & .inventory-grid td:nth-of-type(2)': { width: 58 },
                '& .inventory-grid th:nth-of-type(3), & .inventory-grid td:nth-of-type(3)': { width: 116 },
                '& .inventory-grid th:nth-of-type(4), & .inventory-grid td:nth-of-type(4)': { width: 114 },
                '& .inventory-grid th:nth-of-type(5), & .inventory-grid td:nth-of-type(5)': { width: 112 },
                '& .inventory-grid th:nth-of-type(6), & .inventory-grid td:nth-of-type(6)': { width: 78 },
                '& .inventory-grid th:nth-of-type(7), & .inventory-grid td:nth-of-type(7)': { width: 134 },
                '& .inventory-grid th:nth-of-type(8), & .inventory-grid td:nth-of-type(8)': { width: 148 },
                '& .inventory-grid thead th': {
                  borderBottom: '1px solid rgba(0,0,0,0.14)',
                  background: 'rgba(255,255,255,0.98)',
                },
                '& .inventory-grid th, & .inventory-grid td': {
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                },
                '& .inventory-grid th:last-of-type, & .inventory-grid td:last-of-type': {
                  overflow: 'visible',
                },
                '& .inventory-grid td:last-of-type .MuiStack-root': {
                  flexWrap: 'nowrap',
                },
                '& .inventory-grid tbody tr > td': {
                  background: '#fff',
                  borderBottom: '1px solid rgba(0,0,0,0.08)',
                },
                '& .inventory-grid tbody tr.parent-row > td': {
                  background: 'rgba(20,92,59,0.06)',
                  borderTop: '2px solid rgba(20,92,59,0.35)',
                  borderBottom: '1px solid rgba(20,92,59,0.20)',
                },
                '& .inventory-grid tbody tr.batch-row > td': {
                  background: 'rgba(255,255,255,0.98)',
                  borderBottom: '1px dashed rgba(20,92,59,0.22)',
                },
                '& .inventory-grid tbody tr.batch-row.out-row > td': {
                  background: 'rgba(244,67,54,0.08)',
                  borderBottom: '1px dashed rgba(211,47,47,0.32)',
                },
              }}
            >
              <table className="table inventory-grid">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Rack</th>
                    <th>Brand</th>
                    <th>Category</th>
                    <th>Earliest Expiry</th>
                    <th>MRP</th>
                    <th>Stock</th>
                    <th>Actions</th>
                  </tr>
                </thead>

                <tbody>
                  {groups.flatMap((g) => {
                    const isOut = Number(g.totalStock || 0) <= 0

                    const parentRow = (
                      <tr
                        key={g.key}
                        className="parent-row"
                        onDoubleClick={() => openStockCardForGroup(g)}
                        style={{
                          background: isOut ? 'rgba(244,67,54,0.10)' : undefined,
                          opacity: 1,
                          cursor: 'pointer',
                        }}
                      >
                        <td style={{ padding: isSm ? '10px 8px' : undefined }}>
                          <Stack direction="row" alignItems="center" gap={1} flexWrap="wrap">
                            <span style={{ fontWeight: 700 }}>{g.name}</span>

                            {isOut && (
                              <Chip
                                size="small"
                                label="Out of stock"
                                variant="outlined"
                                sx={{ fontWeight: 800, borderRadius: 999 }}
                              />
                            )}

                            {Number(g.totalBatchCount || 0) > 1 && (
                              <Chip
                                size="small"
                                label={`${g.totalBatchCount} batches`}
                                variant="outlined"
                                sx={{ fontWeight: 800, borderRadius: 999 }}
                              />
                            )}

                            {/* ✅ ONLY show this chip when MRP differs across batches */}
                            {g.hasMrpVariance && (
                              <Chip
                                size="small"
                                label={`${g.mrpCount} MRPs`}
                                variant="outlined"
                                sx={{ fontWeight: 800, borderRadius: 999 }}
                              />
                            )}
                          </Stack>
                        </td>

                        <td>{g.rackLabel}</td>
                        <td>{g.brand || '-'}</td>
                        <td>{g.categoryName || '-'}</td>
                        <td>{g.expiryLabel}</td>
                        <td>{g.mrpLabel}</td>

                        <td>
                          {g.stockBreakdown?.hasLoose ? (
                            <Stack gap={0.5} alignItems="flex-start">
                              <Stack direction="row" gap={0.5} flexWrap="wrap">
                                <Chip
                                  size="small"
                                  label={unitStockLabel(g.stockBreakdown.packQty, g.stockBreakdown.packUnit)}
                                  sx={{ fontWeight: 900, borderRadius: 999 }}
                                />
                                <Chip
                                  size="small"
                                  label={unitStockLabel(g.stockBreakdown.looseQty, g.stockBreakdown.looseUnit)}
                                  variant="outlined"
                                  sx={{ fontWeight: 900, borderRadius: 999 }}
                                />
                              </Stack>
                              {g.stockBreakdown.conversionQty > 0 ? (
                                <Typography variant="caption" color="text.secondary">
                                  Eq {unitStockLabel(g.stockBreakdown.equivalentQty, g.stockBreakdown.looseUnit)}
                                </Typography>
                              ) : null}
                            </Stack>
                          ) : (
                            <Chip
                              size="small"
                              label={unitStockLabel(g.totalStock, g.stockBreakdown?.packUnit)}
                              sx={{ fontWeight: 900, borderRadius: 999 }}
                            />
                          )}
                        </td>

                        <td>
                          <Stack direction="row" gap={0.5} alignItems="center">
                            <Tooltip title="Manage Product">
                              <IconButton
                                size="small"
                                aria-label="Manage Product"
                                onClick={() => openRelatedProduct(g)}
                              >
                                <Inventory2OutlinedIcon fontSize="small" />
                              </IconButton>
                            </Tooltip>
                            <Tooltip title="Open Stock Card">
                              <IconButton
                                size="small"
                                aria-label="Open Stock Card"
                                component="a"
                                href={stockCardPathForGroup(g)}
                                target="_blank"
                                rel="noopener noreferrer"
                                onClick={(event) => event.stopPropagation()}
                              >
                                <OpenInNewIcon fontSize="small" />
                              </IconButton>
                            </Tooltip>

                            <Tooltip title="Edit (earliest visible batch)">
                              <IconButton size="small" onClick={() => handleEdit(g.displayItems[0], g)}>
                                <EditIcon fontSize="small" />
                              </IconButton>
                            </Tooltip>

                            <Tooltip title="Adjust Stock (earliest visible batch)">
                              <IconButton size="small" onClick={() => handleAdjust(g.displayItems[0])}>
                                <AddCircleOutlineIcon fontSize="small" />
                              </IconButton>
                            </Tooltip>
                          </Stack>
                        </td>
                      </tr>
                    )
                    const batchRows =
                      Number(g.displayItems?.length || 0) > 1
                        ? g.displayItems.map((it: any) => {
                            const batchOut = Number(it?.stock || 0) <= 0
                            return (
                              <tr
                                key={`${g.key}-batch-${it.id}`}
                                className={`batch-row${batchOut ? ' out-row' : ''}`}
                                onDoubleClick={() => openStockCardForBatch(g, it)}
                                style={{ cursor: 'pointer' }}
                              >
                                <td style={{ paddingLeft: isSm ? 8 : 24 }}>
                                  <Stack direction="row" alignItems="center" gap={1} flexWrap="wrap">
                                    <span style={{ fontWeight: 600 }}>
                                      Batch #{it.id}
                                    </span>
                                    <Chip
                                      size="small"
                                      label={it.is_loose_stock ? 'Loose' : 'Pack'}
                                      variant="outlined"
                                      sx={{ borderRadius: 999 }}
                                    />
                                    {batchOut && (
                                      <Chip size="small" label="Out of stock" variant="outlined" sx={{ borderRadius: 999 }} />
                                    )}
                                  </Stack>
                                </td>
                                <td>{it.rack_number ?? 0}</td>
                                <td>{g.brand || '-'}</td>
                                <td>{it.category_name || categoryNameById.get(Number(it.category_id)) || '-'}</td>
                                <td>{formatExpiry(it.expiry_date)}</td>
                                <td>{Number(it.mrp || 0)}</td>
                                <td>
                                  <Chip
                                    size="small"
                                    label={unitStockLabel(Number(it.stock || 0), it.stock_unit_label)}
                                    sx={{ fontWeight: 900, borderRadius: 999 }}
                                  />
                                </td>
                                <td>
                                  <Stack direction="row" gap={0.5} alignItems="center">
                                    <Tooltip title="Open Batch Stock Card">
                                      <IconButton
                                        size="small"
                                        aria-label="Open Batch Stock Card"
                                        component="a"
                                        href={stockCardPathForBatch(g, it)}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        onClick={(event) => event.stopPropagation()}
                                      >
                                        <OpenInNewIcon fontSize="small" />
                                      </IconButton>
                                    </Tooltip>

                                    <Tooltip title="Edit this batch">
                                      <IconButton size="small" onClick={() => handleEdit(it, g)}>
                                        <EditIcon fontSize="small" />
                                      </IconButton>
                                    </Tooltip>

                                    <Tooltip title="Adjust stock">
                                      <IconButton size="small" onClick={() => handleAdjust(it)}>
                                        <AddCircleOutlineIcon fontSize="small" />
                                      </IconButton>
                                    </Tooltip>
                                  </Stack>
                                </td>
                              </tr>
                            )
                          })
                        : []

                    return [parentRow, ...batchRows]
                  })}
                </tbody>
              </table>
            </Box>

            {(!isFetching && rows.length === 0) && (
              <Box sx={{ py: 3, textAlign: 'center' }}>
                <Typography variant="body2" color="text.secondary">
                  No items found.
                </Typography>
              </Box>
            )}
            {renderPageControls()}
          </>
        )}
      </Paper>

      <ItemForm
        open={openForm}
        initial={editing}
        items={rows}
        categories={categoriesQ.data || []}
        onClose={() => setOpenForm(false)}
        onSubmit={(values) => {
          if (!editing?.id && !String(values.expiry_date || '').trim()) {
            toast.push('Expiry date is required for new inventory items', 'error')
            return
          }
          if (editing?.id) {
            mUpdate.mutate({
              id: editing.id,
              payload: values,
              categoryScopeItemIds: Array.isArray(editing.category_scope_item_ids) ? editing.category_scope_item_ids : [editing.id],
              originalCategoryId: editing.category_id ?? null,
            })
          }
          else mCreate.mutate(values)
          setOpenForm(false)
        }}
      />

      <Dialog open={productOpen} onClose={() => setProductOpen(false)} fullWidth maxWidth="sm">
        <DialogTitle>{productId ? 'Manage Product' : 'Add Product Master'}</DialogTitle>
        <DialogContent dividers>
          <Stack gap={2} sx={{ pt: 1 }}>
            <TextField
              label="Product Name"
              value={productForm.name}
              onChange={(e) => setProductForm((prev) => ({ ...prev, name: e.target.value }))}
              fullWidth
            />
            <Stack direction={{ xs: 'column', sm: 'row' }} gap={1}>
              <TextField
                select
                label="Brand"
                value={productForm.brand || ''}
                onChange={(e) => setProductForm((prev) => ({ ...prev, brand: e.target.value }))}
                fullWidth
              >
                <MenuItem value="">No Brand</MenuItem>
                {(brandsQ.data || []).map((brand) => (
                  <MenuItem key={brand.id} value={brand.name}>
                    {brand.name}
                  </MenuItem>
                ))}
              </TextField>
              <Button variant="outlined" onClick={() => setProductBrandOpen(true)} sx={{ whiteSpace: 'nowrap', height: 40 }}>
                New Brand
              </Button>
            </Stack>
            <Stack direction={{ xs: 'column', sm: 'row' }} gap={1}>
              <TextField
                select
                label="Category"
                value={productForm.category_id ? String(productForm.category_id) : ''}
                onChange={(e) => setProductForm((prev) => ({ ...prev, category_id: e.target.value ? Number(e.target.value) : undefined }))}
                fullWidth
              >
                <MenuItem value="">No Category</MenuItem>
                {(categoriesQ.data || []).map((category) => (
                  <MenuItem key={category.id} value={String(category.id)}>
                    {category.name}
                  </MenuItem>
                ))}
              </TextField>
              <Button variant="outlined" onClick={() => setProductCategoryOpen(true)} sx={{ whiteSpace: 'nowrap', height: 40 }}>
                New Category
              </Button>
            </Stack>
            <Stack direction={{ xs: 'column', sm: 'row' }} gap={2}>
              <TextField
                label="Default Rack"
                type="number"
                value={productForm.default_rack_number ?? 0}
                onChange={(e) => setProductForm((prev) => ({ ...prev, default_rack_number: Number(e.target.value || 0) }))}
                fullWidth
              />
              <TextField
                label="Printed Price"
                type="number"
                value={productForm.printed_price ?? 0}
                onChange={(e) => setProductForm((prev) => ({ ...prev, printed_price: Number(e.target.value || 0) }))}
                fullWidth
              />
            </Stack>
            <FormControlLabel
              control={
                <Switch
                  checked={Boolean(productForm.loose_sale_enabled)}
                  onChange={(e) => setProductLooseSaleEnabled(e.target.checked)}
                />
              }
              label="Enable loose stock"
            />
            {!productForm.loose_sale_enabled ? (
              <TextField
                label="Stock Unit"
                value={productForm.parent_unit_name || ''}
                onChange={(e) => setProductForm((prev) => ({ ...prev, parent_unit_name: e.target.value }))}
                placeholder="Piece, Bottle, Box..."
                helperText="Unit used to display and sell this product"
                fullWidth
              />
            ) : (
              <Stack direction={{ xs: 'column', sm: 'row' }} gap={2}>
                <TextField
                  label="Parent Unit"
                  value={productForm.parent_unit_name || ''}
                  onChange={(e) => setProductForm((prev) => ({ ...prev, parent_unit_name: e.target.value }))}
                  placeholder="Strip"
                  fullWidth
                />
                <TextField
                  label="Loose Unit"
                  value={productForm.child_unit_name || ''}
                  onChange={(e) => setProductForm((prev) => ({ ...prev, child_unit_name: e.target.value }))}
                  placeholder="Tablet"
                  fullWidth
                />
                <TextField
                  label="Units per Parent"
                  type="number"
                  value={productForm.default_conversion_qty ?? ''}
                  onChange={(e) => setProductForm((prev) => ({ ...prev, default_conversion_qty: e.target.value ? Number(e.target.value) : undefined }))}
                  inputProps={{ min: 1, step: 1 }}
                  fullWidth
                />
              </Stack>
            )}
          </Stack>
        </DialogContent>
        <DialogActions>
          {productId ? (
            <Button
              color="error"
              startIcon={<DeleteIcon />}
              disabled={mDeleteProduct.isPending || mSaveProduct.isPending}
              onClick={() => {
                const ok = window.confirm(`Delete product master "${productForm.name.trim()}" only if it has no stock or purchase links. If this duplicate came from a purchase, use Merge from Manage Product instead.`)
                if (ok) mDeleteProduct.mutate(Number(productId))
              }}
            >
              Delete
            </Button>
          ) : null}
          <Box sx={{ flex: 1 }} />
          <Button onClick={() => setProductOpen(false)}>Cancel</Button>
          <Button
            variant="contained"
            onClick={saveProductMaster}
            disabled={mSaveProduct.isPending || mDeleteProduct.isPending}
          >
            {mSaveProduct.isPending ? 'Saving...' : 'Save Product'}
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog open={productBrandOpen} onClose={() => setProductBrandOpen(false)} fullWidth maxWidth="xs">
        <DialogTitle>Add Brand</DialogTitle>
        <DialogContent dividers>
          <TextField
            label="Brand Name"
            value={productBrandName}
            onChange={(e) => setProductBrandName(e.target.value)}
            autoFocus
            fullWidth
            sx={{ mt: 1 }}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setProductBrandOpen(false)}>Cancel</Button>
          <Button
            variant="contained"
            onClick={() => {
              const name = productBrandName.trim()
              if (!name) return toast.push('Brand name is required', 'error')
              mCreateProductBrand.mutate(name)
            }}
            disabled={mCreateProductBrand.isPending}
          >
            Save Brand
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog open={productCategoryOpen} onClose={() => setProductCategoryOpen(false)} fullWidth maxWidth="xs">
        <DialogTitle>Add Category</DialogTitle>
        <DialogContent dividers>
          <TextField
            label="Category Name"
            value={productCategoryName}
            onChange={(e) => setProductCategoryName(e.target.value)}
            autoFocus
            fullWidth
            sx={{ mt: 1 }}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setProductCategoryOpen(false)}>Cancel</Button>
          <Button
            variant="contained"
            onClick={() => {
              const name = productCategoryName.trim()
              if (!name) return toast.push('Category name is required', 'error')
              mCreateProductCategory.mutate(name)
            }}
            disabled={mCreateProductCategory.isPending}
          >
            Save Category
          </Button>
        </DialogActions>
      </Dialog>

      <AdjustStockDialog
        open={adjustId != null}
        itemName={adjustName}
        onClose={() => {
          setAdjustId(null)
          setAdjustName('')
        }}
        onConfirm={(delta) => {
          if (adjustId != null) mAdjust.mutate({ id: adjustId, delta })
          setAdjustId(null)
          setAdjustName('')
        }}
      />
    </Stack>
  )
}
