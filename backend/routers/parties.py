from datetime import datetime
from typing import List, Optional

from fastapi import APIRouter, HTTPException, Query, Response
from sqlalchemy import func, or_, text
from sqlmodel import select

from backend.advance_refunds import refunded_amount, refunded_by_receipt
from backend.accounting import ensure_party_ledger, mark_voucher_deleted, post_customer_advance_refund_voucher, post_loan_adjustment_voucher, post_party_receipt_voucher
from backend.controls import assert_financial_year_unlocked, log_audit
from backend.db import get_session
from backend.models import (
    Bill,
    BillPayment,
    BankbookEntry,
    CashbookEntry,
    Customer,
    AdvanceRefundAllocation,
    CustomerAdvanceRefund,
    CustomerAdvanceRefundCreate,
    CustomerAdvanceRefundOut,
    CustomerReturnLedgerItem,
    CustomerReturnLedgerRow,
    DebtorLedgerRow,
    ExchangeRecord,
    Item,
    LoanAdjustment,
    OpenBillOut,
    Party,
    PartyCreate,
    PartyOut,
    PartyReceipt,
    PartyReceiptApply,
    PartyReceiptCreate,
    PartyReceiptOut,
    PartyReceiptUpdate,
    PartyUpdate,
    Return,
    ReturnItem,
    ReceiptBillAdjustment,
    ReceiptBillAdjustmentOut,
)
from backend.security import require_min_role

router = APIRouter()


def _normalize_text(v: Optional[str]) -> Optional[str]:
    if v is None:
        return None
    value = " ".join(str(v).strip().split())
    return value or None


def _normalize_name(v: Optional[str]) -> str:
    return _normalize_text(v) or ""


def _normalize_phone(v: Optional[str]) -> Optional[str]:
    raw = _normalize_text(v)
    if not raw:
        return None
    digits = "".join(ch for ch in raw if ch.isdigit())
    if len(digits) > 10:
        raise HTTPException(status_code=400, detail="Phone must be at most 10 digits")
    return digits or None


def _normalize_group(v: Optional[str]) -> str:
    group = _normalize_name(v).upper()
    if group not in {"SUNDRY_DEBTOR", "SUNDRY_CREDITOR"}:
        raise HTTPException(status_code=400, detail="party_group must be SUNDRY_DEBTOR or SUNDRY_CREDITOR")
    return group


def _party_exists(session, *, name: str, party_group: str, exclude_id: Optional[int] = None) -> bool:
    stmt = select(Party.id).where(
        func.lower(func.trim(func.coalesce(Party.name, ""))) == name.lower(),
        Party.party_group == party_group,
    )
    if exclude_id is not None:
        stmt = stmt.where(Party.id != int(exclude_id))
    return session.exec(stmt.limit(1)).first() is not None


def _customer_note_matches_expr(name: str):
    normalized = _normalize_name(name).lower()
    note = func.lower(func.ltrim(func.coalesce(Bill.notes, "")))
    base = f"customer: {normalized}"
    return or_(
        note == base,
        note.like(f"{base} |%"),
        note.like(f"{base}\n%"),
    )


def _bill_matches_party_expr(party: Party, customer_name: str):
    matches = [
        (Bill.party_id.is_(None) & Bill.customer_id.is_(None) & _customer_note_matches_expr(customer_name)),
        Bill.party_id == int(party.id or 0),
    ]
    if party.legacy_customer_id is not None:
        matches.append(Bill.party_id.is_(None) & (Bill.customer_id == int(party.legacy_customer_id)))
    return or_(*matches)


def _debtor_party_for_bill(session, bill: Bill) -> Optional[Party]:
    if bill.party_id is not None:
        party = session.get(Party, int(bill.party_id))
        if party and party.party_group == "SUNDRY_DEBTOR":
            return party
    if bill.customer_id is not None:
        party = session.exec(
            select(Party).where(
                Party.party_group == "SUNDRY_DEBTOR",
                Party.legacy_customer_id == int(bill.customer_id),
            )
        ).first()
        if party:
            return party
    for party in session.exec(select(Party).where(Party.party_group == "SUNDRY_DEBTOR")).all():
        if session.exec(select(Bill.id).where(Bill.id == int(bill.id), _bill_matches_party_expr(party, party.name))).first():
            return party
    return None


def _round2(x: float) -> float:
    return float(f"{float(x or 0):.2f}")


def _as_float(value) -> float:
    try:
        if value is None:
            return 0.0
        return float(value)
    except Exception:
        return 0.0


def _recalculate_bill_payment_state(session, bill: Bill) -> None:
    payments = session.exec(
        select(BillPayment).where(
            BillPayment.bill_id == bill.id,
            BillPayment.is_deleted == False,  # noqa: E712
        )
    ).all()
    exchange = session.exec(
        select(ExchangeRecord).where(ExchangeRecord.new_bill_id == int(bill.id or 0))
    ).first()
    _apply_bill_payment_state(session, bill, payments, exchange)


def _bill_totals(bill, payments, exchange):
    receipt_payments = [payment for payment in payments if not bool(getattr(payment, "is_writeoff", False))]
    writeoff_payments = [payment for payment in payments if bool(getattr(payment, "is_writeoff", False))]

    exchange_cash = _round2(_as_float(exchange.payment_cash)) if exchange else 0.0
    exchange_online = _round2(_as_float(exchange.payment_online)) if exchange else 0.0
    exchange_settled_by_return = _round2(
        max(0.0, _as_float(bill.total_amount) - max(0.0, _as_float(exchange.net_due)))
    ) if exchange else 0.0

    total_cash = _round2(exchange_cash + sum(_as_float(payment.cash_amount) for payment in receipt_payments))
    total_online = _round2(exchange_online + sum(_as_float(payment.online_amount) for payment in receipt_payments))
    # The automatic bill row uses credit_amount to record the portion still
    # owed. Only later receipt allocations represent credit that actually
    # settled the bill.
    total_credit = _round2(sum(
        _as_float(getattr(payment, "credit_amount", 0.0))
        for payment in receipt_payments
        if str(getattr(payment, "note", "") or "").strip().lower() != "auto: payment at bill creation"
    ))
    total_paid = _round2(exchange_settled_by_return + total_cash + total_online + total_credit)
    total_writeoff = _round2(sum(_as_float(getattr(payment, "writeoff_amount", 0.0)) for payment in writeoff_payments))
    return total_cash, total_online, total_paid, total_writeoff


def _apply_bill_payment_state(session, bill, payments, exchange):
    total_cash, total_online, total_paid, total_writeoff = _bill_totals(bill, payments, exchange)
    bill_total = _round2(_as_float(bill.total_amount))
    covered = _round2(total_paid + total_writeoff)
    receipt_payments = [payment for payment in payments if not payment.is_writeoff]
    remaining_credit = _round2(max(0.0, bill_total - covered))
    for payment in receipt_payments:
        if str(getattr(payment, "note", "") or "").strip().lower() != "auto: payment at bill creation":
            continue
        payment.credit_amount = remaining_credit
        channel_count = sum(
            amount > 0
            for amount in (
                _as_float(payment.cash_amount),
                _as_float(payment.online_amount),
                remaining_credit,
            )
        )
        payment.mode = (
            "split" if channel_count > 1
            else "cash" if _as_float(payment.cash_amount) > 0
            else "online" if _as_float(payment.online_amount) > 0
            else "credit"
        )
        session.add(payment)

    bill.payment_cash = total_cash
    bill.payment_online = total_online
    bill.paid_amount = total_paid
    bill.writeoff_amount = total_writeoff

    if bill_total <= 0:
        bill.payment_status = "PAID"
        bill.paid_at = bill.paid_at or getattr(bill, "date_time", None)
        bill.is_credit = False
    elif covered <= 0:
        bill.payment_status = "UNPAID"
        bill.paid_at = None
        bill.is_credit = True
    elif covered + 0.0001 < bill_total:
        bill.payment_status = "PARTIAL"
        bill.paid_at = None
        bill.is_credit = True
    else:
        bill.payment_status = "PAID"
        latest_paid_at = max((str(payment.received_at or "") for payment in payments), default="")
        bill.paid_at = latest_paid_at or None
        bill.is_credit = False


def _bill_inputs(session, bills):
    # Keep each IN clause below the variable limit on older SQLite builds.
    for start in range(0, len(bills), 400):
        batch = bills[start:start + 400]
        ids = [bill.id for bill in batch]
        payments = {}
        for row in session.exec(select(BillPayment).where(
            BillPayment.bill_id.in_(ids), BillPayment.is_deleted.is_(False)
        ).order_by(BillPayment.id)):
            payments.setdefault(row.bill_id, []).append(row)
        exchanges = {}
        for row in session.exec(select(ExchangeRecord).where(
            ExchangeRecord.new_bill_id.in_(ids)
        ).order_by(ExchangeRecord.id)):
            exchanges.setdefault(row.new_bill_id, row)
        for bill in batch:
            yield bill, payments.get(bill.id, []), exchanges.get(bill.id)


def _sync_bill_payment_states(session, bills: List[Bill]) -> None:
    changed = False
    for bill, payments, exchange in _bill_inputs(session, bills):
        before = (
            _round2(_as_float(getattr(bill, "payment_cash", 0.0))),
            _round2(_as_float(getattr(bill, "payment_online", 0.0))),
            _round2(_as_float(getattr(bill, "paid_amount", 0.0))),
            _round2(_as_float(getattr(bill, "writeoff_amount", 0.0))),
            str(getattr(bill, "payment_status", "") or ""),
            bool(getattr(bill, "is_credit", False)),
            getattr(bill, "paid_at", None),
        )
        _apply_bill_payment_state(session, bill, payments, exchange)
        after = (
            _round2(_as_float(getattr(bill, "payment_cash", 0.0))),
            _round2(_as_float(getattr(bill, "payment_online", 0.0))),
            _round2(_as_float(getattr(bill, "paid_amount", 0.0))),
            _round2(_as_float(getattr(bill, "writeoff_amount", 0.0))),
            str(getattr(bill, "payment_status", "") or ""),
            bool(getattr(bill, "is_credit", False)),
            getattr(bill, "paid_at", None),
        )
        if after != before:
            session.add(bill)
            changed = True
    if changed:
        session.commit()


