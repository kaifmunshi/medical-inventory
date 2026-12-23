"""Receipt shares of a payout. Legacy single refunds have no allocation rows."""
from sqlalchemy import func
from sqlmodel import select

from backend.models import AdvanceRefundAllocation as Share, CustomerAdvanceRefund as Refund


def refunded_by_receipt(session, receipt_ids):
    receipt = func.coalesce(Share.receipt_id, Refund.receipt_id)
    amount = func.coalesce(Share.amount, Refund.amount)
    stmt = (select(receipt, func.sum(amount)).select_from(Refund)
            .outerjoin(Share, Share.refund_id == Refund.id)
            .where(Refund.is_deleted.is_(False), receipt.in_(receipt_ids))
            .group_by(receipt))
    return dict(session.execute(stmt).all())


def refunded_amount(session, receipt_id):
    return round(float(refunded_by_receipt(session, [receipt_id]).get(receipt_id, 0)), 2)
