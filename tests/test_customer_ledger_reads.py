from unittest.mock import patch

from sqlmodel import Session, SQLModel, create_engine

from backend.models import Bill, Party, PartyReceipt
from backend.routers import parties


def test_ledger_reuses_directory_and_preserves_balance_inputs():
    engine = create_engine("sqlite://")
    SQLModel.metadata.create_all(engine)
    with Session(engine) as session:
        session.add(Party(id=1, name="Test", party_group="SUNDRY_DEBTOR"))
        session.add(Bill(party_id=1, payment_mode="credit", subtotal=120, total_amount=120))
        session.add(PartyReceipt(party_id=1, mode="cash", cash_amount=438,
                                 total_amount=438, unallocated_amount=438))
        session.commit()

    with patch.object(parties, "get_session", lambda: Session(engine)), patch.object(
        parties, "_sync_customer_debtor_parties", wraps=parties._sync_customer_debtor_parties
    ) as sync:
        party, = parties.customer_ledger_directory()
        bills = parties.debtor_ledger(party.id, directory_loaded=True)
        receipts = parties.list_party_receipts(party.id, "all", directory_loaded=True)
        assert parties.debtor_returns(party.id, directory_loaded=True) == []
        sync.assert_called_once()
        assert [bill.outstanding_amount for bill in bills] == [120]
        assert [row.unallocated_amount for row in receipts] == [438]
        assert parties.debtor_ledger(party.id) == bills
        assert sync.call_count == 2


def test_balance_without_history_on_legacy_database():
    from sqlalchemy import event, text
    from backend.models import BillPayment

    engine = create_engine("sqlite://")
    SQLModel.metadata.create_all(engine)
    with Session(engine) as session:
        session.add(Party(id=1, name="Legacy", party_group="SUNDRY_DEBTOR",
                          opening_balance=10, opening_balance_type="CR"))
        session.add(Party(id=2, name="Other", party_group="SUNDRY_DEBTOR"))
        session.add_all(Bill(id=i, party_id=1, payment_mode="credit", subtotal=1,
                             total_amount=1) for i in range(1, 402))
        session.add(BillPayment(bill_id=1, mode="cash", cash_amount=1))
        session.add(BillPayment(bill_id=2, mode="cash", cash_amount=1, is_deleted=True))
        session.add(BillPayment(bill_id=401, mode="cash", is_writeoff=True, writeoff_amount=1))
        session.add(PartyReceipt(party_id=1, mode="cash", unallocated_amount=438, total_amount=438))
        session.add(PartyReceipt(party_id=1, mode="cash", unallocated_amount=70, is_deleted=True))
        session.commit()
        session.exec(text("DROP TABLE advancerefundallocation"))
        session.exec(text("ALTER TABLE partyreceipt DROP COLUMN sales_return_id"))
        session.commit()

    statements = []
    event.listen(engine, "before_cursor_execute", lambda conn, cursor, sql, *args: statements.append(sql))
    with patch.object(parties, "get_session", lambda: Session(engine)):
        assert parties.debtor_closing_balance(1)["closing_balance"] == -49
        assert len(statements) <= 9
        assert parties.debtor_closing_balance(2)["closing_balance"] == 0
        assert all(sql.startswith(("BEGIN", "SELECT")) for sql in statements)
        assert sum(row.outstanding_amount for row in parties.debtor_ledger(1, True)) == 399