def _active_receipt_adjustments(session, receipt_id: int) -> List[ReceiptBillAdjustment]:
    rows = session.exec(
        select(ReceiptBillAdjustment).where(ReceiptBillAdjustment.receipt_id == int(receipt_id))
    ).all()
    active: List[ReceiptBillAdjustment] = []
    for adjustment in rows:
        if adjustment.bill_payment_id is not None:
            payment = session.get(BillPayment, int(adjustment.bill_payment_id))
            if payment and bool(getattr(payment, "is_deleted", False)):
                continue
        active.append(adjustment)
    return active


def _sync_party_receipt_unallocated(session, receipt: PartyReceipt) -> None:
    adjusted = _round2(sum(_as_float(row.adjusted_amount) for row in _active_receipt_adjustments(session, int(receipt.id or 0))))
    refunded = refunded_amount(session, receipt.id)
    receipt.unallocated_amount = _round2(max(0.0, _as_float(receipt.total_amount) - adjusted - refunded))
    session.add(receipt)


def _party_net_advance(session, party: Party) -> float:
    customer_name = _party_customer_name(session, party)
    outstanding = 0.0
    for bill in session.exec(select(Bill).where(Bill.is_deleted == False).where(_bill_matches_party_expr(party, customer_name))).all():  # noqa: E712
        outstanding += max(0.0, _as_float(bill.total_amount) - _as_float(bill.paid_amount) - _as_float(getattr(bill, "writeoff_amount", 0)))
    advances = 0.0
    for row in session.exec(select(PartyReceipt).where(PartyReceipt.party_id == int(party.id), PartyReceipt.is_deleted == False)).all():  # noqa: E712
        _sync_party_receipt_unallocated(session, row)
        advances += _as_float(row.unallocated_amount)
    opening = _as_float(party.opening_balance)
    if str(party.opening_balance_type or "DR").upper() == "CR":
        opening = -opening
    return _round2(max(0.0, advances - opening - outstanding))


def _receipt_remaining_channels(session, receipt: PartyReceipt) -> tuple[float, float]:
    used_cash = 0.0
    used_online = 0.0
    for adjustment in _active_receipt_adjustments(session, int(receipt.id or 0)):
        if adjustment.bill_payment_id is None:
            continue
        payment = session.get(BillPayment, int(adjustment.bill_payment_id))
        if not payment or bool(getattr(payment, "is_deleted", False)):
            continue
        used_cash += _as_float(payment.cash_amount)
        used_online += _as_float(payment.online_amount)
    return (
        _round2(max(0.0, _as_float(receipt.cash_amount) - used_cash)),
        _round2(max(0.0, _as_float(receipt.online_amount) - used_online)),
    )


def _allocate_receipt_channels(amount: float, remaining_cash: float, remaining_online: float) -> tuple[float, float]:
    amount = _round2(amount)
    remaining_cash = _round2(max(0.0, remaining_cash))
    remaining_online = _round2(max(0.0, remaining_online))
    remaining_total = _round2(remaining_cash + remaining_online)
    if amount <= 0 or remaining_total <= 0:
        return 0.0, 0.0
    if remaining_online <= 0:
        return amount, 0.0
    if remaining_cash <= 0:
        return 0.0, amount
    cash_share = _round2((remaining_cash / remaining_total) * amount)
    cash_share = _round2(min(remaining_cash, max(0.0, cash_share)))
    online_share = _round2(amount - cash_share)
    if online_share > remaining_online:
        online_share = remaining_online
        cash_share = _round2(amount - online_share)
    return cash_share, online_share


def _receipt_adjustment_outs_by_receipt(
    session,
    receipt_ids: List[int],
    include_deleted_for_receipts: Optional[set[int]] = None,
) -> dict[int, List[ReceiptBillAdjustmentOut]]:
    ids = [int(receipt_id) for receipt_id in receipt_ids if int(receipt_id or 0) > 0]
    if not ids:
        return {}
    include_deleted_for_receipts = include_deleted_for_receipts or set()

    adjustments = session.exec(
        select(ReceiptBillAdjustment)
        .where(ReceiptBillAdjustment.receipt_id.in_(ids))
        .order_by(ReceiptBillAdjustment.created_at.asc(), ReceiptBillAdjustment.id.asc())
    ).all()
    payment_ids = [
        int(adjustment.bill_payment_id)
        for adjustment in adjustments
        if adjustment.bill_payment_id is not None
    ]
    payments_by_id = {
        int(payment.id): payment
        for payment in session.exec(select(BillPayment).where(BillPayment.id.in_(payment_ids))).all()
        if payment.id is not None
    } if payment_ids else {}

    out: dict[int, List[ReceiptBillAdjustmentOut]] = {}
    for adjustment in adjustments:
        if _as_float(adjustment.adjusted_amount) <= 0:
            continue
        payment = payments_by_id.get(int(adjustment.bill_payment_id or 0))
        if adjustment.bill_payment_id is not None:
            if (
                payment
                and bool(getattr(payment, "is_deleted", False))
                and int(adjustment.receipt_id) not in include_deleted_for_receipts
            ):
                continue
            cash_amount = _round2(_as_float(payment.cash_amount)) if payment else 0.0
            online_amount = _round2(_as_float(payment.online_amount)) if payment else 0.0
            credit_amount = _round2(_as_float(getattr(payment, "credit_amount", 0.0))) if payment else 0.0
        else:
            cash_amount = 0.0
            online_amount = 0.0
            credit_amount = 0.0

        receipt_id = int(adjustment.receipt_id)
        bill = session.get(Bill, int(adjustment.bill_id))
        bill_party = _debtor_party_for_bill(session, bill) if bill else None
        out.setdefault(receipt_id, []).append(
            ReceiptBillAdjustmentOut(
                **adjustment.model_dump(),
                cash_amount=cash_amount,
                online_amount=online_amount,
                credit_amount=credit_amount,
                party_id=int(bill_party.id) if bill_party and bill_party.id is not None else None,
                customer_name=bill_party.name if bill_party else None,
            )
        )
    return out


def _party_receipt_outs(session, receipts: List[PartyReceipt]) -> List[PartyReceiptOut]:
    receipt_ids = [int(receipt.id) for receipt in receipts if receipt.id is not None]
    deleted_receipt_ids = {
        int(receipt.id)
        for receipt in receipts
        if receipt.id is not None and bool(getattr(receipt, "is_deleted", False))
    }
    adjustments_by_receipt = _receipt_adjustment_outs_by_receipt(
        session,
        receipt_ids,
        include_deleted_for_receipts=deleted_receipt_ids,
    )
    out: List[PartyReceiptOut] = []
    totals = refunded_by_receipt(session, receipt_ids)
    payouts = session.exec(select(CustomerAdvanceRefund).where(
        CustomerAdvanceRefund.receipt_id.in_(receipt_ids)
    ).order_by(CustomerAdvanceRefund.refunded_at.desc(), CustomerAdvanceRefund.id.desc())).all()
    sources = {}
    for share in session.exec(select(AdvanceRefundAllocation).where(
        AdvanceRefundAllocation.refund_id.in_([row.id for row in payouts])
    ).order_by(AdvanceRefundAllocation.receipt_id)):
        sources.setdefault(share.refund_id, []).append(share.receipt_id)
    history = {}
    for row in payouts:
        history.setdefault(row.receipt_id, []).append(CustomerAdvanceRefundOut(
            **row.model_dump(), receipt_ids=sources.get(row.id, [row.receipt_id])
        ))
    for receipt in receipts:
        data = receipt.model_dump()
        data["adjustments"] = adjustments_by_receipt.get(int(receipt.id or 0), [])
        data["refunds"] = history.get(receipt.id, [])
        data["refunded_amount"] = _round2(totals.get(receipt.id, 0))
        out.append(PartyReceiptOut(**data))
    return out


def _party_receipt_out(session, receipt: PartyReceipt) -> PartyReceiptOut:
    return _party_receipt_outs(session, [receipt])[0]


