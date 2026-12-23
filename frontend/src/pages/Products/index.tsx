import { requestError } from '../../lib/requestError'
import type { RequestError } from '../../lib/requestError'
import { useEffect, useMemo, useState } from 'react'
import {
  Autocomplete,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  IconButton,
  Menu,
  MenuItem,
  Pagination,
  Paper,
  Stack,
  Switch,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material'
import AddIcon from '@mui/icons-material/Add'
import CallMergeIcon from '@mui/icons-material/CallMerge'
import KeyboardDoubleArrowDownIcon from '@mui/icons-material/KeyboardDoubleArrowDown'
import KeyboardDoubleArrowUpIcon from '@mui/icons-material/KeyboardDoubleArrowUp'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useLocation, useSearchParams } from 'react-router-dom'
import {
  notifyProductMasterChanged,
  subscribeProductMasterChanged,
} from '../../lib/productMasterEvents'
import {
  findSimilarProductName,
  productNameSimilarity,
  similarProductWarningMessage,
} from '../../lib/productSimilarity'
import {
  createProduct,
  addHomeProductStock,
  createBrand,
  createCategory,
  deleteProduct,
  fetchAllProducts,
  fetchBrands,
  fetchCategories,
  fetchProductsPage,
  mergeProduct,
  type ProductPage,
  type ProductPayload,
  updateProduct,
} from '../../services/products'
import type { Category, Product } from '../../lib/types'
import { useToast } from '../../components/ui/Toaster'

type ProductForm = ProductPayload & {
  is_active?: boolean
}

const NO_CATEGORY_FILTER = '__no_category__'
type CategoryFilterValue = number | typeof NO_CATEGORY_FILTER | null

const emptyForm: ProductForm = {
  name: '',
  alias: '',
  brand: '',
  category_id: undefined,
  default_rack_number: 0,
  printed_price: 0,
  loose_sale_enabled: false,
  parent_unit_name: '',
  child_unit_name: '',
  default_conversion_qty: undefined,
  opening_quantity: 0,
  opening_expiry_date: '',
  opening_cost_price: 0,
}

