import { useNavigate } from 'react-router-dom'

export function useEditBill() {
  const navigate = useNavigate()
  return (id: number | undefined) => {
    if (id && Number.isSafeInteger(Number(id)) && Number(id) > 0) {
      navigate(`/billing?edit=${id}`, { state: { fromBillDetail: true } })
    }
  }
}