def _sync_customer_debtor_parties(session) -> None:
    customers = session.exec(select(Customer).order_by(Customer.id.asc())).all()
    dirty = False
    ts = datetime.now().isoformat(timespec="seconds")
    # Match stable links first. Never reassign a linked debtor by name.
    debtors = session.exec(select(Party).where(Party.party_group == "SUNDRY_DEBTOR").order_by(Party.id)).all()
    linked = {}
    unlinked = {}
    for debtor in debtors:
        if debtor.legacy_customer_id:
            linked.setdefault(debtor.legacy_customer_id, debtor)
        else:
            unlinked.setdefault(_normalize_name(debtor.name).lower(), debtor)
    for customer in customers:
        customer_name = _normalize_name(customer.name)
        if not customer_name:
            continue
        party = linked.get(customer.id)
        if not party:
            party = unlinked.pop(customer_name.lower(), None)
        next_phone = _normalize_phone(customer.phone)
        next_address = _normalize_text(customer.address_line)
        if not party:
            session.add(
                Party(
                    name=customer_name,
                    party_group="SUNDRY_DEBTOR",
                    phone=next_phone,
                    address_line=next_address,
                    gst_number=None,
                    notes=None,
                    opening_balance=0.0,
                    opening_balance_type="DR",
                    legacy_customer_id=int(customer.id),
                    is_active=True,
                    created_at=ts,
                    updated_at=ts,
                )
            )
            dirty = True
            continue
        changed = False
        if int(getattr(party, "legacy_customer_id", 0) or 0) != int(customer.id):
            party.legacy_customer_id = int(customer.id)
            changed = True
        if _normalize_name(party.name) != customer_name:
            party.name = customer_name
            changed = True
        if _normalize_phone(party.phone) != next_phone:
            party.phone = next_phone
            changed = True
        if _normalize_text(party.address_line) != next_address:
            party.address_line = next_address
            changed = True
        if changed:
            party.updated_at = ts
            session.add(party)
            dirty = True
    # Exchange replacement bills historically did not copy the source bill's
    # customer linkage, so they disappeared from the customer ledger. Repair
    # those rows in place as the ledger is loaded, while preserving any newer
    # explicit linkage already stored on the replacement bill.
    for exchange in session.exec(select(ExchangeRecord)).all():
        source_bill = session.get(Bill, int(exchange.source_bill_id or 0))
        new_bill = session.get(Bill, int(exchange.new_bill_id or 0))
        if not source_bill or not new_bill:
            continue
        source_party = _debtor_party_for_bill(session, source_bill)
        changed = False
        if new_bill.customer_id is None and source_bill.customer_id is not None:
            new_bill.customer_id = int(source_bill.customer_id)
            changed = True
        if new_bill.party_id is None and source_bill.party_id is not None:
            new_bill.party_id = int(source_bill.party_id)
            changed = True
        if new_bill.party_id is None and source_party and source_party.id is not None:
            new_bill.party_id = int(source_party.id)
            changed = True
        if new_bill.customer_id is None and source_party and source_party.legacy_customer_id is not None:
            new_bill.customer_id = int(source_party.legacy_customer_id)
            changed = True
        if changed:
            session.add(new_bill)
            dirty = True
        credit_amount = _round2(float(getattr(exchange, "refund_credit", 0.0) or 0.0))
        if credit_amount > 0:
            if not bool(getattr(exchange, "customer_credit_migrated", False)):
                # Earlier exchange-credit handling reduced the source bill. Restore
                # that bill once; the credit now lives as a separate liability.
                source_bill.total_amount = _round2(float(source_bill.total_amount or 0.0) + credit_amount)
                exchange.customer_credit_migrated = True
                session.add(source_bill)
                session.add(exchange)
                _recalculate_bill_payment_state(session, source_bill)
                dirty = True
            from backend.routers.returns import sync_exchange_customer_credit
            sync_exchange_customer_credit(session, exchange, source_bill, credit_amount)
            dirty = True
    if dirty:
        session.commit()


def _party_customer_name(session, party: Party) -> str:
    customer_id = int(getattr(party, "legacy_customer_id", 0) or 0)
    if customer_id > 0:
        customer = session.get(Customer, customer_id)
        if customer and _normalize_name(customer.name):
            return _normalize_name(customer.name)
    return _normalize_name(party.name)


def _normalize_payment_ts(raw: Optional[str]) -> str:
    if not raw:
        return datetime.now().isoformat(timespec="seconds")
    s = str(raw).strip().replace(" ", "T")
    if len(s) == 10:
        s = f"{s}T00:00:00"
    try:
        return datetime.fromisoformat(s).isoformat(timespec="seconds")
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid payment_date. Use YYYY-MM-DD")


def _validate_receipt_mode(mode: str, cash_amount: float, online_amount: float) -> tuple[float, float, float]:
    normalized = str(mode or "").strip().lower()
    cash = _round2(cash_amount)
    online = _round2(online_amount)
    if normalized not in {"cash", "online", "split"}:
        raise HTTPException(status_code=400, detail="mode must be cash, online, or split")
    if normalized == "cash" and online != 0:
        raise HTTPException(status_code=400, detail="online_amount must be 0 for cash mode")
    if normalized == "online" and cash != 0:
        raise HTTPException(status_code=400, detail="cash_amount must be 0 for online mode")
    total = _round2(cash + online)
    if total <= 0:
        raise HTTPException(status_code=400, detail="Receipt total must be greater than 0")
    return cash, online, total


def _infer_return_refund_mode(row: Return) -> str:
    stored = str(getattr(row, "refund_mode", "") or "").strip().lower()
    if stored in {"cash", "online", "split", "credit", "customer_credit"}:
        return stored
    credit = _round2(float(getattr(row, "credit_amount", 0.0) or 0.0))
    cash = _round2(float(getattr(row, "refund_cash", 0.0) or 0.0))
    online = _round2(float(getattr(row, "refund_online", 0.0) or 0.0))
    if credit > 0 and (cash > 0 or online > 0):
        return "split"
    if credit > 0:
        return "credit"
    if cash > 0 and online > 0:
        return "split"
    if cash > 0:
        return "cash"
    if online > 0:
        return "online"
    return "credit"


def _return_credit_amount(row: Return) -> float:
    credit = _round2(float(getattr(row, "credit_amount", 0.0) or 0.0))
    if credit > 0:
        return credit
    cash = _round2(float(getattr(row, "refund_cash", 0.0) or 0.0))
    online = _round2(float(getattr(row, "refund_online", 0.0) or 0.0))
    if cash <= 0 and online <= 0:
        return _round2(float(getattr(row, "subtotal_return", 0.0) or 0.0))
    return 0.0


@router.post("/", response_model=PartyOut, status_code=201)
def create_party(payload: PartyCreate) -> PartyOut:
    require_min_role("MANAGER", context="Party creation")
    name = _normalize_name(payload.name)
    if not name:
        raise HTTPException(status_code=400, detail="Party name is required")

    party_group = _normalize_group(payload.party_group)
    now = datetime.now().isoformat(timespec="seconds")

    with get_session() as session:
        if _party_exists(session, name=name, party_group=party_group):
            raise HTTPException(status_code=400, detail="Party already exists in this group")

        row = Party(
            name=name,
            party_group=party_group,
            phone=_normalize_phone(payload.phone),
            address_line=_normalize_text(payload.address_line),
            gst_number=_normalize_text(payload.gst_number),
            notes=_normalize_text(payload.notes),
            opening_balance=float(payload.opening_balance or 0),
            opening_balance_type=(payload.opening_balance_type or "DR").upper(),
            is_active=True,
            created_at=now,
            updated_at=now,
        )
        session.add(row)
        log_audit(
            session,
            entity_type="PARTY",
            entity_id=None,
            action="CREATE",
            note=f"Created party {name}",
            details={"name": name, "party_group": party_group},
        )
        session.commit()
        session.refresh(row)
        return row


@router.get("/", response_model=List[PartyOut])
def list_parties(
    q: Optional[str] = Query(None),
    party_group: Optional[str] = Query(None),
    is_active: Optional[bool] = Query(None),
    limit: int = Query(200, ge=1, le=1000),
    offset: int = Query(0, ge=0),
) -> List[PartyOut]:
    with get_session() as session:
        _sync_customer_debtor_parties(session)
        stmt = select(Party)
        if party_group:
            stmt = stmt.where(Party.party_group == _normalize_group(party_group))
        if is_active is not None:
            stmt = stmt.where(Party.is_active == is_active)
        qq = _normalize_text(q)
        if qq:
            like = f"%{qq.lower()}%"
            stmt = stmt.where(
                or_(
                    func.lower(func.coalesce(Party.name, "")).like(like),
                    func.lower(func.coalesce(Party.phone, "")).like(like),
                    func.lower(func.coalesce(Party.address_line, "")).like(like),
                    func.lower(func.coalesce(Party.gst_number, "")).like(like),
                )
            )
        stmt = stmt.order_by(func.lower(Party.name).asc(), Party.id.desc()).offset(offset).limit(limit)
        return session.exec(stmt).all()


@router.get("/customer-ledger-directory", response_model=List[PartyOut])
def customer_ledger_directory():
    """Load debtor identities once without computing balances for every customer."""
    with get_session() as session:
        _sync_customer_debtor_parties(session)
        return session.exec(
            select(Party).outerjoin(Customer, Customer.id == Party.legacy_customer_id)
            .where(Party.party_group == "SUNDRY_DEBTOR", Party.is_active.is_(True),
                   or_(Party.legacy_customer_id.is_(None), Customer.is_active.is_(True)))
            .order_by(func.lower(Party.name), Party.id.desc())
        ).all()


@router.get("/lookup/{party_id}", response_model=PartyOut)
def get_party(party_id: int) -> PartyOut:
    with get_session() as session:
        _sync_customer_debtor_parties(session)
        row = session.get(Party, party_id)
        if not row:
            raise HTTPException(status_code=404, detail="Party not found")
        return row


@router.patch("/{party_id}", response_model=PartyOut)
def update_party(party_id: int, payload: PartyUpdate) -> PartyOut:
    require_min_role("MANAGER", context="Party update")
    with get_session() as session:
        row = session.get(Party, party_id)
        if not row:
            raise HTTPException(status_code=404, detail="Party not found")

        data = payload.dict(exclude_unset=True)
        if "name" in data:
            name = _normalize_name(data["name"])
            if not name:
                raise HTTPException(status_code=400, detail="Party name is required")
            group = _normalize_group(data.get("party_group", row.party_group))
            if _party_exists(session, name=name, party_group=group, exclude_id=party_id):
                raise HTTPException(status_code=400, detail="Party already exists in this group")
            row.name = name
        if "party_group" in data:
            row.party_group = _normalize_group(data["party_group"])
        if "phone" in data:
            row.phone = _normalize_phone(data["phone"])
        if "address_line" in data:
            row.address_line = _normalize_text(data["address_line"])
        if "gst_number" in data:
            row.gst_number = _normalize_text(data["gst_number"])
        if "notes" in data:
            row.notes = _normalize_text(data["notes"])
        if "opening_balance" in data:
            row.opening_balance = float(data["opening_balance"] or 0)
        if "opening_balance_type" in data:
            row.opening_balance_type = str(data["opening_balance_type"] or "DR").upper()
        if "is_active" in data:
            row.is_active = bool(data["is_active"])
        row.updated_at = datetime.now().isoformat(timespec="seconds")
        session.add(row)
        ensure_party_ledger(session, row)
        log_audit(
            session,
            entity_type="PARTY",
            entity_id=int(row.id),
            action="UPDATE",
            note=f"Updated party {row.name}",
            details=row.dict(),
        )
        session.commit()
        session.refresh(row)
        return row


