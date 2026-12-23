type Identity = { name: string; phone?: string | null }

export function filterCustomers<T extends Identity>(options: T[], { inputValue }: { inputValue: string }) {
  const terms = inputValue.trim().toLowerCase().split(/\s+/)
  return options.filter(option => {
    const text = option.name.toLowerCase() + ' ' + (option.phone || '').replace(/\D/g, '')
    return terms.every(term => text.includes(term))
  })
}
