import { toYMD } from '../../lib/date'
// frontend/src/pages/Inventory/ItemForm.tsx
import {
  Drawer,
  Stack,
  TextField,
  Button,
  Typography,
  Autocomplete,
  CircularProgress,
  Box,
  Chip,
  Divider,
  FormControlLabel,
  MenuItem,
  Switch,
} from '@mui/material'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { itemSchema } from '../../lib/validators'
import { z } from 'zod'
import React from 'react'
import { useInfiniteQuery } from '@tanstack/react-query'
import { listItemsPage } from '../../services/inventory'
import { PRODUCT_SEARCH_MIN_CHARS, PRODUCT_SEARCH_PROMPT } from '../../lib/constants'

export type ItemFormValues = z.infer<typeof itemSchema>

type ItemFormProps = {
  open: boolean
  initial?: Partial<ItemFormValues> | null
  onClose: () => void
  onSubmit: (values: ItemFormValues) => void
  items?: any[] // kept for backward compatibility (not used for pagination anymore)
  categories?: Array<{ id: number; name: string }>
}

function norm(s: any) {
  return String(s ?? '').trim().toLowerCase()
}
function toIsoDateOnly(exp?: string | null) {
  if (!exp) return ''
  const s = String(exp)
  return s.length > 10 ? s.slice(0, 10) : s
}
function formatExpiry(exp?: string | null) {
  if (!exp) return '-'
  const iso = toIsoDateOnly(exp)
  const [y, m, d] = iso.split('-')
  if (!y || !m || !d) return iso
  return `${d}-${m}-${y}`
}
function formatMoney(n: any) {
  const x = Number(n)
  if (!Number.isFinite(x)) return String(n ?? '')
  return String(x)
}