@router.delete("/{party_id}", status_code=204)
def deactivate_party(party_id: int) -> Response:
    require_min_role("MANAGER", context="Party deactivation")
    with get_session() as session:
        row = session.get(Party, party_id)
        if not row:
            raise HTTPException(status_code=404, detail="Party not found")
        row.is_active = False
        row.updated_at = datetime.now().isoformat(timespec="seconds")
        session.add(row)
        log_audit(
            session,
            entity_type="PARTY",
            entity_id=int(row.id),
            action="DEACTIVATE",
            note=f"Deactivated party {row.name}",
            details={"party_group": row.party_group},
        )
        session.commit()
        return Response(status_code=204)


@router.get("/{party_id}/closing-balance")
def debtor_closing_balance(party_id: int):
    """Read one SQLite snapshot independently of detailed history and its repairs."""
    with get_session() as session:
        session.exec(text("BEGIN"))
        party = session.get(Party, party_id)
        if not party or party.party_group != "SUNDRY_DEBTOR":
            raise HTTPException(status_code=404, detail="Debtor party not found")
        name = _party_customer_name(session, party)
        bills = session.exec(select(Bill).where(
            Bill.is_deleted.is_(False), _bill_matches_party_expr(party, name)
        )).all()
        outstanding = 0.0
        for bill, payments, exchange in _bill_inputs(session, bills):
            _, _, paid, written_off = _bill_totals(bill, payments, exchange)
            outstanding += _round2(max(0.0, bill.total_amount - paid - written_off))
        advances = session.exec(select(func.sum(PartyReceipt.unallocated_amount)).where(
            PartyReceipt.party_id == party_id, PartyReceipt.is_deleted.is_(False)
        )).one() or 0.0
        opening = party.opening_balance or 0.0
        if party.opening_balance_type == "CR":
            opening = -opening
        return {"closing_balance": _round2(opening + outstanding - advances)}


@router.get("/{party_id}/debtor-ledger", response_model=List[DebtorLedgerRow])
def debtor_ledger(party_id: int, directory_loaded: bool = False) -> List[DebtorLedgerRow]:
    with get_session() as session:
        if not directory_loaded:
            _sync_customer_debtor_parties(session)
        party = session.get(Party, party_id)
        if not party or party.party_group != "SUNDRY_DEBTOR":
            raise HTTPException(status_code=404, detail="Debtor party not found")
        customer_name = _party_customer_name(session, party)

        stmt = (
            select(Bill)
            .where(Bill.is_deleted == False)  # noqa: E712
            .where(_bill_matches_party_expr(party, customer_name))
            .order_by(Bill.date_time.desc(), Bill.id.desc())
        )
        rows = session.exec(stmt).all()
        _sync_bill_payment_states(session, rows)
        out: List[DebtorLedgerRow] = []
        for bill in rows:
            total = float(bill.total_amount or 0)
            paid = float(bill.paid_amount or 0)
            writeoff = float(getattr(bill, "writeoff_amount", 0.0) or 0)
            outstanding = max(0.0, total - paid - writeoff)
            out.append(
                DebtorLedgerRow(
                    bill_id=bill.id,
                    bill_number=getattr(bill, "bill_number", None) or str(bill.id),
                    bill_date=bill.date_time,
                    customer_name=customer_name,
                    total_amount=round(total, 2),
                    paid_amount=round(paid, 2),
                    writeoff_amount=round(writeoff, 2),
                    outstanding_amount=round(outstanding, 2),
                    payment_status=str(bill.payment_status or "UNPAID"),
                    notes=bill.notes,
                )
            )
        return out


@router.get("/{party_id}/open-bills", response_model=List[OpenBillOut])
def debtor_open_bills(party_id: int) -> List[OpenBillOut]:
    with get_session() as session:
        _sync_customer_debtor_parties(session)
        party = session.get(Party, party_id)
        if not party or party.party_group != "SUNDRY_DEBTOR":
            raise HTTPException(status_code=404, detail="Debtor party not found")
        customer_name = _party_customer_name(session, party)

        rows = session.exec(
            select(Bill)
            .where(Bill.is_deleted == False)  # noqa: E712
            .where(_bill_matches_party_expr(party, customer_name))
            .order_by(Bill.date_time.desc(), Bill.id.desc())
        ).all()
        _sync_bill_payment_states(session, rows)
        out: List[OpenBillOut] = []
        for bill in rows:
            total = float(bill.total_amount or 0)
            paid = float(bill.paid_amount or 0)
            writeoff = float(getattr(bill, "writeoff_amount", 0.0) or 0)
            outstanding = max(0.0, total - paid - writeoff)
            if outstanding <= 0.0001:
                continue
            out.append(
                OpenBillOut(
                    bill_id=bill.id,
                    bill_number=getattr(bill, "bill_number", None) or str(bill.id),
                    bill_date=bill.date_time,
                    total_amount=_round2(total),
                    paid_amount=_round2(paid),
                    writeoff_amount=_round2(writeoff),
                    outstanding_amount=_round2(outstanding),
                    payment_status=str(bill.payment_status or "UNPAID"),
                    notes=bill.notes,
                )
            )
        return out


@router.get("/{party_id}/returns", response_model=List[CustomerReturnLedgerRow])
def debtor_returns(party_id: int, directory_loaded: bool = False) -> List[CustomerReturnLedgerRow]:
    with get_session() as session:
        if not directory_loaded:
            _sync_customer_debtor_parties(session)
        party = session.get(Party, party_id)
        if not party or party.party_group != "SUNDRY_DEBTOR":
            raise HTTPException(status_code=404, detail="Debtor party not found")
        customer_name = _party_customer_name(session, party)

        bills = session.exec(
            select(Bill)
            .where(_bill_matches_party_expr(party, customer_name))
        ).all()
        bill_ids = [int(bill.id) for bill in bills if bill.id is not None]
        if not bill_ids:
            return []

        exchange_by_return_id = {
            int(row.return_id): row
            for row in session.exec(select(ExchangeRecord).where(ExchangeRecord.return_id.is_not(None))).all()
            if row.return_id is not None
        }
        rows = session.exec(
            select(Return)
            .where(Return.source_bill_id.in_(bill_ids))
            .order_by(Return.date_time.desc(), Return.id.desc())
        ).all()

        out: List[CustomerReturnLedgerRow] = []
        for row in rows:
            refund_mode = _infer_return_refund_mode(row)
            subtotal = _round2(float(getattr(row, "subtotal_return", 0.0) or 0.0))
            exchange = exchange_by_return_id.get(int(row.id or 0))
            item_rows = session.exec(
                select(ReturnItem).where(ReturnItem.return_id == int(row.id or 0))
            ).all()
            items: List[CustomerReturnLedgerItem] = []
            for item_row in item_rows:
                item = session.get(Item, int(item_row.item_id or 0)) if item_row.item_id else None
                items.append(
                    CustomerReturnLedgerItem(
                        item_id=int(item_row.item_id or 0),
                        item_name=item_row.item_name,
                        brand=str(item.brand) if item and item.brand else None,
                        quantity=int(item_row.quantity or 0),
                        mrp=_round2(float(item_row.mrp or 0.0)),
                        line_total=_round2(float(item_row.line_total or 0.0)),
                    )
                )
            out.append(
                CustomerReturnLedgerRow(
                    return_id=int(row.id or 0),
                    date_time=row.date_time,
                    source_bill_id=row.source_bill_id,
                    customer_name=customer_name,
                    subtotal_return=subtotal,
                    refund_mode=refund_mode,
                    refund_cash=_round2(float(getattr(row, "refund_cash", 0.0) or 0.0)),
                    refund_online=_round2(float(getattr(row, "refund_online", 0.0) or 0.0)),
                    credit_amount=_return_credit_amount(row),
                    exchange_id=int(exchange.id) if exchange and exchange.id is not None else None,
                    exchange_new_bill_id=int(exchange.new_bill_id) if exchange and exchange.new_bill_id is not None else None,
                    exchange_theoretical_net=_round2(exchange.theoretical_net) if exchange else None,
                    exchange_net_due=_round2(exchange.net_due) if exchange else None,
                    exchange_payment_mode=str(exchange.payment_mode or "cash") if exchange else None,
                    exchange_payment_cash=_round2(exchange.payment_cash) if exchange else 0.0,
                    exchange_payment_online=_round2(exchange.payment_online) if exchange else 0.0,
                    exchange_payment_credit=_round2(exchange.payment_credit) if exchange else 0.0,
                    exchange_refund_cash=_round2(exchange.refund_cash) if exchange else 0.0,
                    exchange_refund_online=_round2(exchange.refund_online) if exchange else 0.0,
                    exchange_refund_credit=_round2(exchange.refund_credit) if exchange else 0.0,
                    notes=row.notes,
                    items=items,
                )
            )
        return out


