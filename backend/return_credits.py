"""Only adjustments applied to the bill count toward its original value."""
from sqlmodel import select

from backend.models import ExchangeRecord, Return


def round2(value: float) -> float:
    return float(f"{value:.2f}")


def return_credit_amount(r: Return) -> float:
    credit = round2(float(getattr(r, "credit_amount", 0.0) or 0.0))
    if credit > 0:
        return credit
    cash = round2(float(getattr(r, "refund_cash", 0.0) or 0.0))
    online = round2(float(getattr(r, "refund_online", 0.0) or 0.0))
    if cash <= 0 and online <= 0:
        return round2(float(getattr(r, "subtotal_return", 0.0) or 0.0))
    return 0.0


def bill_credit_return_total(session, bill_id: int) -> float:
    return bill_credit_return_totals(session, [bill_id]).get(bill_id, 0.0)


def bill_credit_return_totals(session, bill_ids: list[int]) -> dict[int, float]:
    if not bill_ids:
        return {}
    rows = session.exec(
        select(Return, ExchangeRecord)
        .outerjoin(ExchangeRecord, ExchangeRecord.return_id == Return.id)
        .where(Return.source_bill_id.in_(bill_ids))
    )
    totals = {}
    for row, exchange in rows:
        total = totals.get(row.source_bill_id, 0.0)
        if exchange:
            # Older exchanges reduced the invoice until migrated to a receipt.
            if not exchange.customer_credit_migrated:
                total += float(row.credit_amount or 0)
        elif row.refund_mode != "customer_credit":
            total += return_credit_amount(row)
        totals[row.source_bill_id] = round2(total)
    return totals
