export function buildGroupKey(it: {name?: string | null, brand?: string | null, category_id?: number | null}) {
  const name = productNameKey(it?.name)
  const brand = String(it?.brand ?? '').trim().replace(/\s+/g, ' ').toLowerCase()
  return JSON.stringify([name, brand, it.category_id ?? 0])
}

function productNameKey(value?: string | null) {
  return String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase()
    .replace(/\b(\d+)\s+(g|gm|ml|tab|tabs|tablet|tablets|cap|caps|n)\b/g, '$1$2')
}

export function findExactProduct<T extends {name?: string | null, brand?: string | null, category_id?: number | null, is_active?: boolean}>(products: T[], name?: string, brand?: string, categoryId?: number | null) {
  const nameKey = productNameKey(name)
  const brandKey = String(brand || '').trim().replace(/\s+/g, ' ').toLowerCase()
  const hasCategory = categoryId !== undefined
  const categoryKey = Number(categoryId || 0)
  const matches = products.filter((product) => (
    productNameKey(product?.name) === nameKey
    && String(product?.brand || '').trim().replace(/\s+/g, ' ').toLowerCase() === brandKey
    && (!hasCategory || Number(product?.category_id || 0) === categoryKey)
  ))
  return matches.find((product) => product?.is_active !== false) || matches[0] || null
}

export function billingGroupKey(item: Parameters<typeof buildGroupKey>[0] & {
  id: number
  loose_sale_enabled?: boolean
  is_loose_stock?: boolean
}) {
  const key = buildGroupKey(item)
  return item.loose_sale_enabled || item.is_loose_stock ? `${key}:${item.id}` : key
}