@router.get("/{party_id}/receipts", response_model=List[PartyReceiptOut])
def list_party_receipts(
    party_id: int,
    deleted_filter: str = Query("active", pattern="^(active|deleted|all)$"),
    directory_loaded: bool = False,
) -> List[PartyReceiptOut]:
    with get_session() as session:
        if not directory_loaded:
            _sync_customer_debtor_parties(session)
        party = session.get(Party, party_id)
        if not party or party.party_group != "SUNDRY_DEBTOR":
            raise HTTPException(status_code=404, detail="Debtor party not found")
        stmt = select(PartyReceipt).where(PartyReceipt.party_id == party_id)
        if deleted_filter == "active":
            stmt = stmt.where(PartyReceipt.is_deleted == False)  # noqa: E712
        elif deleted_filter == "deleted":
            stmt = stmt.where(PartyReceipt.is_deleted == True)  # noqa: E712
        rows = session.exec(stmt.order_by(PartyReceipt.id.desc())).all()
        return _party_receipt_outs(session, rows)


@router.get("/receipts", response_model=List[PartyReceiptOut])
def list_receipts(
    from_date: Optional[str] = Query(None, description="YYYY-MM-DD"),
    to_date: Optional[str] = Query(None, description="YYYY-MM-DD (inclusive)"),
    limit: int = Query(500, ge=1, le=1000),
    offset: int = Query(0, ge=0),
) -> List[PartyReceiptOut]:
    with get_session() as session:
        _sync_customer_debtor_parties(session)
        stmt = (
            select(PartyReceipt)
            .where(PartyReceipt.is_deleted == False)  # noqa: E712
            .order_by(PartyReceipt.id.desc())
            .offset(offset)
            .limit(limit)
        )
        if from_date:
            stmt = stmt.where(PartyReceipt.received_at >= f"{from_date}T00:00:00")
        if to_date:
            stmt = stmt.where(PartyReceipt.received_at <= f"{to_date}T23:59:59.999999")
        rows = session.exec(stmt).all()
        return _party_receipt_outs(session, rows)


@router.get("/{party_id}/receipt-adjustments", response_model=List[ReceiptBillAdjustmentOut])
def list_receipt_adjustments(party_id: int) -> List[ReceiptBillAdjustmentOut]:
    with get_session() as session:
        _sync_customer_debtor_parties(session)
        party = session.get(Party, party_id)
        if not party or party.party_group != "SUNDRY_DEBTOR":
            raise HTTPException(status_code=404, detail="Debtor party not found")
        rows = session.exec(
            select(ReceiptBillAdjustment)
            .join(PartyReceipt, PartyReceipt.id == ReceiptBillAdjustment.receipt_id)
            .where(PartyReceipt.party_id == party_id)
            .where(PartyReceipt.is_deleted == False)  # noqa: E712
            .order_by(ReceiptBillAdjustment.id.desc())
        ).all()
        grouped = _receipt_adjustment_outs_by_receipt(
            session,
            sorted({int(row.receipt_id) for row in rows}),
        )
        out = [adjustment for receipt_rows in grouped.values() for adjustment in receipt_rows]
        return sorted(out, key=lambda row: int(row.id), reverse=True)


@router.post("/{party_id}/receipts", response_model=Optional[PartyReceiptOut], status_code=201)
def create_party_receipt(party_id: int, payload: PartyReceiptCreate) -> Optional[PartyReceiptOut]:
    with get_session() as session:
        _sync_customer_debtor_parties(session)
        party = session.get(Party, party_id)
        if not party or party.party_group != "SUNDRY_DEBTOR":
            raise HTTPException(status_code=404, detail="Debtor party not found")
        customer_name = _party_customer_name(session, party)

        cash, online, total_amount = _validate_receipt_mode(payload.mode, payload.cash_amount, payload.online_amount)
        receipt_ts = _normalize_payment_ts(payload.payment_date)
        assert_financial_year_unlocked(session, receipt_ts, context="Customer receipt")

        normalized_loan_adjustments = []
        loan_total = 0.0
        planned_by_loan = {}
        if payload.loan_adjustments:
            require_min_role("MANAGER", context="Loan repayment")
            from backend.routers.loans import _account, _loan_date, _loan_model

            for loan_adj in payload.loan_adjustments:
                book = str(loan_adj.loan_book or "").strip().upper()
                if book not in {"CASH", "BANK", "OPENING"}:
                    raise HTTPException(status_code=400, detail="loan_book must be CASH, BANK or OPENING")
                loan = session.get(_loan_model(book), int(loan_adj.loan_entry_id))
                if not loan or (book != "OPENING" and loan.entry_type != "LOAN") or (book == "OPENING" and loan.is_deleted):
                    raise HTTPException(status_code=404, detail=f"Loan {book} #{loan_adj.loan_entry_id} not found")
                if int(loan.party_id or 0) != int(party.id):
                    raise HTTPException(status_code=400, detail="Selected loan does not belong to this customer")
                amount = _round2(loan_adj.amount)
                if amount <= 0:
                    raise HTTPException(status_code=400, detail="Loan repayment amounts must be greater than 0")
                account = _account(session, loan, book)
                loan_key = (book, int(loan.id))
                planned = _round2(planned_by_loan.get(loan_key, 0.0) + amount)
                if planned > account.outstanding_amount + 0.0001:
                    raise HTTPException(status_code=400, detail=f"Repayment exceeds outstanding loan amount of {account.outstanding_amount:.2f}")
                if receipt_ts[:10] < _loan_date(loan):
                    raise HTTPException(status_code=400, detail="Repayment date cannot be before the selected loan date")
                loan_total = _round2(loan_total + amount)
                planned_by_loan[loan_key] = planned
                normalized_loan_adjustments.append((loan, book, amount))

        if loan_total > total_amount + 0.0001:
            raise HTTPException(status_code=400, detail="Loan repayments cannot exceed receipt total")
        customer_receipt_total = _round2(total_amount - loan_total)
        loan_cash_total = _round2(loan_total * (cash / total_amount)) if total_amount > 0 else 0.0
        customer_receipt_cash = _round2(cash - loan_cash_total)
        customer_receipt_online = _round2(customer_receipt_total - customer_receipt_cash)

        open_bills = {
            int(bill.id): bill
            for bill in session.exec(
                select(Bill)
                .where(Bill.is_deleted == False)  # noqa: E712
                .where(_bill_matches_party_expr(party, customer_name))
            ).all()
        }

        adjustment_total = 0.0
        normalized_adjustments = []
        planned_by_bill = {}
        for adj in payload.adjustments:
            bill = session.get(Bill, int(adj.bill_id)) if payload.allow_cross_customer else open_bills.get(int(adj.bill_id))
            bill_party = _debtor_party_for_bill(session, bill) if bill else None
            if not bill:
                raise HTTPException(status_code=400, detail=f"Bill {adj.bill_id} does not belong to this customer")
            if bool(getattr(bill, "is_deleted", False)) or not bill_party:
                raise HTTPException(status_code=400, detail=f"Bill {adj.bill_id} is not an active customer bill")
            if not payload.allow_cross_customer and int(bill_party.id or 0) != int(party.id or 0):
                raise HTTPException(status_code=400, detail=f"Bill {adj.bill_id} does not belong to this customer")
            outstanding = max(
                0.0,
                float(bill.total_amount or 0) - float(bill.paid_amount or 0) - float(getattr(bill, "writeoff_amount", 0.0) or 0),
            )
            amount = _round2(adj.amount)
            if amount <= 0:
                raise HTTPException(status_code=400, detail="Adjustment amounts must be greater than 0")
            planned = _round2(planned_by_bill.get(int(bill.id), 0.0) + amount)
            if planned > outstanding + 0.0001:
                raise HTTPException(status_code=400, detail=f"Adjustment for bill {adj.bill_id} exceeds outstanding amount")
            adjustment_total = _round2(adjustment_total + amount)
            planned_by_bill[int(bill.id)] = planned
            normalized_adjustments.append((bill, amount))

        if adjustment_total > customer_receipt_total + 0.0001:
            raise HTTPException(status_code=400, detail="Adjusted amount cannot exceed receipt total")

        receipt = None
        if customer_receipt_total > 0.0001:
            unallocated = _round2(customer_receipt_total - adjustment_total)
            receipt_mode = "split" if customer_receipt_cash > 0.0001 and customer_receipt_online > 0.0001 else "online" if customer_receipt_online > 0.0001 else "cash"
            receipt = PartyReceipt(
                party_id=party.id, received_at=receipt_ts, mode=receipt_mode,
                cash_amount=customer_receipt_cash, online_amount=customer_receipt_online,
                total_amount=customer_receipt_total, unallocated_amount=unallocated,
                note=_normalize_text(payload.note), is_deleted=False, deleted_at=None,
            )
            session.add(receipt)
            session.flush()
            log_audit(session, entity_type="PARTY_RECEIPT", entity_id=int(receipt.id), action="CREATE",
                      note=f"Created customer receipt #{receipt.id}",
                      details={"party_id": party.id, "total_amount": receipt.total_amount, "unallocated_amount": receipt.unallocated_amount})

        for bill, amount in normalized_adjustments:
            cash_share = _round2((customer_receipt_cash / customer_receipt_total) * amount) if customer_receipt_total > 0 else 0.0
            online_share = _round2(amount - cash_share)
            bill_payment = BillPayment(
                bill_id=bill.id,
                received_at=receipt_ts,
                mode=str(receipt.mode).strip().lower(),
                cash_amount=cash_share,
                online_amount=online_share,
                writeoff_amount=0.0,
                note=f"party receipt #{receipt.id} from {party.name}",
                is_writeoff=False,
                is_deleted=False,
                deleted_at=None,
            )
            session.add(bill_payment)
            session.flush()

            session.add(
                ReceiptBillAdjustment(
                    receipt_id=receipt.id,
                    bill_id=bill.id,
                    bill_payment_id=bill_payment.id,
                    adjusted_amount=amount,
                    created_at=receipt_ts,
                )
            )

            _recalculate_bill_payment_state(session, bill)
            session.add(bill)

        remaining_loan_cash = loan_cash_total
        for loan, book, amount in normalized_loan_adjustments:
            cash_part = _round2(min(amount, remaining_loan_cash))
            online_part = _round2(amount - cash_part)
            for settlement_book, part in (("CASH", cash_part), ("BANK", online_part)):
                if part <= 0.0001:
                    continue
                loan_adjustment = LoanAdjustment(
                    loan_entry_id=int(loan.id), loan_book=book, party_id=int(party.id), adjustment_type="MONEY",
                    amount=part, note=_normalize_text(payload.note), adjusted_at=receipt_ts, settlement_book=settlement_book,
                )
                session.add(loan_adjustment)
                session.flush()
                post_loan_adjustment_voucher(session, loan_adjustment, party)
                if settlement_book == "CASH":
                    entry = CashbookEntry(entry_type="LOAN_REPAYMENT", amount=part, created_at=receipt_ts, party_id=int(party.id), note=payload.note or f"Loan repayment from {party.name}")
                    session.add(entry); session.flush(); loan_adjustment.cashbook_entry_id = int(entry.id)
                    remaining_loan_cash = _round2(remaining_loan_cash - part)
                else:
                    entry = BankbookEntry(entry_type="LOAN_REPAYMENT", mode="UPI", amount=part, txn_charges=0, created_at=receipt_ts, party_id=int(party.id), note=payload.note or f"Loan repayment from {party.name}")
                    session.add(entry); session.flush(); loan_adjustment.bankbook_entry_id = int(entry.id)
                session.add(loan_adjustment)

        if receipt is not None:
            post_party_receipt_voucher(session, int(receipt.id), party, receipt.received_at,
                                       float(receipt.total_amount or 0), float(receipt.cash_amount or 0),
                                       float(receipt.online_amount or 0), receipt.note)

        session.commit()
        if receipt is None:
            return None
        session.refresh(receipt)
        return _party_receipt_out(session, receipt)


