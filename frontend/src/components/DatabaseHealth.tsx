import { Alert, Button, Paper, Stack, Typography } from '@mui/material'
import { useQuery } from '@tanstack/react-query'
import api from '../services/api'

type Health = {
  status: 'ok' | 'missing' | 'damaged' | 'unavailable' | 'review'
  issues: Record<string, number>
  checked_at: string
  checks: number
  skipped: number
}
async function check(recheck: boolean) {
  return (await api.get<Health>('/settings/database-health', { params: { recheck } })).data
}
export default function DatabaseHealth() {
  const startup = useQuery({ queryKey: ['database-health', 'startup'], queryFn: () => check(false), staleTime: 0 })
  const current = useQuery({ queryKey: ['database-health', 'current'], queryFn: () => check(true), enabled: false, retry: false })
  const report = current.dataUpdatedAt > startup.dataUpdatedAt ? current.data : startup.data
  return <Paper sx={{ p: 2 }}><Stack gap={1}>
    <Stack direction="row" alignItems="center" justifyContent="space-between">
      <Typography variant="h6">Database health</Typography>
      <Button variant="outlined" disabled={current.isFetching} onClick={() => void current.refetch()}>
        {current.isFetching ? 'Checking…' : 'Check now'}
      </Button>
    </Stack>
    <Typography variant="body2">Local, read-only checks for database damage, missing links, stock, receipts, voucher totals and possible duplicate opening loans. No records are changed or uploaded.</Typography>
    {current.isError || startup.isError ? <Alert severity="error">Could not retrieve the health check.</Alert> : report &&
      <Alert severity={report.status === 'ok' ? 'success' : report.status === 'review' || report.status === 'missing' ? 'warning' : 'error'}>
        <b>{report === startup.data ? 'Before startup updates' : 'Manual check'} · {report.checked_at.replace('T', ' ')}</b>
        <div>{{
          ok: 'No issues detected in the checks performed.',
          missing: 'No database file at startup. Run Check now after setup.',
          review: 'Review these findings before proceeding with an update.',
          damaged: 'SQLite reported damage. Stop data entry and contact support.',
          unavailable: 'Check incomplete. Retry when the database is available.',
        }[report.status]}</div>
        {Object.entries(report.issues).map(([label, count]) => <div key={label}>{label} · {count}</div>)}
        <div>{report.checks} checks completed · {report.skipped} skipped due to schema differences</div>
      </Alert>}
  </Stack></Paper>
}
