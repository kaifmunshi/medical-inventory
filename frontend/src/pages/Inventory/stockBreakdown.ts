type StockBatch = {
  stock: number
  is_archived?: boolean
  is_loose_stock?: boolean
  loose_sale_enabled?: boolean
  stock_unit_label?: string | null
  parent_unit_name?: string | null
  child_unit_name?: string | null
  conversion_qty?: number | null
}

export function stockBreakdownForUnits(batches: StockBatch[], fallbackTotal: number) {
  const visibleBatches = batches.filter((batch) => !batch.is_archived)
  const activeBatches = visibleBatches.filter((batch) => Number(batch.stock || 0) !== 0)
  const hasLoose = visibleBatches.some((batch) => Boolean(batch.is_loose_stock || batch.loose_sale_enabled))
  if (!hasLoose) {
    const firstBatch = visibleBatches[0]
    return {
      hasLoose: false,
      fallbackTotal,
      packQty: fallbackTotal,
      looseQty: 0,
      packUnit: firstBatch?.stock_unit_label || firstBatch?.parent_unit_name || 'Unit',
      looseUnit: 'Unit',
      conversionQty: 0,
      equivalentQty: fallbackTotal,
    }
  }

  const packQty = activeBatches
    .filter((batch) => !batch.is_loose_stock)
    .reduce((sum, batch) => sum + Number(batch.stock || 0), 0)
  const looseQty = activeBatches
    .filter((batch) => batch.is_loose_stock)
    .reduce((sum, batch) => sum + Number(batch.stock || 0), 0)
  const firstPack = visibleBatches.find((batch) => !batch.is_loose_stock)
  const firstLoose = visibleBatches.find((batch) => batch.is_loose_stock)
  const packUnit = firstPack?.stock_unit_label || firstPack?.parent_unit_name || 'Pack'
  const looseUnit = firstLoose?.stock_unit_label || firstLoose?.child_unit_name || firstPack?.child_unit_name || 'Unit'
  const conversionQty = Number(firstLoose?.conversion_qty || firstPack?.conversion_qty || 0)
  return {
    hasLoose: true,
    fallbackTotal,
    packQty,
    looseQty,
    packUnit,
    looseUnit,
    conversionQty,
    equivalentQty: conversionQty > 0 ? packQty * conversionQty + looseQty : fallbackTotal,
  }
}