@router.post("/{party_id}/receipts/{receipt_id}/refund", response_model=CustomerAdvanceRefundOut, status_code=201)
def refund_customer_advance(party_id: int, receipt_id: int, payload: CustomerAdvanceRefundCreate) -> CustomerAdvanceRefundOut:
    return _return_advance(party_id, payload, receipt_id)


@router.post("/{party_id}/advance-refunds/all", response_model=CustomerAdvanceRefundOut, status_code=201)
def refund_all_customer_advances(party_id: int, payload: CustomerAdvanceRefundCreate):
    return _return_advance(party_id, payload, None)


def _return_advance(party_id, payload, receipt_id):
    with get_session() as session:
        _sync_customer_debtor_parties(session)
        # Reserve the SQLite writer before reading the available balance.
        if session.get_bind().dialect.name == "sqlite":
            session.exec(text("UPDATE party SET id=id WHERE id=:id").bindparams(id=party_id))
        party = session.get(Party, party_id)
        if not party or party.party_group != "SUNDRY_DEBTOR":
            raise HTTPException(status_code=404, detail="Debtor party not found")
        book = str(payload.book or "").strip().upper()
        if book not in {"CASH", "BANK", "SPLIT"}:
            raise HTTPException(status_code=400, detail="book must be CASH, BANK, or SPLIT")
        amount = _round2(payload.amount)
        if amount <= 0:
            raise HTTPException(status_code=400, detail="Refund amount must be greater than 0")
        allocations = []
        if receipt_id is None:
            net = _party_net_advance(session, party)
            session.flush()
            receipts = session.exec(select(PartyReceipt).where(
                PartyReceipt.party_id == party_id, PartyReceipt.is_deleted.is_(False),
                func.lower(PartyReceipt.mode) != "credit", PartyReceipt.unallocated_amount > 0,
            ).order_by(PartyReceipt.received_at, PartyReceipt.id)).all()
            available = _round2(min(net, sum(row.unallocated_amount for row in receipts)))
            if amount != available:
                raise HTTPException(status_code=409, detail=f"Advance changed. Available: {available:.2f}. Reopen Return All.")
            remaining = amount
            for row in receipts:
                share = _round2(min(remaining, row.unallocated_amount))
                if share > 0:
                    allocations.append((row, share))
                    remaining = _round2(remaining - share)
                if not remaining:
                    break
            if remaining or not allocations:
                raise HTTPException(status_code=409, detail="Refresh the customer's advances and try again")
            receipt = allocations[0][0]
        else:
            receipt = session.get(PartyReceipt, receipt_id)
            if not receipt or int(receipt.party_id) != int(party_id) or receipt.is_deleted:
                raise HTTPException(status_code=404, detail="Active receipt not found")
            _sync_party_receipt_unallocated(session, receipt)
            refundable = _round2(receipt.unallocated_amount)
            if str(receipt.mode or "").lower() != "credit":
                refundable = min(refundable, _party_net_advance(session, party))
            if amount > refundable:
                raise HTTPException(status_code=400, detail=f"Refund exceeds customer's actual available advance of {refundable:.2f}")
            allocations.append((receipt, amount))
        refund_ts = _normalize_payment_ts(payload.refund_date)
        assert_financial_year_unlocked(session, refund_ts, context="Customer advance refund")
        cash_amount = amount if book == "CASH" else _round2(payload.cash_amount) if book == "SPLIT" else 0
        bank_amount = amount if book == "BANK" else _round2(payload.bank_amount) if book == "SPLIT" else 0
        if book == "SPLIT":
            if cash_amount <= 0 or bank_amount <= 0:
                raise HTTPException(status_code=400, detail="Split return requires both cash and bank amounts")
            if abs(_round2(cash_amount + bank_amount) - amount) > 0.0001:
                raise HTTPException(status_code=400, detail="Cash and bank amounts must equal the total return amount")
        bank_mode = str(payload.bank_mode or "UPI").strip().upper() if bank_amount > 0 else None
        if bank_amount > 0 and bank_mode not in {"UPI", "NEFT", "RTGS", "IMPS"}:
            raise HTTPException(status_code=400, detail="bank_mode must be UPI, NEFT, RTGS, or IMPS")
        reference = f"{len(allocations)} receipts" if receipt_id is None else f"receipt #{receipt.id}"
        note = _normalize_text(payload.note) or f"Advance return to {party.name} ({reference})"
        refund = CustomerAdvanceRefund(receipt_id=int(receipt.id), party_id=int(party.id), book=book, amount=amount, cash_amount=cash_amount, bank_amount=bank_amount, refunded_at=refund_ts, note=note, bank_mode=bank_mode)
        session.add(refund)
        session.flush()
        if cash_amount > 0:
            entry = CashbookEntry(created_at=refund_ts, entry_type="WITHDRAWAL", amount=cash_amount, note=note, party_id=int(party.id))
            session.add(entry); session.flush(); refund.cashbook_entry_id = int(entry.id)
        if bank_amount > 0:
            entry = BankbookEntry(created_at=refund_ts, entry_type="WITHDRAWAL", mode=bank_mode or "UPI", amount=bank_amount, txn_charges=0, note=note, party_id=int(party.id))
            session.add(entry); session.flush(); refund.bankbook_entry_id = int(entry.id)
        session.add(refund)
        if receipt_id is None:
            for row, share in allocations:
                session.add(AdvanceRefundAllocation(refund_id=refund.id, receipt_id=row.id, amount=share))
        session.flush()
        for row, _ in allocations:
            _sync_party_receipt_unallocated(session, row)
        post_customer_advance_refund_voucher(session, refund, party)
        log_audit(session, entity_type="CUSTOMER_ADVANCE_REFUND", entity_id=int(refund.id), action="CREATE", note=f"Returned customer advance #{refund.id}", details={"party_id": party.id, "receipt_id": receipt.id, "book": book, "amount": amount})
        session.commit(); session.refresh(refund)
        return CustomerAdvanceRefundOut(**refund.model_dump(), receipt_ids=[row.id for row, _ in allocations])


@router.delete("/{party_id}/advance-refunds/{refund_id}", response_model=CustomerAdvanceRefundOut)
def delete_customer_advance_refund(party_id: int, refund_id: int) -> CustomerAdvanceRefundOut:
    require_min_role("MANAGER", context="Customer advance refund delete")
    with get_session() as session:
        refund = session.get(CustomerAdvanceRefund, refund_id)
        if not refund or int(refund.party_id) != int(party_id):
            raise HTTPException(status_code=404, detail="Advance refund not found")
        if refund.is_deleted:
            return CustomerAdvanceRefundOut(**refund.model_dump())
        assert_financial_year_unlocked(session, refund.refunded_at, context="Customer advance refund delete")
        if refund.cashbook_entry_id:
            session.exec(text("DELETE FROM cashbookentry WHERE id = :id").bindparams(id=int(refund.cashbook_entry_id)))
        if refund.bankbook_entry_id:
            session.exec(text("DELETE FROM bankbookentry WHERE id = :id").bindparams(id=int(refund.bankbook_entry_id)))
        refund.is_deleted = True; refund.deleted_at = datetime.now().isoformat(timespec="seconds"); session.add(refund)
        session.flush()
        ids = session.exec(select(AdvanceRefundAllocation.receipt_id).where(
            AdvanceRefundAllocation.refund_id == refund.id)).all()
        for receipt in session.exec(select(PartyReceipt).where(PartyReceipt.id.in_(ids or [refund.receipt_id]))):
            _sync_party_receipt_unallocated(session, receipt)
        mark_voucher_deleted(session, source_type="CUSTOMER_ADVANCE_REFUND", source_id=int(refund.id))
        log_audit(session, entity_type="CUSTOMER_ADVANCE_REFUND", entity_id=int(refund.id), action="DELETE", note=f"Deleted customer advance return #{refund.id}", details={"party_id": party_id, "receipt_id": refund.receipt_id, "amount": refund.amount})
        session.commit(); session.refresh(refund)
        return CustomerAdvanceRefundOut(**refund.model_dump())


