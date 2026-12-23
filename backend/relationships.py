"""SQLite guards for new and legacy databases, including historical orphan rows."""
LINKS = (
    ("billitem", "bill_id", "bill"),
    ("billitem", "item_id", "item"),
    ("billpayment", "bill_id", "bill"),
    ("stockmovement", "item_id", "item"),
    ("purchaseitem", "purchase_id", "purchase"),
    ("purchasereturnitem", "purchase_return_id", "purchasereturn"),
    ("returnitem", "return_id", "return"),
    ("returnitem", "item_id", "item"),
    ("voucherentry", "voucher_id", "voucher"),
    ("voucherentry", "ledger_id", "ledger"),
    ("partyreceipt", "party_id", "party"),
    ("advancerefundallocation", "refund_id", "customeradvancerefund"),
    ("advancerefundallocation", "receipt_id", "partyreceipt"),
    ("customeradvancerefund", "receipt_id", "partyreceipt"),
    ("customeradvancerefund", "party_id", "party"),
    ("receiptbilladjustment", "receipt_id", "partyreceipt"),
    ("receiptbilladjustment", "bill_id", "bill"),
    ("billitemallocation", "bill_id", "bill"),
    ("billitemallocation", "item_id", "item"),
    ("purchasepayment", "purchase_id", "purchase"),
    ("bill", "customer_id", "customer"),
    ("bill", "party_id", "party"),
    ("purchase", "party_id", "party"),
    ("purchasereturn", "purchase_id", "purchase"),
)


def install_relationship_guards(connection):
    # Do not rewrite old transactions or block edits to unrelated fields.
    for child, column, parent in LINKS:
        key = f"guard_{child}_{column}"
        # Unallocated supplier payments have no purchase yet.
        exempt = f'AND NEW."{column}" != 0' if child in {"purchasepayment", "purchasereturn"} else ""
        for suffix, event, changed in (
            ("insert", "INSERT", ""),
            ("update", f'UPDATE OF "{column}"', f'AND OLD."{column}" IS NOT NEW."{column}"'),
        ):
            connection.exec_driver_sql(f"""
                CREATE TRIGGER IF NOT EXISTS {key}_{suffix} BEFORE {event} ON "{child}"
                WHEN NEW."{column}" IS NOT NULL {exempt} {changed}
                  AND NOT EXISTS (SELECT 1 FROM "{parent}" WHERE id = NEW."{column}")
                BEGIN SELECT RAISE(ABORT, 'Missing parent for {child}.{column}'); END
            """)
        for suffix, event, changed in (
            ("delete", "DELETE", ""),
            ("rekey", "UPDATE OF id", "AND NEW.id IS NOT OLD.id"),
        ):
            connection.exec_driver_sql(f"""
                CREATE TRIGGER IF NOT EXISTS {key}_{suffix} BEFORE {event} ON "{parent}"
                WHEN EXISTS (SELECT 1 FROM "{child}" WHERE "{column}" = OLD.id) {changed}
                BEGIN SELECT RAISE(ABORT, 'Referenced by {child}.{column}'); END
            """)