export default function ItemForm({
  open,
  initial,
  onClose,
  onSubmit,
  items = [],
  categories = [],
}: ItemFormProps) {
  // YYYY-MM-DD for today's date (used to block past expiries for brand-new entries)
  const today = React.useMemo(() => toYMD(new Date()), [])

  const {
    register,
    handleSubmit,
    reset,
    setValue,
    watch,
    formState: { errors, isSubmitting },
  } = useForm<ItemFormValues>({
    resolver: zodResolver(itemSchema),
    defaultValues: {
      name: initial?.name ?? '',
      brand: (initial?.brand as any) ?? '',
      expiry_date: (initial?.expiry_date as any) ?? '',
      mrp: Number((initial as any)?.mrp ?? 0),
      stock: Number((initial as any)?.stock ?? 0),
      rack_number: Number((initial as any)?.rack_number ?? 0),
      category_id: (initial?.category_id as any) ?? null,
    },
  })

  const isEditMode = Boolean(initial?.name)
  const categoryValue = watch('category_id')

  // Track selection from picker (Add mode only)
  const [pickedExisting, setPickedExisting] = React.useState<any | null>(null)

  // ✅ UX toggle: hide zero/out-of-stock batches by default
  const [showOutOfStock, setShowOutOfStock] = React.useState(false)

  // 1️⃣ When editing: fill from initial
  React.useEffect(() => {
    if (!initial) return
    setPickedExisting(null)
    reset({
      name: initial.name ?? '',
      brand: (initial.brand as any) ?? '',
      expiry_date: (initial.expiry_date as any) ?? '',
      mrp: Number((initial as any).mrp ?? 0),
      stock: Number((initial as any).stock ?? 0),
      rack_number: Number((initial as any).rack_number ?? 0),
      category_id: (initial.category_id as any) ?? null,
    })
  }, [initial, reset])

  // 2️⃣ When opening "Add Item": clear every time
  React.useEffect(() => {
    if (open && !initial) {
      setPickedExisting(null)
      setShowOutOfStock(false) // ✅ reset toggle every time add opens (keeps UX consistent)
      reset({
        name: '',
        brand: '',
        expiry_date: '',
        mrp: '' as any,
        stock: '' as any,
        rack_number: 0 as any,
        category_id: null as any,
      })
    }
  }, [open, initial, reset])

  // Prefill from existing batch
  function applyFromExisting(it: any) {
    if (!it) {
      setPickedExisting(null)
      return
    }
    setPickedExisting(it)
    reset({
      name: it.name ?? '',
      brand: it.brand ?? '',
      expiry_date: toIsoDateOnly(it.expiry_date) as any,
      mrp: Number(it.mrp ?? 0),
      stock: '' as any, // user enters quantity
      rack_number: Number(it.rack_number ?? 0),
      category_id: (it.category_id as any) ?? null,
    })
  }

  // ✅ Lock only Name/Brand when batch is picked (so user never has to retype).
  // Saving still creates a separate batch row.
  const lockNameBrand = Boolean(pickedExisting) && !isEditMode

  // -----------------------------
  // ✅ Infinite scroll autocomplete
  // -----------------------------
  const LIMIT = 50
  const [searchText, setSearchText] = React.useState('')
  const [debouncedSearch, setDebouncedSearch] = React.useState('')

  React.useEffect(() => {
    const term = searchText.trim()
    if (term.length < PRODUCT_SEARCH_MIN_CHARS) {
      setDebouncedSearch('')
      return
    }
    const t = setTimeout(() => setDebouncedSearch(term), 250)
    return () => clearTimeout(t)
  }, [searchText])
  const canSearchExistingItems = debouncedSearch.length >= PRODUCT_SEARCH_MIN_CHARS

  const {
    data,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
    isLoading,
  } = useInfiniteQuery({
    queryKey: ['inventory-autocomplete', debouncedSearch],
    initialPageParam: 0,
    queryFn: ({ pageParam }) => listItemsPage(debouncedSearch, LIMIT, pageParam),
    getNextPageParam: (lastPage) => lastPage?.next_offset ?? undefined,
    enabled: open && !isEditMode && canSearchExistingItems,
  })

  const options = React.useMemo(() => {
    const all = canSearchExistingItems ? data?.pages.flatMap((p) => p.items) ?? [] : []

    // de-dupe by id only
    const seen = new Set<number>()
    const out: any[] = []
    for (const it of all) {
      const id = Number(it?.id)
      if (!id || seen.has(id)) continue
      seen.add(id)
      out.push(it)
    }

    // fallback for legacy callers that still pass preloaded items
    if (canSearchExistingItems && out.length === 0 && Array.isArray(items) && items.length > 0) {
      const term = norm(debouncedSearch)
      const seen2 = new Set<number>()
      const out2: any[] = []
      for (const it of items) {
        const id = Number(it?.id)
        if (!id || seen2.has(id)) continue
        const label = `${norm(it?.name)} ${norm(it?.brand)}`
        if (!label.includes(term)) continue
        seen2.add(id)
        out2.push(it)
      }
      return out2
    }

    // ✅ sort: in-stock first, then out-of-stock; then name/brand/expiry
    out.sort((a, b) => {
      const sa = Number(a?.stock ?? 0)
      const sb = Number(b?.stock ?? 0)
      const aOut = sa <= 0
      const bOut = sb <= 0
      if (aOut !== bOut) return aOut ? 1 : -1

      const an = norm(a?.name)
      const bn = norm(b?.name)
      if (an !== bn) return an.localeCompare(bn)
      const ab = norm(a?.brand)
      const bb = norm(b?.brand)
      if (ab !== bb) return ab.localeCompare(bb)

      const da = toIsoDateOnly(a?.expiry_date)
      const db = toIsoDateOnly(b?.expiry_date)
      if (!da && !db) return 0
      if (!da) return 1
      if (!db) return -1
      return da.localeCompare(db)
    })

    // ✅ filter out-of-stock unless toggled ON
    if (!showOutOfStock) {
      return out.filter((it) => Number(it?.stock ?? 0) > 0)
    }

    return out
  }, [canSearchExistingItems, data, debouncedSearch, items, showOutOfStock])

  const handleListboxScroll = (event: React.UIEvent<HTMLUListElement>) => {
    const listboxNode = event.currentTarget
    const nearBottom =
      listboxNode.scrollTop + listboxNode.clientHeight >= listboxNode.scrollHeight - 40

    if (nearBottom && hasNextPage && !isFetchingNextPage) {
      fetchNextPage()
    }
  }

  const pickedStock = Number(pickedExisting?.stock ?? 0)

  const submitForm = handleSubmit((values) => {
    if (!isEditMode && pickedExisting?.id) {
      onSubmit({
        ...values,
        source_item_id: Number(pickedExisting.id),
        product_id: pickedExisting.product_id ?? undefined,
        category_id: pickedExisting.category_id ?? undefined,
        cost_price: Number(pickedExisting.cost_price ?? 0),
      })
      return
    }
    onSubmit(values)
  })

  const noSpinnerSx = {
    '& input::-webkit-outer-spin-button, & input::-webkit-inner-spin-button': {
      WebkitAppearance: 'none',
      margin: 0,
    },
    '& input[type=number]': {
      MozAppearance: 'textfield',
    },
  } as const

  return (
    <Drawer
      anchor="right"
      open={open}
      onClose={onClose}
      PaperProps={{ sx: { width: { xs: '100%', sm: 420 } } }}
    >
      <form onSubmit={submitForm}>
        <Stack gap={2} p={3}>
          <Typography variant="h6">
            {isEditMode ? 'Edit Item' : 'Add Item'}
          </Typography>

          {/* ✅ Smart picker (only in Add mode) */}
          {!isEditMode && (
            <>
              <Stack direction="row" alignItems="center" justifyContent="space-between" gap={1}>
                <Typography variant="body2" sx={{ fontWeight: 800 }}>
                  Copy existing batch
                </Typography>

                <FormControlLabel
                  sx={{ m: 0 }}
                  control={
                    <Switch
                      size="small"
                      checked={showOutOfStock}
                      onChange={(e) => setShowOutOfStock(e.target.checked)}
                    />
                  }
                  label={
                    <Typography variant="caption" sx={{ fontWeight: 800 }}>
                      Show out-of-stock
                    </Typography>
                  }
                />
              </Stack>

              <Autocomplete
                options={options}
                loading={canSearchExistingItems && isLoading && options.length === 0}
                value={pickedExisting}
                onChange={(_, value) => {
                  applyFromExisting(value)
                  setSearchText('')
                  setDebouncedSearch('')
                }}
                onInputChange={(_, value, reason) => {
                  if (reason === 'clear' || reason === 'reset') {
                    setSearchText('')
                    setDebouncedSearch('')
                    return
                  }
                  setSearchText(value)
                }}
                onClose={() => {
                  setSearchText('')
                  setDebouncedSearch('')
                }}
                ListboxProps={{
                  onScroll: handleListboxScroll,
                  style: { maxHeight: 320, overflow: 'auto' },
                }}
                disablePortal
                noOptionsText={canSearchExistingItems ? 'No items found' : PRODUCT_SEARCH_PROMPT}
                isOptionEqualToValue={(opt: any, val: any) => Number(opt?.id) === Number(val?.id)}
                groupBy={(option: any) => {
                  const n = option?.name ? String(option.name) : ''
                  const b = option?.brand ? String(option.brand) : ''
                  return `${n}${b ? ` • ${b}` : ''}`
                }}
                getOptionLabel={(option: any) =>
                  option?.name
                    ? `${option.name}${option.brand ? ` (${option.brand})` : ''}`
                    : ''
                }
                renderOption={(props, option: any) => {
                  const expiry = formatExpiry(option?.expiry_date)
                  const mrp = formatMoney(option?.mrp)
                  const stock = Number(option?.stock ?? 0) || 0
                  const rack = option?.rack_number ?? 0
                  const out = stock <= 0

                  return (
                    <li {...props} key={option?.id} style={{ ...(props as any).style, opacity: out ? 0.72 : 1 }}>
                      <Box sx={{ width: '100%' }}>
                        <Stack direction="row" justifyContent="space-between" gap={1}>
                          <Typography variant="body2" sx={{ fontWeight: 700 }}>
                            Exp: {expiry}
                          </Typography>

                          <Stack direction="row" gap={1} alignItems="center">
                            <Chip size="small" label={`MRP: ${mrp}`} sx={{ height: 20 }} />
                            <Chip
                              size="small"
                              label={`Stock: ${stock}`}
                              sx={{ height: 20, fontWeight: 900 }}
                              color={out ? 'default' : 'success'}
                              variant={out ? 'outlined' : 'filled'}
                            />
                            {out && (
                              <Chip
                                size="small"
                                label="OUT"
                                variant="outlined"
                                sx={{ height: 20, fontWeight: 900 }}
                              />
                            )}
                          </Stack>
                        </Stack>

                        <Typography variant="caption" color="text.secondary">
                          Rack: {rack} • ID: {option?.id}
                        </Typography>
                      </Box>
                    </li>
                  )
                }}
                renderInput={(params) => (
                  <TextField
                    {...params}
                    label={showOutOfStock ? 'Search batches (incl. out-of-stock)' : 'Search in-stock batches'}
                    placeholder="Type item name / brand"
                    size="small"
                    InputProps={{
                      ...params.InputProps,
                      endAdornment: (
                        <>
                          {isLoading || isFetchingNextPage ? (
                            <CircularProgress size={18} />
                          ) : null}
                          {params.InputProps.endAdornment}
                        </>
                      ),
                    }}
                  />
                )}
              />

              <Typography variant="caption" color="text.secondary">
                Tip: Default shows only stock &gt; 0 batches. Turn ON “Show out-of-stock” only when needed.
              </Typography>

              {pickedExisting && (
                <Box
                  sx={{
                    border: '1px solid',
                    borderColor: 'divider',
                    borderRadius: 2,
                    p: 1.25,
                    bgcolor: pickedStock <= 0 ? 'rgba(255, 193, 7, 0.12)' : 'background.paper',
                  }}
                >
                  <Typography variant="body2" sx={{ fontWeight: 800 }}>
                    Template batch selected
                  </Typography>

                  <Typography variant="caption" color="text.secondary">
                    Selected batch only prefills details. Saving will create a separate inventory entry and ledger movement.
                  </Typography>

                  {pickedStock <= 0 && (
                    <Typography variant="caption" sx={{ display: 'block', mt: 0.75, fontWeight: 800 }}>
                      Note: Selected batch is currently out-of-stock (stock = 0). Adding stock is OK.
                    </Typography>
                  )}

                  <Stack direction="row" justifyContent="flex-end" sx={{ mt: 1 }}>
                    <Button
                      size="small"
                      onClick={() => {
                        // Clear selection but keep whatever user already typed in the form
                        setPickedExisting(null)
                      }}
                    >
                      Clear selection
                    </Button>
                  </Stack>
                </Box>
              )}

              <Divider />
            </>
          )}

          <TextField
            label="Name"
            {...register('name')}
            InputLabelProps={{ shrink: true }}
            error={!!errors.name}
            helperText={errors.name?.message}
            disabled={lockNameBrand}
          />

          <TextField
            label="Brand"
            {...register('brand')}
            InputLabelProps={{ shrink: true }}
            disabled={lockNameBrand}
          />

          <TextField
            select
            label="Category"
            value={categoryValue == null ? '' : String(categoryValue)}
            onChange={(event) => {
              setValue('category_id', (event.target.value ? Number(event.target.value) : null) as any, { shouldDirty: true })
            }}
            InputLabelProps={{ shrink: true }}
          >
            <MenuItem value="">No Category</MenuItem>
            {categories.map((category) => (
              <MenuItem key={category.id} value={String(category.id)}>
                {category.name}
              </MenuItem>
            ))}
          </TextField>

          {!isEditMode && (
            <TextField
              label="Expiry"
              type="date"
              {...register('expiry_date')}
              required
              InputLabelProps={{ shrink: true }}
              // For totally new entries, block past; for pickedExisting we allow editing freely
              inputProps={{
                min: !pickedExisting ? today : undefined,
              }}
              error={!!errors.expiry_date}
              helperText={errors.expiry_date?.message || 'Required for new inventory'}
            />
          )}

          {!isEditMode && (
            <TextField
              label="MRP"
              type="number"
              inputProps={{ step: 'any' }}
              {...register('mrp', { valueAsNumber: true })}
              InputLabelProps={{ shrink: true }}
              error={!!errors.mrp}
              helperText={errors.mrp?.message}
              sx={noSpinnerSx}
            />
          )}

          <TextField
            label="Rack Number"
            type="number"
            inputProps={{ step: 1, min: 0 }}
            {...register('rack_number', { valueAsNumber: true })}
            InputLabelProps={{ shrink: true }}
            error={!!(errors as any).rack_number}
            helperText={(errors as any).rack_number?.message || 'Default: 0'}
            sx={noSpinnerSx}
          />

          <TextField
            label="Stock"
            type="number"
            {...register('stock', { valueAsNumber: true })}
            InputLabelProps={{ shrink: true }}
            error={!!errors.stock}
            sx={noSpinnerSx}
            disabled={isEditMode}
            helperText={
              errors.stock?.message ||
              (isEditMode
                ? 'Stock edits are locked here. Use Adjust Stock or transaction flows.'
                : pickedExisting
                  ? 'Incoming stock for a separate new entry'
                  : '')
            }
          />

          <Stack direction="row" gap={1} justifyContent="flex-end">
            <Button
              onClick={() => {
                setPickedExisting(null)
                onClose()
              }}
            >
              Cancel
            </Button>

            <Button type="submit" variant="contained" disabled={isSubmitting}>
              Save
            </Button>
          </Stack>
        </Stack>
      </form>
    </Drawer>
  )
}