@router.post("/{party_id}/receipts/{receipt_id}/apply", response_model=PartyReceiptOut)
def apply_party_receipt(party_id: int, receipt_id: int, payload: PartyReceiptApply) -> PartyReceiptOut:
    with get_session() as session:
        _sync_customer_debtor_parties(session)
        party = session.get(Party, party_id)
        if not party or party.party_group != "SUNDRY_DEBTOR":
            raise HTTPException(status_code=404, detail="Debtor party not found")

        receipt = session.get(PartyReceipt, receipt_id)
        if not receipt or int(receipt.party_id) != int(party_id) or bool(getattr(receipt, "is_deleted", False)):
            raise HTTPException(status_code=404, detail="Receipt not found")

        allocation_ts = _normalize_payment_ts(payload.payment_date)
        assert_financial_year_unlocked(session, allocation_ts, context="Customer advance allocation")
        customer_name = _party_customer_name(session, party)

        open_bills = {
            int(bill.id): bill
            for bill in session.exec(
                select(Bill)
                .where(Bill.is_deleted == False)  # noqa: E712
                .where(_bill_matches_party_expr(party, customer_name))
            ).all()
        }
        _sync_bill_payment_states(session, list(open_bills.values()))

        by_bill: dict[int, float] = {}
        for adj in payload.adjustments:
            amount = _round2(adj.amount)
            if amount <= 0:
                continue
            bill_id = int(adj.bill_id)
            by_bill[bill_id] = _round2(by_bill.get(bill_id, 0.0) + amount)
        if not by_bill:
            raise HTTPException(status_code=400, detail="Add at least one bill adjustment")

        _sync_party_receipt_unallocated(session, receipt)
        available = _round2(_as_float(receipt.unallocated_amount))
        adjustment_total = _round2(sum(by_bill.values()))
        if adjustment_total > available + 0.0001:
            raise HTTPException(status_code=400, detail="Adjusted amount exceeds available advance")

        normalized_adjustments: List[tuple[Bill, float]] = []
        for bill_id, amount in by_bill.items():
            bill = open_bills.get(int(bill_id))
            if not bill:
                raise HTTPException(status_code=400, detail=f"Bill {bill_id} does not belong to this customer")
            outstanding = _round2(
                max(
                    0.0,
                    _as_float(bill.total_amount)
                    - _as_float(bill.paid_amount)
                    - _as_float(getattr(bill, "writeoff_amount", 0.0)),
                )
            )
            if amount > outstanding + 0.0001:
                raise HTTPException(status_code=400, detail=f"Adjustment for bill {bill_id} exceeds outstanding amount")
            normalized_adjustments.append((bill, amount))

        remaining_cash, remaining_online = _receipt_remaining_channels(session, receipt)
        is_credit_receipt = str(receipt.mode or "").lower() == "credit"
        allocation_note = _normalize_text(payload.note)
        for bill, amount in normalized_adjustments:
            if is_credit_receipt:
                cash_share, online_share, credit_share = 0.0, 0.0, amount
            else:
                cash_share, online_share = _allocate_receipt_channels(amount, remaining_cash, remaining_online)
                credit_share = 0.0
            if _round2(cash_share + online_share + credit_share) != _round2(amount):
                raise HTTPException(status_code=400, detail="Receipt advance balance is not available for this allocation")
            remaining_cash = _round2(remaining_cash - cash_share)
            remaining_online = _round2(remaining_online - online_share)
            payment_mode = "credit" if credit_share > 0 else "split" if cash_share > 0 and online_share > 0 else "cash" if cash_share > 0 else "online"
            bill_payment = BillPayment(
                bill_id=bill.id,
                received_at=allocation_ts,
                mode=payment_mode,
                cash_amount=cash_share,
                online_amount=online_share,
                credit_amount=credit_share,
                writeoff_amount=0.0,
                note=f"party receipt #{receipt.id} advance allocation{f': {allocation_note}' if allocation_note else ''}",
                is_writeoff=False,
                is_deleted=False,
                deleted_at=None,
            )
            session.add(bill_payment)
            session.flush()

            session.add(
                ReceiptBillAdjustment(
                    receipt_id=receipt.id,
                    bill_id=bill.id,
                    bill_payment_id=bill_payment.id,
                    adjusted_amount=amount,
                    created_at=allocation_ts,
                )
            )
            _recalculate_bill_payment_state(session, bill)
            session.add(bill)

        _sync_party_receipt_unallocated(session, receipt)
        log_audit(
            session,
            entity_type="PARTY_RECEIPT",
            entity_id=int(receipt.id),
            action="APPLY",
            note=f"Applied customer advance receipt #{receipt.id}",
            details={
                "party_id": party.id,
                "applied_amount": adjustment_total,
                "bill_ids": [int(bill.id) for bill, _amount in normalized_adjustments],
                "note": allocation_note,
            },
        )
        session.commit()
        session.refresh(receipt)
        return _party_receipt_out(session, receipt)


@router.patch("/{party_id}/receipts/{receipt_id}", response_model=PartyReceiptOut)
def update_party_receipt(party_id: int, receipt_id: int, payload: PartyReceiptUpdate) -> PartyReceiptOut:
    require_min_role("MANAGER", context="Customer receipt edit")
    with get_session() as session:
        _sync_customer_debtor_parties(session)
        party = session.get(Party, party_id)
        if not party or party.party_group != "SUNDRY_DEBTOR":
            raise HTTPException(status_code=404, detail="Debtor party not found")

        receipt = session.get(PartyReceipt, receipt_id)
        if not receipt or int(receipt.party_id) != int(party_id):
            raise HTTPException(status_code=404, detail="Receipt not found")
        if bool(getattr(receipt, "is_deleted", False)):
            raise HTTPException(status_code=400, detail="Deleted receipt cannot be edited. Recover it first.")
        if receipt.sales_return_id:
            raise HTTPException(status_code=400, detail="Manage this credit from Sales Return History")
        if getattr(receipt, "exchange_id", None):
            raise HTTPException(status_code=400, detail="Exchange credit must be edited from Exchange History")

        cash, online, total_amount = _validate_receipt_mode(payload.mode, payload.cash_amount, payload.online_amount)
        receipt_ts = _normalize_payment_ts(payload.payment_date) if payload.payment_date else str(receipt.received_at or datetime.now().isoformat(timespec="seconds"))
        assert_financial_year_unlocked(session, receipt_ts, context="Customer receipt edit")

        active_adjustments = sorted(
            _active_receipt_adjustments(session, int(receipt.id)),
            key=lambda row: (str(row.created_at or ""), int(row.id or 0)),
        )
        affected_bill_ids = {int(row.bill_id) for row in active_adjustments}
        if payload.adjustments is not None:
            for adjustment in active_adjustments:
                assert_financial_year_unlocked(session, adjustment.created_at, context="Customer receipt allocation edit")
                if adjustment.bill_payment_id is not None:
                    payment = session.get(BillPayment, int(adjustment.bill_payment_id))
                    if payment:
                        assert_financial_year_unlocked(session, payment.received_at, context="Customer receipt allocation edit")
                        payment.is_deleted = True
                        payment.deleted_at = datetime.now().isoformat(timespec="seconds")
                        session.add(payment)
                        mark_voucher_deleted(session, source_type="BILL_PAYMENT", source_id=int(payment.id))
                session.delete(adjustment)
            session.flush()
            for bill_id in affected_bill_ids:
                bill = session.get(Bill, bill_id)
                if bill:
                    _recalculate_bill_payment_state(session, bill)
                    session.add(bill)

            customer_name = _party_customer_name(session, party)
            customer_bills = {int(b.id): b for b in session.exec(select(Bill).where(Bill.is_deleted == False).where(_bill_matches_party_expr(party, customer_name))).all()}  # noqa: E712
            by_bill: dict[int, float] = {}
            for item in payload.adjustments:
                amount = _round2(item.amount)
                if amount <= 0:
                    continue
                by_bill[int(item.bill_id)] = _round2(by_bill.get(int(item.bill_id), 0) + amount)
            adjusted_total = _round2(sum(by_bill.values()))
            if adjusted_total > total_amount + 0.0001:
                raise HTTPException(status_code=400, detail="Applied bill amount cannot exceed receipt total")
            remaining_cash, remaining_online = cash, online
            active_adjustments = []
            for bill_id, amount in by_bill.items():
                bill = customer_bills.get(bill_id)
                if not bill:
                    raise HTTPException(status_code=400, detail=f"Bill {bill_id} does not belong to this customer")
                outstanding = _round2(max(0, _as_float(bill.total_amount) - _as_float(bill.paid_amount) - _as_float(getattr(bill, "writeoff_amount", 0))))
                if amount > outstanding + 0.0001:
                    raise HTTPException(status_code=400, detail=f"Adjustment for bill {bill_id} exceeds outstanding amount of {outstanding:.2f}")
                cash_share, online_share = _allocate_receipt_channels(amount, remaining_cash, remaining_online)
                remaining_cash = _round2(remaining_cash - cash_share); remaining_online = _round2(remaining_online - online_share)
                payment = BillPayment(bill_id=bill_id, received_at=receipt_ts, mode="split" if cash_share and online_share else "cash" if cash_share else "online", cash_amount=cash_share, online_amount=online_share, writeoff_amount=0, note=f"party receipt #{receipt.id}", is_writeoff=False, is_deleted=False)
                session.add(payment); session.flush()
                adjustment = ReceiptBillAdjustment(receipt_id=int(receipt.id), bill_id=bill_id, bill_payment_id=int(payment.id), adjusted_amount=amount, created_at=receipt_ts)
                session.add(adjustment); active_adjustments.append(adjustment); affected_bill_ids.add(bill_id)
                _recalculate_bill_payment_state(session, bill); session.add(bill)
        else:
            adjusted_total = _round2(sum(_as_float(row.adjusted_amount) for row in active_adjustments))
        if total_amount + 0.0001 < adjusted_total:
            raise HTTPException(status_code=400, detail="Receipt total cannot be less than applied bill amount")

        receipt.received_at = receipt_ts
        receipt.mode = str(payload.mode).strip().lower()
        receipt.cash_amount = cash
        receipt.online_amount = online
        receipt.total_amount = total_amount
        refunded_total = refunded_amount(session, receipt.id)
        if adjusted_total + refunded_total > total_amount + 0.0001:
            raise HTTPException(status_code=400, detail="Receipt total cannot be less than its bill allocations and returned advance")
        receipt.unallocated_amount = _round2(max(0.0, total_amount - adjusted_total - refunded_total))
        receipt.note = _normalize_text(payload.note)
        session.add(receipt)

        remaining_cash = cash
        remaining_online = online
        for adjustment in active_adjustments:
            amount = _round2(_as_float(adjustment.adjusted_amount))
            if amount <= 0:
                continue
            if adjustment.bill_payment_id is None:
                continue
            payment = session.get(BillPayment, int(adjustment.bill_payment_id))
            if not payment or bool(getattr(payment, "is_deleted", False)):
                continue
            cash_share, online_share = _allocate_receipt_channels(amount, remaining_cash, remaining_online)
            if _round2(cash_share + online_share) != amount:
                raise HTTPException(status_code=400, detail="Receipt payment channels cannot cover existing bill adjustments")
            remaining_cash = _round2(remaining_cash - cash_share)
            remaining_online = _round2(remaining_online - online_share)
            payment.cash_amount = cash_share
            payment.online_amount = online_share
            payment.mode = "split" if cash_share > 0 and online_share > 0 else "cash" if cash_share > 0 else "online"
            session.add(payment)
            mark_voucher_deleted(session, source_type="BILL_PAYMENT", source_id=int(payment.id))
            affected_bill_ids.add(int(adjustment.bill_id))

        for bill_id in affected_bill_ids:
            bill = session.get(Bill, int(bill_id))
            if bill:
                _recalculate_bill_payment_state(session, bill)
                session.add(bill)

        post_party_receipt_voucher(
            session,
            int(receipt.id),
            party,
            receipt.received_at,
            float(receipt.total_amount or 0),
            float(receipt.cash_amount or 0),
            float(receipt.online_amount or 0),
            receipt.note,
        )
        log_audit(
            session,
            entity_type="PARTY_RECEIPT",
            entity_id=int(receipt.id),
            action="UPDATE",
            note=f"Updated customer receipt #{receipt.id}",
            details={
                "party_id": party.id,
                "total_amount": receipt.total_amount,
                "unallocated_amount": receipt.unallocated_amount,
                "affected_bill_ids": sorted(affected_bill_ids),
            },
        )
        session.commit()
        session.refresh(receipt)
        return _party_receipt_out(session, receipt)


