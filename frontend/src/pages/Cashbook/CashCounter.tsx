import { useRef, useState } from 'react'
import { Alert, Box, Button, Divider, Drawer, IconButton, Stack, TextField, Typography } from '@mui/material'
import CloseIcon from '@mui/icons-material/Close'
import RefreshIcon from '@mui/icons-material/Refresh'
import { useQuery } from '@tanstack/react-query'
import { getCashbookDay } from '../../services/cashbook'
import { countCash, denominations, type Counts } from './cashCount'

const currency = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' })
const money = currency.format

function readDraft(key: string): Counts {
  try {
    const draft = JSON.parse(sessionStorage.getItem(key) || '{}')
    countCash(draft)
    return draft
  } catch {
    return {}
  }
}

export default function CashCounter({ date, onClose }: { date: string; onClose: () => void }) {
  const key = 'cash-count:' + date
  const [counts, setCounts] = useState(() => readDraft(key))
  const [saved, setSaved] = useState(true)
  const [invalid, setInvalid] = useState<number | null>(null)
  const inputs = useRef<Array<HTMLInputElement | null>>([])
  const day = useQuery({
    queryKey: ['cashbook-day', date],
    queryFn: () => getCashbookDay({ date }),
    refetchOnMount: 'always',
    refetchOnWindowFocus: 'always',
    retry: 1,
  })
  const loading = day.isFetching || day.isPending
  const closing = !loading && !day.isError && day.data?.date === date && Number.isFinite(day.data.closing_balance)
    ? day.data.closing_balance : undefined
  const { started, total, difference } = countCash(counts, closing)

  function update(next: Counts) {
    setInvalid(null)
    setCounts(next)
    try {
      if (Object.keys(next).length) sessionStorage.setItem(key, JSON.stringify(next))
      else sessionStorage.removeItem(key)
      setSaved(true)
    } catch {
      setSaved(false)
    }
  }

  return (
    <Drawer anchor="right" open onClose={onClose} PaperProps={{
      role: 'dialog', 'aria-label': 'Count drawer cash',
      sx: { width: 'min(410px, 100vw)', fontVariantNumeric: 'tabular-nums' },
    }}>
      <Stack direction="row" alignItems="center" sx={{ p: 2 }}>
        <Box flex={1}>
          <Typography variant="h6" fontWeight={800}>Count drawer cash</Typography>
          <Typography variant="body2" color="text.secondary">
            {new Date(date + 'T12:00:00').toLocaleDateString('en-IN', { dateStyle: 'full' })}
          </Typography>
        </Box>
        <IconButton aria-label="Close calculator" onClick={onClose}><CloseIcon /></IconButton>
      </Stack>
      <Box sx={{ mx: 2, mb: 1, p: 1.5, bgcolor: '#edf4f1', borderRadius: 2 }}>
        <Stack direction="row" alignItems="center">
          <Typography flex={1} variant="body2">Book closing</Typography>
          <b>{loading ? 'Checking…' : closing === undefined ? 'Unavailable' : money(closing)}</b>
          <IconButton size="small" aria-label="Refresh closing balance" disabled={loading} onClick={() => void day.refetch()}>
            <RefreshIcon fontSize="small" />
          </IconButton>
        </Stack>
        <Stack direction="row" justifyContent="space-between" alignItems="center">
          <Typography>Cash counted</Typography>
          <Typography variant="h6" fontWeight={800}>{money(total)}</Typography>
        </Stack>
        <Box aria-live="polite" sx={{ mt: 1 }}>
          {invalid !== null ? <Alert severity="error">Enter up to 7 digits for ₹{invalid}. Clear or correct the count.</Alert>
            : !loading && closing === undefined ? <Alert severity="error">Refresh to check the closing balance.</Alert>
            : difference === null ? <Typography variant="body2">{loading ? 'Updating balance…' : 'Enter quantities to compare. Blank rows count as zero.'}</Typography>
            : <Alert severity={difference === 0 ? 'success' : difference < 0 ? 'error' : 'warning'} sx={{ py: 0, fontWeight: 700 }}>
              {difference === 0 ? 'Cash matches the book' : (difference < 0 ? 'Short by ' : 'Excess of ') + money(Math.abs(difference))}
            </Alert>}
        </Box>
      </Box>
      <Box sx={{ flex: 1, overflowY: 'auto', px: 2, minHeight: 100 }}>
        <Box sx={{ display: 'grid', gridTemplateColumns: '1fr 90px 1.5fr', alignItems: 'center', gap: 1,
          '& > :nth-child(3)': { textAlign: 'right' }, py: 1 }}>
          <Typography variant="caption">Note / coin</Typography>
          <Typography variant="caption" align="center">Quantity</Typography>
          <Typography variant="caption">Amount</Typography>
          {denominations.map((value, i) => (
            <Box key={value} sx={{ display: 'contents' }}>
              <Typography fontWeight={700}>{value === 0.5 ? '50 paise' : '₹' + value}</Typography>
              <TextField size="small" autoFocus={i === 0} placeholder="0" value={counts[value] || ''}
                inputRef={(el: HTMLInputElement | null) => { inputs.current[i] = el }}
                inputProps={{ inputMode: 'numeric', 'aria-label': 'Quantity for ₹' + value, style: { textAlign: 'center', padding: 6 } }}
                error={invalid === value}
                onFocus={e => e.target.select()}
                onKeyDown={e => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    inputs.current[i + 1]?.focus()
                  }
                }}
                onChange={e => {
                  const qty = e.target.value
                  if (!/^\d{0,7}$/.test(qty)) return setInvalid(value)
                  update({ ...counts, [value]: qty })
                }} />
              <Typography align="right" sx={{ overflowWrap: 'anywhere' }} color={Number(counts[value]) ? 'text.primary' : 'text.secondary'}>
                {money(value * Number(counts[value] || 0))}
              </Typography>
            </Box>
          ))}
        </Box>
      </Box>
      <Divider />
      <Stack spacing={1} sx={{ p: 2 }}>
        <Typography variant="caption" color="text.secondary">
          {saved ? 'Draft kept for this date in this tab.' : 'Draft could not be saved.'} Counting leaves the cash book unchanged.
        </Typography>
        <Stack direction="row" justifyContent="space-between">
          <Button color="error" disabled={!started && invalid === null} onClick={() => {
            if (window.confirm('Clear all counts for this day?')) {
              update({})
              inputs.current[0]?.focus()
            }
          }}>Clear counts</Button>
          <Button variant="contained" onClick={onClose}>Done</Button>
        </Stack>
      </Stack>
    </Drawer>
  )
}