export default function ProductsPage() {
  const toast = useToast()
  const queryClient = useQueryClient()
  const [searchParams] = useSearchParams()
  const location = useLocation()
  const homeProductsMode = location.pathname === '/home-products'
  const [q, setQ] = useState(searchParams.get('q') || '')
  const [brandFilter, setBrandFilter] = useState(searchParams.get('brand') || '')
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilterValue>(null)
  const [showInactive, setShowInactive] = useState(false)
  const [page, setPage] = useState(0)
  const [rowsPerPage, setRowsPerPage] = useState(25)
  const [open, setOpen] = useState(false)
  const [editing, setEditing] = useState<Product | null>(null)
  const [form, setForm] = useState<ProductForm>(emptyForm)
  const [brandDialogOpen, setBrandDialogOpen] = useState(false)
  const [categoryDialogOpen, setCategoryDialogOpen] = useState(false)
  const [mergeSource, setMergeSource] = useState<Product | null>(null)
  const [mergeTarget, setMergeTarget] = useState<Product | null>(null)
  const [actionsAnchor, setActionsAnchor] = useState<HTMLElement | null>(null)
  const [actionsProduct, setActionsProduct] = useState<Product | null>(null)
  const [mergeOptionsOpen, setMergeOptionsOpen] = useState(false)
  const [newBrandName, setNewBrandName] = useState('')
  const [newCategoryName, setNewCategoryName] = useState('')
  const [showScrollJumps, setShowScrollJumps] = useState(false)
  const [stockProduct, setStockProduct] = useState<Product | null>(null)
  const [stockForm, setStockForm] = useState({ quantity: 0, mrp: 0, cost_price: 0, expiry_date: '', rack_number: 0, note: '' })

  useEffect(() => {
    setQ(searchParams.get('q') || '')
    setBrandFilter(searchParams.get('brand') || '')
  }, [searchParams])

  useEffect(() => {
    setPage(0)
  }, [q, brandFilter, categoryFilter, rowsPerPage, showInactive])

  useEffect(() => {
    return subscribeProductMasterChanged(() => {
      queryClient.invalidateQueries({ queryKey: ['products-master'] })
      queryClient.invalidateQueries({ queryKey: ['product-merge-options'] })
      queryClient.invalidateQueries({ queryKey: ['brand-master'] })
      queryClient.invalidateQueries({ queryKey: ['product-categories-master'] })
    })
  }, [queryClient])

  useEffect(() => {
    let hideTimer: number | undefined

    function pageCanScroll() {
      return document.documentElement.scrollHeight > window.innerHeight + 8
    }

    function revealScrollJumps() {
      if (!pageCanScroll()) {
        setShowScrollJumps(false)
        return
      }
      setShowScrollJumps(true)
      if (hideTimer) window.clearTimeout(hideTimer)
      hideTimer = window.setTimeout(() => setShowScrollJumps(false), 1600)
    }

    function handleResize() {
      if (!pageCanScroll()) setShowScrollJumps(false)
    }

    window.addEventListener('scroll', revealScrollJumps, { passive: true })
    window.addEventListener('resize', handleResize)
    return () => {
      if (hideTimer) window.clearTimeout(hideTimer)
      window.removeEventListener('scroll', revealScrollJumps)
      window.removeEventListener('resize', handleResize)
    }
  }, [])

  const categoriesQ = useQuery<Category[], Error>({
    queryKey: ['product-categories-master', { active_only: false }],
    queryFn: () => fetchCategories({ active_only: false }),
  })

  const brandsQ = useQuery({
    queryKey: ['brand-master', { active_only: true }],
    queryFn: () => fetchBrands({ active_only: true }),
  })

  const productsQ = useQuery<ProductPage, Error>({
    queryKey: ['products-master', homeProductsMode, q, brandFilter, categoryFilter, showInactive, page, rowsPerPage],
    queryFn: () =>
      fetchProductsPage({
        q: q.trim() || undefined,
        brand: brandFilter.trim() || undefined,
        category_id: typeof categoryFilter === 'number' ? categoryFilter : undefined,
        uncategorized_only: categoryFilter === NO_CATEGORY_FILTER,
        active_only: !showInactive,
        inactive_only: showInactive,
        is_home_product: homeProductsMode ? true : undefined,
        limit: rowsPerPage,
        offset: page * rowsPerPage,
      }),
    placeholderData: keepPreviousData,
    refetchOnMount: 'always',
    staleTime: 0,
  })

  const mergeOptionsQ = useQuery<Product[], Error>({
    queryKey: ['product-merge-options'],
    // Load every product before MUI applies its client-side text filter. Asking
    // the API for the source's exact name hid legitimate near-duplicates such
    // as "Supari Pak" and "Suparipak" from each other's merge picker.
    queryFn: () => fetchAllProducts({ active_only: false }),
    enabled: Boolean(mergeSource),
  })

  const createM = useMutation({
    mutationFn: createProduct,
    onSuccess: () => {
      toast.push('Product saved', 'success')
      queryClient.invalidateQueries({ queryKey: ['products-master'] })
      queryClient.invalidateQueries({ queryKey: ['brand-master'] })
      queryClient.invalidateQueries({ queryKey: ['billing-items'] })
      notifyProductMasterChanged()
      closeForm()
    },
    onError: (err: RequestError) => toast.push(String(err?.response?.data?.detail || err?.message || 'Failed to save product'), 'error'),
  })

  const updateM = useMutation({
    mutationFn: ({ id, payload }: { id: number; payload: ProductForm }) => updateProduct(id, payload),
    onSuccess: () => {
      toast.push('Product updated', 'success')
      queryClient.invalidateQueries({ queryKey: ['products-master'] })
      queryClient.invalidateQueries({ queryKey: ['brand-master'] })
      queryClient.invalidateQueries({ queryKey: ['billing-items'] })
      notifyProductMasterChanged()
      closeForm()
    },
    onError: (err: RequestError) => toast.push(String(err?.response?.data?.detail || err?.message || 'Failed to update product'), 'error'),
  })

  const deleteM = useMutation({
    mutationFn: (id: number) => deleteProduct(id),
    onSuccess: () => {
      toast.push('Product deleted', 'success')
      queryClient.invalidateQueries({ queryKey: ['products-master'] })
      queryClient.invalidateQueries({ queryKey: ['inventory-products-master'] })
      queryClient.invalidateQueries({ queryKey: ['inventory-items'] })
      queryClient.invalidateQueries({ queryKey: ['billing-items'] })
      queryClient.invalidateQueries({ queryKey: ['lots'] })
      notifyProductMasterChanged()
    },
    onError: (err: RequestError) => toast.push(String(err?.response?.data?.detail || err?.message || 'Failed to delete product'), 'error'),
  })

  const restoreM = useMutation({
    mutationFn: (id: number) => updateProduct(id, { is_active: true }),
    onSuccess: () => {
      toast.push('Product restored', 'success')
      queryClient.invalidateQueries({ queryKey: ['products-master'] })
      queryClient.invalidateQueries({ queryKey: ['inventory-products-master'] })
      queryClient.invalidateQueries({ queryKey: ['inventory-items'] })
      queryClient.invalidateQueries({ queryKey: ['billing-items'] })
      queryClient.invalidateQueries({ queryKey: ['lots'] })
      notifyProductMasterChanged()
    },
    onError: (err: RequestError) => toast.push(String(err?.response?.data?.detail || err?.message || 'Failed to restore product'), 'error'),
  })

  const mergeM = useMutation({
    mutationFn: ({ sourceId, targetId }: { sourceId: number; targetId: number }) => mergeProduct(sourceId, targetId),
    onSuccess: (result) => {
      toast.push(
        `Merged product. Moved ${result.moved_items} stock rows and ${result.moved_purchase_items} purchase rows.`,
        'success',
      )
      setMergeSource(null)
      setMergeTarget(null)
      queryClient.invalidateQueries({ queryKey: ['products-master'] })
      queryClient.invalidateQueries({ queryKey: ['product-merge-options'] })
      queryClient.invalidateQueries({ queryKey: ['inventory-products-master'] })
      queryClient.invalidateQueries({ queryKey: ['inventory-items'] })
      queryClient.invalidateQueries({ queryKey: ['billing-items'] })
      queryClient.invalidateQueries({ queryKey: ['lots'] })
      notifyProductMasterChanged()
    },
    onError: (err: RequestError) => toast.push(String(err?.response?.data?.detail || err?.message || 'Failed to merge product'), 'error'),
  })

  const addStockM = useMutation({
    mutationFn: ({ id, payload }: { id: number; payload: typeof stockForm }) => addHomeProductStock(id, payload),
    onSuccess: () => {
      toast.push('Home product quantity added', 'success')
      setStockProduct(null)
      queryClient.invalidateQueries({ queryKey: ['inventory-items'] })
      queryClient.invalidateQueries({ queryKey: ['billing-items'] })
      queryClient.invalidateQueries({ queryKey: ['lots'] })
    },
    onError: (err: RequestError) => toast.push(String(err?.response?.data?.detail || err?.message || 'Failed to add quantity'), 'error'),
  })

  const categories = categoriesQ.data || []
  const createBrandM = useMutation({
    mutationFn: createBrand,
    onSuccess: (brand) => {
      toast.push('Brand added', 'success')
      queryClient.invalidateQueries({ queryKey: ['brand-master'] })
      notifyProductMasterChanged()
      patchForm({ brand: brand.name })
      setNewBrandName('')
      setBrandDialogOpen(false)
    },
    onError: (err: RequestError) => toast.push(String(err?.response?.data?.detail || err?.message || 'Failed to add brand'), 'error'),
  })

  const createCategoryM = useMutation({
    mutationFn: createCategory,
    onSuccess: (category) => {
      toast.push('Category added', 'success')
      queryClient.invalidateQueries({ queryKey: ['product-categories-master'] })
      queryClient.invalidateQueries({ queryKey: ['billing-product-categories'] })
      notifyProductMasterChanged()
      patchForm({ category_id: Number(category.id) })
      setNewCategoryName('')
      setCategoryDialogOpen(false)
    },
    onError: (err: RequestError) => toast.push(String(err?.response?.data?.detail || err?.message || 'Failed to add category'), 'error'),
  })

  const brandNames = (brandsQ.data || []).map((brand) => brand.name)
  const categoryName = (id?: number | null) => categories.find((category) => Number(category.id) === Number(id))?.name || '-'

  const rows = useMemo(() => {
    return productsQ.data?.items || []
  }, [productsQ.data?.items])
  const totalProducts = productsQ.data?.total || 0
  const totalPages = Math.max(1, Math.ceil(totalProducts / rowsPerPage))
  const pageStart = rows.length > 0 ? page * rowsPerPage + 1 : 0
  const pageEnd = rows.length > 0 ? page * rowsPerPage + rows.length : 0
  const mergeOptions = useMemo(() => {
    const sourceId = Number(mergeSource?.id || 0)
    const sourceName = mergeSource?.name || ''
    return (mergeOptionsQ.data || [])
      .filter((product) => Number(product.id) !== sourceId)
      .sort((left, right) => (
        productNameSimilarity(sourceName, right.name) - productNameSimilarity(sourceName, left.name)
      ))
  }, [mergeOptionsQ.data, mergeSource?.id, mergeSource?.name])

  useEffect(() => {
    if (productsQ.isFetching) return
    if (totalProducts === 0 && page !== 0) setPage(0)
    else if (page > totalPages - 1) setPage(totalPages - 1)
  }, [page, productsQ.isFetching, totalPages, totalProducts])

  function openAdd() {
    setEditing(null)
    setForm({ ...emptyForm, is_home_product: homeProductsMode })
    setOpen(true)
  }

  function openEdit(row: Product) {
    setEditing(row)
    setForm({
      name: row.name,
      alias: row.alias || '',
      brand: row.brand || '',
      category_id: row.category_id || undefined,
      default_rack_number: row.default_rack_number || 0,
      printed_price: row.printed_price || 0,
      loose_sale_enabled: Boolean(row.loose_sale_enabled),
      parent_unit_name: row.parent_unit_name || '',
      child_unit_name: row.child_unit_name || '',
      default_conversion_qty: row.default_conversion_qty || undefined,
      is_home_product: Boolean(row.is_home_product),
    })
    setOpen(true)
  }

  function openAddQuantity(row: Product) {
    setStockProduct(row)
    setStockForm({ quantity: 0, mrp: Number(row.printed_price || 0), cost_price: 0, expiry_date: '', rack_number: Number(row.default_rack_number || 0), note: '' })
  }

  function submitAddQuantity() {
    if (!stockProduct) return
    if (stockForm.quantity <= 0 || stockForm.mrp <= 0) {
      toast.push('Quantity and MRP are required', 'error')
      return
    }
    addStockM.mutate({ id: Number(stockProduct.id), payload: stockForm })
  }

  function closeForm() {
    setOpen(false)
    setEditing(null)
    setForm(emptyForm)
  }

  function patchForm(patch: Partial<ProductForm>) {
    setForm((prev) => ({ ...prev, ...patch }))
  }

  function setLooseSaleEnabled(next: boolean) {
    if (!next && form.loose_sale_enabled) {
      const ok = window.confirm(
        'Disable loose stock for this product? New parent units cannot be opened after this, but existing loose stock, bills, returns, and ledgers will remain usable.'
      )
      if (!ok) return
    }
    patchForm({ loose_sale_enabled: next })
  }

  async function confirmSimilarProductCreate(payload: ProductForm) {
    const candidates = await fetchAllProducts({ active_only: false })
    const match = findSimilarProductName(candidates, payload.name)
    if (!match) return true
    return window.confirm(similarProductWarningMessage(payload.name, match))
  }

  async function save() {
    const payload: ProductForm = {
      ...form,
      name: form.name.trim(),
      alias: form.alias?.trim() || undefined,
      brand: form.brand?.trim() || undefined,
      category_id: form.category_id || undefined,
      default_rack_number: Number(form.default_rack_number || 0),
      printed_price: Number(form.printed_price || 0),
      loose_sale_enabled: Boolean(form.loose_sale_enabled),
      parent_unit_name: form.parent_unit_name?.trim() || (form.loose_sale_enabled ? 'Pack' : 'Unit'),
      child_unit_name: form.loose_sale_enabled ? form.child_unit_name?.trim() || undefined : undefined,
      default_conversion_qty: form.loose_sale_enabled ? Number(form.default_conversion_qty || 1) : undefined,
      is_home_product: homeProductsMode ? true : Boolean(form.is_home_product),
      opening_quantity: homeProductsMode && !editing ? Number(form.opening_quantity || 0) : 0,
      opening_expiry_date: homeProductsMode && !editing ? form.opening_expiry_date || undefined : undefined,
      opening_cost_price: homeProductsMode && !editing ? Number(form.opening_cost_price || 0) : 0,
    }
    if (!payload.name) {
      toast.push('Product name is required', 'error')
      return
    }
    if (payload.default_rack_number! < 0) {
      toast.push('Default rack cannot be negative', 'error')
      return
    }
    if (payload.printed_price! < 0) {
      toast.push('Printed price cannot be negative', 'error')
      return
    }
    if (editing) updateM.mutate({ id: Number(editing.id), payload })
    else {
      try {
        const ok = await confirmSimilarProductCreate(payload)
        if (ok) createM.mutate(payload)
      } catch (caught) {
        const err = requestError(caught)
        toast.push(String(err?.response?.data?.detail || err?.message || 'Could not check similar products'), 'error')
      }
    }
  }

  function resetFilters() {
    setQ('')
    setBrandFilter('')
    setCategoryFilter(null)
    setPage(0)
  }

  function scrollToPageTop() {
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  function scrollToPageBottom() {
    window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'smooth' })
  }

  function renderPager(position: 'top' | 'bottom') {
    return (
      <Stack
        direction={{ xs: 'column', md: 'row' }}
        gap={1}
        justifyContent="space-between"
        alignItems={{ xs: 'stretch', md: 'center' }}
        sx={{ mt: position === 'bottom' ? 1.5 : 0, mb: position === 'top' ? 1.5 : 0 }}
      >
        <Stack direction="row" gap={0.5} alignItems="center" justifyContent={{ xs: 'space-between', md: 'flex-start' }}>
          <Typography variant="body2" color="text.secondary">
            Showing {pageStart}-{pageEnd} of {totalProducts}
          </Typography>
        </Stack>
        <Stack direction={{ xs: 'column', sm: 'row' }} gap={1} alignItems={{ xs: 'stretch', sm: 'center' }} justifyContent="flex-end">
          <TextField
            select
            size="small"
            label="Rows"
            value={rowsPerPage}
            onChange={(e) => {
              setRowsPerPage(Number(e.target.value))
              setPage(0)
            }}
            sx={{ width: { xs: '100%', sm: 110 } }}
          >
            <MenuItem value={10}>10</MenuItem>
            <MenuItem value={25}>25</MenuItem>
            <MenuItem value={50}>50</MenuItem>
          </TextField>
          <Pagination
            color="primary"
            count={totalPages}
            disabled={productsQ.isFetching}
            page={page + 1}
            onChange={(_, nextPage) => setPage(nextPage - 1)}
            showFirstButton
            showLastButton
            siblingCount={1}
            boundaryCount={1}
            sx={{
              '& .MuiPagination-ul': {
                justifyContent: { xs: 'center', sm: 'flex-end' },
              },
            }}
          />
        </Stack>
      </Stack>
    )
  }

  function saveQuickBrand() {
    const name = newBrandName.trim()
    if (!name) {
      toast.push('Brand name is required', 'error')
      return
    }
    createBrandM.mutate(name)
  }

  function saveQuickCategory() {
    const name = newCategoryName.trim()
    if (!name) {
      toast.push('Category name is required', 'error')
      return
    }
    createCategoryM.mutate(name)
  }

  function deleteRow(row: Product) {
    const ok = window.confirm(`Delete product "${row.name}" only if it has no stock or purchase links. If this duplicate came from a purchase, use Merge instead.`)
    if (ok) deleteM.mutate(Number(row.id))
  }

  function openMerge(row: Product) {
    setMergeSource(row)
    setMergeTarget(null)
    setMergeOptionsOpen(false)
  }

  function closeMerge() {
    setMergeSource(null)
    setMergeTarget(null)
    setMergeOptionsOpen(false)
  }

  function submitMerge() {
    if (!mergeSource || !mergeTarget) return
    const ok = window.confirm(
      `Merge "${mergeSource.name}" into "${mergeTarget.name}"? Stock batches, lots, and purchase rows will move to the target product.`
    )
    if (ok) mergeM.mutate({ sourceId: Number(mergeSource.id), targetId: Number(mergeTarget.id) })
  }

  return (
    <Stack gap={2}>
      <Box
        sx={(theme) => ({
          position: 'fixed',
          right: { xs: 6, sm: 10 },
          top: '50%',
          transform: 'translateY(-50%)',
          zIndex: theme.zIndex.tooltip,
          opacity: showScrollJumps ? 1 : 0,
          pointerEvents: showScrollJumps ? 'auto' : 'none',
          transition: 'opacity 160ms ease',
        })}
      >
        <Stack
          gap={0.5}
          sx={(theme) => ({
            bgcolor: 'background.paper',
            border: `1px solid ${theme.palette.divider}`,
            borderRadius: 1,
            boxShadow: theme.shadows[3],
            p: 0.25,
          })}
        >
          <Tooltip title="Top of page" placement="left">
            <IconButton size="small" onClick={scrollToPageTop} aria-label="Top of page">
              <KeyboardDoubleArrowUpIcon fontSize="small" />
            </IconButton>
          </Tooltip>
          <Tooltip title="Bottom of page" placement="left">
            <IconButton size="small" onClick={scrollToPageBottom} aria-label="Bottom of page">
              <KeyboardDoubleArrowDownIcon fontSize="small" />
            </IconButton>
          </Tooltip>
        </Stack>
      </Box>

      <Stack direction={{ xs: 'column', md: 'row' }} justifyContent="space-between" gap={2}>
        <Box>
          <Typography variant="h5">{homeProductsMode ? 'Home Products' : 'Manage Product'}</Typography>
          {homeProductsMode && (
            <Typography variant="body2" color="text.secondary">
              Products made in-house. They use the normal inventory, billing, returns, stock ledger, sales book, and reports.
            </Typography>
          )}
        </Box>
        <Button variant="contained" startIcon={<AddIcon />} onClick={openAdd}>
          {homeProductsMode ? 'Add Home Product' : 'Add Product'}
        </Button>
      </Stack>

      <Paper sx={{ p: 2 }}>
        <Stack direction={{ xs: 'column', md: 'row' }} gap={2} alignItems={{ md: 'center' }}>
          <TextField label="Search" value={q} onChange={(e) => setQ(e.target.value)} fullWidth />
          <TextField
            select
            label="Brand"
            value={brandFilter}
            onChange={(e) => setBrandFilter(e.target.value)}
            sx={{ minWidth: 180 }}
          >
            <MenuItem value="">All</MenuItem>
            {brandNames.map((brand) => (
              <MenuItem key={brand} value={brand}>{brand}</MenuItem>
            ))}
          </TextField>
          <TextField
            select
            label="Category"
            value={categoryFilter ?? ''}
            onChange={(e) => {
              const value = e.target.value
              if (!value) setCategoryFilter(null)
              else if (value === NO_CATEGORY_FILTER) setCategoryFilter(NO_CATEGORY_FILTER)
              else setCategoryFilter(Number(value))
            }}
            sx={{ minWidth: 220 }}
          >
            <MenuItem value="">All</MenuItem>
            <MenuItem value={NO_CATEGORY_FILTER}>No category</MenuItem>
            {categories.map((category) => (
              <MenuItem key={category.id} value={category.id}>{category.name}</MenuItem>
            ))}
          </TextField>
          <Button variant="outlined" onClick={resetFilters}>
            Reset
          </Button>
          <FormControlLabel
            control={
              <Switch
                checked={showInactive}
                onChange={(e) => setShowInactive(e.target.checked)}
              />
            }
            label="Deleted only"
            sx={{ whiteSpace: 'nowrap' }}
          />
        </Stack>
      </Paper>

      <Paper sx={{ p: 2 }}>
        <Stack direction={{ xs: 'column', md: 'row' }} justifyContent="space-between" gap={1} sx={{ mb: 1.5 }}>
          <Typography variant="subtitle1" fontWeight={700}>{homeProductsMode ? 'Home Product List' : 'Product List'}</Typography>
          <Typography variant="body2" color="text.secondary">
            Page {page + 1} of {totalPages} • {rows.length} products
          </Typography>
        </Stack>
        {renderPager('top')}
        <Box sx={{ overflowX: 'auto' }}>
          <table className="table products-table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Brand</th>
                <th>Alias</th>
                <th>Category</th>
                <th>Rack</th>
                <th>Printed Price</th>
                {!homeProductsMode && <th>Type</th>}
                <th>Status</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr
                  key={row.id}
                  onDoubleClick={() => openEdit(row)}
                  style={{
                    cursor: 'pointer',
                    background: row.is_active ? undefined : '#ffebee',
                    opacity: row.is_active ? 1 : 0.9,
                  }}
                >
                  <td>{row.name}</td>
                  <td>{row.brand || '-'}</td>
                  <td>{row.alias || '-'}</td>
                  <td>{categoryName(row.category_id)}</td>
                  <td>{row.default_rack_number || 0}</td>
                  <td>{Number(row.printed_price || 0).toFixed(2)}</td>
                  {!homeProductsMode && <td>{row.is_home_product ? 'Home' : 'Regular'}</td>}
                  <td>{row.is_active ? 'Active' : 'Deleted'}</td>
                  <td className="product-actions-cell">
                    <Button
                      size="small"
                      variant="outlined"
                      onClick={(event) => {
                        event.stopPropagation()
                        setActionsAnchor(event.currentTarget)
                        setActionsProduct(row)
                      }}
                    >
                      Actions
                    </Button>
                  </td>
                </tr>
              ))}
              {rows.length === 0 && (
                <tr>
                  <td colSpan={homeProductsMode ? 8 : 9}>
                    <Box p={2} color="text.secondary">No products found.</Box>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </Box>
        <Menu
          anchorEl={actionsAnchor}
          open={Boolean(actionsAnchor)}
          onClose={() => {
            setActionsAnchor(null)
            setActionsProduct(null)
          }}
        >
          <MenuItem
            onClick={() => {
              const product = actionsProduct
              setActionsAnchor(null)
              setActionsProduct(null)
              if (product) openEdit(product)
            }}
          >
            Edit
          </MenuItem>
          {homeProductsMode && actionsProduct?.is_active && (
            <MenuItem
              onClick={() => {
                const product = actionsProduct
                setActionsAnchor(null)
                setActionsProduct(null)
                if (product) openAddQuantity(product)
              }}
            >
              Add Quantity
            </MenuItem>
          )}
          <MenuItem
            disabled={mergeM.isPending}
            onClick={() => {
              const product = actionsProduct
              setActionsAnchor(null)
              setActionsProduct(null)
              if (product) openMerge(product)
            }}
          >
            Merge
          </MenuItem>
          {actionsProduct?.is_active ? (
            <MenuItem
              disabled={deleteM.isPending}
              sx={{ color: 'error.main' }}
              onClick={() => {
                const product = actionsProduct
                setActionsAnchor(null)
                setActionsProduct(null)
                if (product) deleteRow(product)
              }}
            >
              Delete
            </MenuItem>
          ) : (
            <MenuItem
              disabled={restoreM.isPending}
              onClick={() => {
                const product = actionsProduct
                setActionsAnchor(null)
                setActionsProduct(null)
                if (product) restoreM.mutate(Number(product.id))
              }}
            >
              Restore
            </MenuItem>
          )}
        </Menu>
        {renderPager('bottom')}
      </Paper>

      <Dialog open={open} onClose={closeForm} fullWidth maxWidth="md">
        <DialogTitle>{editing ? `Edit ${homeProductsMode ? 'Home ' : ''}Product` : `Add ${homeProductsMode ? 'Home ' : ''}Product`}</DialogTitle>
        <DialogContent dividers>
          <Stack gap={2} sx={{ mt: 1 }}>
            <Stack direction={{ xs: 'column', md: 'row' }} gap={2}>
              <TextField
                label="Product Name"
                value={form.name}
                onChange={(e) => patchForm({ name: e.target.value })}
                fullWidth
                required
              />
              <TextField
                label="Alias"
                value={form.alias || ''}
                onChange={(e) => patchForm({ alias: e.target.value })}
                fullWidth
              />
            </Stack>
            <Stack direction={{ xs: 'column', md: 'row' }} gap={2}>
              <Stack direction="row" gap={1} sx={{ flex: 1 }}>
                <Autocomplete
                  freeSolo
                  options={brandNames}
                  value={form.brand || ''}
                  onChange={(_, value) => patchForm({ brand: typeof value === 'string' ? value : value || '' })}
                  onInputChange={(_, value) => patchForm({ brand: value })}
                  renderInput={(params) => <TextField {...params} label="Brand" fullWidth helperText="Choose or add a brand" />}
                  sx={{ flex: 1 }}
                />
                <Button variant="outlined" onClick={() => setBrandDialogOpen(true)} sx={{ height: 40, whiteSpace: 'nowrap' }}>New</Button>
              </Stack>
              <Stack direction="row" gap={1} sx={{ flex: 1 }}>
                <TextField
                  select
                  label="Category"
                  value={form.category_id ?? ''}
                  onChange={(e) => patchForm({ category_id: e.target.value ? Number(e.target.value) : undefined })}
                  fullWidth
                >
                  <MenuItem value="">No category</MenuItem>
                  {categories.map((category) => (
                    <MenuItem key={category.id} value={category.id}>{category.name}</MenuItem>
                  ))}
                </TextField>
                <Button variant="outlined" onClick={() => setCategoryDialogOpen(true)} sx={{ height: 40, whiteSpace: 'nowrap' }}>New</Button>
              </Stack>
            </Stack>
            <Stack direction={{ xs: 'column', md: 'row' }} gap={2}>
              <TextField
                label="Default Rack"
                type="number"
                value={form.default_rack_number ?? 0}
                onChange={(e) => patchForm({ default_rack_number: Number(e.target.value) })}
                inputProps={{ min: 0, step: 1 }}
                sx={{ minWidth: 200 }}
              />
              <TextField
                label="Printed Price"
                type="number"
                value={form.printed_price ?? 0}
                onChange={(e) => patchForm({ printed_price: Number(e.target.value) })}
                inputProps={{ min: 0, step: '0.01' }}
                sx={{ minWidth: 220 }}
              />
            </Stack>
            {homeProductsMode && !editing && (
              <Paper variant="outlined" sx={{ p: 2 }}>
                <Typography variant="subtitle2" sx={{ mb: 1.5 }}>Opening Stock</Typography>
                <Stack direction={{ xs: 'column', md: 'row' }} gap={2}>
                  <TextField label="Opening Quantity" type="number" value={form.opening_quantity || 0} onChange={(e) => patchForm({ opening_quantity: Number(e.target.value) })} inputProps={{ min: 0, step: 1 }} fullWidth />
                  <TextField label="Cost per Unit" type="number" value={form.opening_cost_price || 0} onChange={(e) => patchForm({ opening_cost_price: Number(e.target.value) })} inputProps={{ min: 0, step: '0.01' }} fullWidth />
                  <TextField label="Expiry Date (optional)" type="date" value={form.opening_expiry_date || ''} onChange={(e) => patchForm({ opening_expiry_date: e.target.value || undefined })} InputLabelProps={{ shrink: true }} fullWidth />
                </Stack>
                <Typography variant="caption" color="text.secondary">The printed price and default rack above are used for opening stock.</Typography>
              </Paper>
            )}
            <Stack spacing={1}>
              <FormControlLabel
                control={
                  <Switch
                    checked={Boolean(form.loose_sale_enabled)}
                    onChange={(e) => setLooseSaleEnabled(e.target.checked)}
                  />
                }
                label="Enable loose stock"
              />
              {!form.loose_sale_enabled ? (
                <TextField
                  label="Stock Unit"
                  value={form.parent_unit_name || ''}
                  onChange={(e) => patchForm({ parent_unit_name: e.target.value })}
                  placeholder="Piece, Bottle, Box..."
                  helperText="Unit used to display and sell this product"
                  fullWidth
                />
              ) : (
                <Stack direction={{ xs: 'column', md: 'row' }} gap={2}>
                  <TextField
                    label="Parent Unit"
                    value={form.parent_unit_name || ''}
                    onChange={(e) => patchForm({ parent_unit_name: e.target.value })}
                    placeholder="Strip"
                    fullWidth
                  />
                  <TextField
                    label="Loose Unit"
                    value={form.child_unit_name || ''}
                    onChange={(e) => patchForm({ child_unit_name: e.target.value })}
                    placeholder="Tablet"
                    fullWidth
                  />
                  <TextField
                    label="Units per Parent"
                    type="number"
                    value={form.default_conversion_qty ?? ''}
                    onChange={(e) => patchForm({ default_conversion_qty: e.target.value ? Number(e.target.value) : undefined })}
                    inputProps={{ min: 1, step: 1 }}
                    fullWidth
                  />
                </Stack>
              )}
            </Stack>
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={closeForm}>Cancel</Button>
          <Button variant="contained" onClick={save} disabled={createM.isPending || updateM.isPending}>
            {editing ? 'Update' : 'Save'}
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog open={Boolean(stockProduct)} onClose={() => setStockProduct(null)} fullWidth maxWidth="sm">
        <DialogTitle>Add Quantity — {stockProduct?.name}</DialogTitle>
        <DialogContent dividers>
          <Stack gap={2} sx={{ mt: 1 }}>
            <Stack direction={{ xs: 'column', sm: 'row' }} gap={2}>
              <TextField label="Quantity to Add" type="number" value={stockForm.quantity || ''} onChange={(e) => setStockForm((p) => ({ ...p, quantity: Number(e.target.value) }))} inputProps={{ min: 1, step: 1 }} required fullWidth autoFocus />
              <TextField label="MRP" type="number" value={stockForm.mrp || ''} onChange={(e) => setStockForm((p) => ({ ...p, mrp: Number(e.target.value) }))} inputProps={{ min: 0.01, step: '0.01' }} required fullWidth />
            </Stack>
            <Stack direction={{ xs: 'column', sm: 'row' }} gap={2}>
              <TextField label="Cost per Unit" type="number" value={stockForm.cost_price || 0} onChange={(e) => setStockForm((p) => ({ ...p, cost_price: Number(e.target.value) }))} inputProps={{ min: 0, step: '0.01' }} fullWidth />
              <TextField label="Expiry Date (optional)" type="date" value={stockForm.expiry_date} onChange={(e) => setStockForm((p) => ({ ...p, expiry_date: e.target.value }))} InputLabelProps={{ shrink: true }} fullWidth />
              <TextField label="Rack" type="number" value={stockForm.rack_number} onChange={(e) => setStockForm((p) => ({ ...p, rack_number: Number(e.target.value) }))} inputProps={{ min: 0, step: 1 }} fullWidth />
            </Stack>
            <TextField label="Note (optional)" value={stockForm.note} onChange={(e) => setStockForm((p) => ({ ...p, note: e.target.value }))} fullWidth />
            <Typography variant="caption" color="text.secondary">Matching MRP, expiry, and rack increases the existing batch. Otherwise a new batch is created automatically.</Typography>
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setStockProduct(null)}>Cancel</Button>
          <Button variant="contained" onClick={submitAddQuantity} disabled={addStockM.isPending}>Add Quantity</Button>
        </DialogActions>
      </Dialog>

      <Dialog open={Boolean(mergeSource)} onClose={closeMerge} fullWidth maxWidth="sm">
        <DialogTitle>Merge Duplicate Product</DialogTitle>
        <DialogContent
          dividers
          sx={{
            minHeight: mergeOptionsOpen ? { xs: 320, sm: 344 } : undefined,
            transition: (theme) => theme.transitions.create('min-height', { duration: theme.transitions.duration.shorter }),
          }}
        >
          <Stack gap={2} sx={{ mt: 1 }}>
            <TextField
              label="Duplicate"
              value={mergeSource ? `#${mergeSource.id} • ${mergeSource.name}${mergeSource.brand ? ` • ${mergeSource.brand}` : ''}` : ''}
              fullWidth
              disabled
            />
            <Autocomplete
              options={mergeOptions}
              value={mergeTarget}
              loading={mergeOptionsQ.isLoading}
              open={mergeOptionsOpen}
              onOpen={() => setMergeOptionsOpen(true)}
              onClose={() => setMergeOptionsOpen(false)}
              onChange={(_, value) => setMergeTarget(value)}
              getOptionLabel={(option) => {
                const category = categoryName(option.category_id)
                return `#${option.id} • ${option.name}${option.brand ? ` • ${option.brand}` : ''} • ${category === '-' ? 'No category' : category}${option.is_active ? '' : ' • deleted'}`
              }}
              isOptionEqualToValue={(option, value) => Number(option.id) === Number(value.id)}
              ListboxProps={{ style: { maxHeight: 176 } }}
              renderInput={(params) => <TextField {...params} label="Merge Into" autoFocus />}
            />
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={closeMerge}>Cancel</Button>
          <Button
            variant="contained"
            startIcon={<CallMergeIcon />}
            onClick={submitMerge}
            disabled={!mergeSource || !mergeTarget || mergeM.isPending}
          >
            {mergeM.isPending ? 'Merging...' : 'Merge'}
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog open={brandDialogOpen} onClose={() => setBrandDialogOpen(false)} fullWidth maxWidth="xs">
        <DialogTitle>Add Brand</DialogTitle>
        <DialogContent dividers>
          <TextField label="Brand Name" value={newBrandName} onChange={(e) => setNewBrandName(e.target.value)} autoFocus fullWidth sx={{ mt: 1 }} />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setBrandDialogOpen(false)}>Cancel</Button>
          <Button variant="contained" onClick={saveQuickBrand} disabled={createBrandM.isPending}>Save Brand</Button>
        </DialogActions>
      </Dialog>

      <Dialog open={categoryDialogOpen} onClose={() => setCategoryDialogOpen(false)} fullWidth maxWidth="xs">
        <DialogTitle>Add Category</DialogTitle>
        <DialogContent dividers>
          <TextField label="Category Name" value={newCategoryName} onChange={(e) => setNewCategoryName(e.target.value)} autoFocus fullWidth sx={{ mt: 1 }} />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setCategoryDialogOpen(false)}>Cancel</Button>
          <Button variant="contained" onClick={saveQuickCategory} disabled={createCategoryM.isPending}>Save Category</Button>
        </DialogActions>
      </Dialog>
    </Stack>
  )
}