@router.post("/{party_id}/receipts/{receipt_id}/recover", response_model=PartyReceiptOut)
def recover_party_receipt(party_id: int, receipt_id: int) -> PartyReceiptOut:
    require_min_role("MANAGER", context="Customer receipt recover")
    with get_session() as session:
        _sync_customer_debtor_parties(session)
        party = session.get(Party, party_id)
        if not party or party.party_group != "SUNDRY_DEBTOR":
            raise HTTPException(status_code=404, detail="Debtor party not found")

        receipt = session.get(PartyReceipt, receipt_id)
        if not receipt or int(receipt.party_id) != int(party_id):
            raise HTTPException(status_code=404, detail="Receipt not found")
        if receipt.mode == "credit":
            raise HTTPException(status_code=400, detail="Manage credit through the original return or exchange")
        if not bool(getattr(receipt, "is_deleted", False)):
            return _party_receipt_out(session, receipt)

        assert_financial_year_unlocked(session, receipt.received_at, context="Customer receipt recover")
        adjustments = session.exec(
            select(ReceiptBillAdjustment).where(ReceiptBillAdjustment.receipt_id == receipt.id)
        ).all()

        for adjustment in adjustments:
            if adjustment.bill_payment_id is None:
                continue
            payment = session.get(BillPayment, int(adjustment.bill_payment_id))
            bill = session.get(Bill, int(adjustment.bill_id))
            if not payment or not bill:
                raise HTTPException(status_code=400, detail=f"Cannot recover receipt because bill/payment for bill {adjustment.bill_id} is missing")
            if bool(getattr(bill, "is_deleted", False)):
                raise HTTPException(status_code=400, detail=f"Cannot recover receipt because bill {bill.id} is deleted")
            other_total = _round2(
                sum(
                    _as_float(row.cash_amount) + _as_float(row.online_amount) + _as_float(getattr(row, "writeoff_amount", 0.0))
                    for row in session.exec(
                        select(BillPayment).where(
                            BillPayment.bill_id == bill.id,
                            BillPayment.is_deleted == False,  # noqa: E712
                        )
                    ).all()
                    if int(getattr(row, "id", 0) or 0) != int(payment.id)
                )
            )
            proposed = _round2(_as_float(payment.cash_amount) + _as_float(payment.online_amount) + _as_float(getattr(payment, "writeoff_amount", 0.0)))
            if other_total + proposed > _round2(_as_float(bill.total_amount)) + 0.0001:
                raise HTTPException(status_code=400, detail=f"Recovering receipt would overpay bill {bill.id}")

        receipt.is_deleted = False
        receipt.deleted_at = None
        session.add(receipt)
        affected_bill_ids = set()
        for adjustment in adjustments:
            affected_bill_ids.add(int(adjustment.bill_id))
            if adjustment.bill_payment_id is None:
                continue
            payment = session.get(BillPayment, int(adjustment.bill_payment_id))
            if payment:
                payment.is_deleted = False
                payment.deleted_at = None
                session.add(payment)
                mark_voucher_deleted(session, source_type="BILL_PAYMENT", source_id=int(payment.id))

        for bill_id in affected_bill_ids:
            bill = session.get(Bill, int(bill_id))
            if bill:
                _recalculate_bill_payment_state(session, bill)
                session.add(bill)
        _sync_party_receipt_unallocated(session, receipt)
        post_party_receipt_voucher(
            session,
            int(receipt.id),
            party,
            receipt.received_at,
            float(receipt.total_amount or 0),
            float(receipt.cash_amount or 0),
            float(receipt.online_amount or 0),
            receipt.note,
        )
        log_audit(
            session,
            entity_type="PARTY_RECEIPT",
            entity_id=int(receipt.id),
            action="RECOVER",
            note=f"Recovered customer receipt #{receipt.id}",
            details={"party_id": party.id, "affected_bill_ids": sorted(affected_bill_ids)},
        )
        session.commit()
        session.refresh(receipt)
        return _party_receipt_out(session, receipt)


@router.delete("/{party_id}/receipts/{receipt_id}", response_model=PartyReceiptOut)
def delete_party_receipt(party_id: int, receipt_id: int) -> PartyReceiptOut:
    require_min_role("MANAGER", context="Customer receipt delete")
    with get_session() as session:
        _sync_customer_debtor_parties(session)
        party = session.get(Party, party_id)
        if not party or party.party_group != "SUNDRY_DEBTOR":
            raise HTTPException(status_code=404, detail="Debtor party not found")

        receipt = session.get(PartyReceipt, receipt_id)
        if not receipt or int(receipt.party_id) != int(party_id):
            raise HTTPException(status_code=404, detail="Receipt not found")
        if bool(getattr(receipt, "is_deleted", False)):
            return _party_receipt_out(session, receipt)
        if receipt.sales_return_id:
            raise HTTPException(status_code=400, detail="Manage this credit from Sales Return History")
        if getattr(receipt, "exchange_id", None):
            raise HTTPException(status_code=400, detail="Exchange credit cannot be deleted here; edit the exchange settlement instead")
        if refunded_amount(session, receipt.id) > 0:  # noqa: E712
            raise HTTPException(status_code=409, detail="Delete the advance return before deleting this receipt")

        assert_financial_year_unlocked(session, receipt.received_at, context="Customer receipt delete")
        deleted_at = datetime.now().isoformat(timespec="seconds")
        receipt.is_deleted = True
        receipt.deleted_at = deleted_at
        session.add(receipt)

        affected_bill_ids = set()
        adjustments = session.exec(
            select(ReceiptBillAdjustment).where(ReceiptBillAdjustment.receipt_id == receipt.id)
        ).all()
        for adjustment in adjustments:
            affected_bill_ids.add(int(adjustment.bill_id))
            if adjustment.bill_payment_id is None:
                continue
            payment = session.get(BillPayment, int(adjustment.bill_payment_id))
            if payment and not bool(getattr(payment, "is_deleted", False)):
                payment.is_deleted = True
                payment.deleted_at = deleted_at
                session.add(payment)
            mark_voucher_deleted(session, source_type="BILL_PAYMENT", source_id=int(adjustment.bill_payment_id))

        for bill_id in affected_bill_ids:
            bill = session.get(Bill, int(bill_id))
            if not bill:
                continue
            _recalculate_bill_payment_state(session, bill)
            session.add(bill)

        mark_voucher_deleted(session, source_type="PARTY_RECEIPT", source_id=int(receipt.id))
        log_audit(
            session,
            entity_type="PARTY_RECEIPT",
            entity_id=int(receipt.id),
            action="DELETE",
            note=f"Deleted customer receipt #{receipt.id}",
            details={"party_id": party.id, "total_amount": receipt.total_amount, "affected_bill_ids": sorted(affected_bill_ids)},
        )
        session.commit()
        session.refresh(receipt)
        return _party_receipt_out(session, receipt)
