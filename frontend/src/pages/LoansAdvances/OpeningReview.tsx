import { useState } from 'react'
import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, Stack, Typography } from '@mui/material'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useToast } from '../../components/ui/Toaster'
import { useUserSession } from '../../components/session/UserSessionProvider'
import type { RequestError } from '../../lib/requestError'
import { fetchOpeningMatches, linkOpeningRepayment, type LoanAccount, type OpeningMatch } from '../../services/loans'

export default function OpeningReview({ loans, partyId, showClosed }: {
  loans: LoanAccount[]
  partyId: string
  showClosed: () => void
}) {
  const qc = useQueryClient()
  const toast = useToast()
  const { hasMinRole } = useUserSession()
  const [selected, setSelected] = useState<OpeningMatch | null>(null)
  const matches = useQuery({ queryKey: ['loans', 'opening-matches'], queryFn: fetchOpeningMatches, staleTime: 0 })
  const save = useMutation({
    mutationFn: linkOpeningRepayment,
    onSuccess: async () => {
      setSelected(null)
      showClosed()
      await Promise.all(['loans', 'customer-ledger-loans', 'accounting-vouchers', 'voucher-day-book',
        'loan-reconciliation-candidates', 'cashbook-return-loans', 'bankbook-return-loans'].map(
        root => qc.invalidateQueries({ queryKey: [root] })))
      toast.push('Repayment linked. The bank loan is now closed.', 'success')
    },
    onError: (e: RequestError) => {
      toast.push(String(e.response?.data?.detail || 'Could not link repayment'), 'error')
      void matches.refetch()
    },
  })
  const bank = (m: OpeningMatch) => loans.find(l => l.loan_book === 'BANK' && l.loan_entry_id === m.bank_id && l.party_id === m.party_id)
  const opening = (m: OpeningMatch) => loans.find(l => l.loan_book === 'OPENING' && l.loan_entry_id === m.opening_id)
  if (matches.isError) return <Alert severity="error" action={<Button onClick={() => void matches.refetch()}>Retry</Button>}>Could not check opening loan matches.</Alert>
  const visible = matches.data?.filter(m => (!partyId || Number(partyId) === m.party_id) && bank(m) && opening(m))
  if (!visible?.length) return null
  return <Stack gap={1}>
    {visible.map(m => {
      const ambiguous = visible.some(x => x !== m && (x.bank_id === m.bank_id || x.opening_id === m.opening_id))
      return <Alert key={m.opening_id + '-' + m.bank_id} severity="warning"
        action={<Button disabled={ambiguous || !hasMinRole('MANAGER')} onClick={() => setSelected(m)}>Review match</Button>}>
        <b>{bank(m)?.party_name}</b> · {m.date} · ₹{m.amount.toFixed(2)} cash repayment on Opening #{m.opening_id} may belong to Bank Book loan #{m.bank_id}.
        {ambiguous ? ' Multiple matches require manual review.' : !hasMinRole('MANAGER') ? ' Manager access required.' : ''}
      </Alert>
    })}
    <Dialog open={!!selected} onClose={() => !save.isPending && setSelected(null)} fullWidth maxWidth="sm">
      <DialogTitle>Review loan repayment</DialogTitle>
      {selected && <DialogContent dividers><Stack gap={2}>
        <Typography><b>{bank(selected)?.party_name} · {selected.date} · ₹{selected.amount.toFixed(2)}</b></Typography>
        <Typography>Bank Book #{selected.bank_id} · Loan given<br/>{bank(selected)?.note}</Typography>
        <Typography>Cashbook #{selected.cash_id} · Repayment received<br/>{opening(selected)?.adjustments.find(a => a.id === selected.adjustment_id)?.note}</Typography>
        <Alert severity="warning">Check both original entries. Continue only if the loan went out through the bank, came back in cash and Opening #{selected.opening_id} was created by mistake.</Alert>
        <Typography>This moves the existing payment, closes the bank loan at ₹0 and removes the duplicate opening loan and its voucher. Cash and bank balances stay unchanged.</Typography>
      </Stack></DialogContent>}
      <DialogActions>
        <Button disabled={save.isPending} onClick={() => setSelected(null)}>Cancel</Button>
        <Button variant="contained" disabled={save.isPending || !selected || !visible.includes(selected)}
          onClick={() => selected && save.mutate(selected)}>Confirm and link repayment</Button>
      </DialogActions>
    </Dialog>
  </Stack>
}
