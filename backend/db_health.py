"""Local diagnostics. This module never imports the app or runs migrations."""
import sqlite3
from contextlib import closing
from datetime import datetime

from backend.relationships import LINKS

# A matching amount and date are reasons to review, never proof of a duplicate.
PAIR_SQL = """
SELECT o.id, a.id, b.id, c.id, o.party_id, o.amount, substr(c.created_at,1,10) FROM loanopening o
JOIN loanadjustment a ON a.loan_book='OPENING' AND a.loan_entry_id=o.id
JOIN cashbookentry c ON c.id=a.cashbook_entry_id
JOIN bankbookentry b ON b.party_id=o.party_id AND b.entry_type='LOAN'
WHERE o.is_deleted=0 AND a.is_deleted=0 AND a.adjustment_type='MONEY'
AND a.settlement_book='CASH' AND a.bankbook_entry_id IS NULL
AND c.entry_type='LOAN_REPAYMENT' AND c.party_id=o.party_id AND a.party_id=o.party_id
AND o.note IN ('Historical loan balance before recorded return','Historical loan balance before first recorded return')
AND o.amount>0 AND o.amount=c.amount AND b.amount=c.amount AND a.amount=c.amount
AND substr(c.created_at,1,10)=substr(b.created_at,1,10)
AND substr(a.adjusted_at,1,10)=substr(c.created_at,1,10)
AND NOT EXISTS (SELECT 1 FROM loanadjustment x WHERE x.is_deleted=0 AND x.id<>a.id
 AND ((x.loan_book='BANK' AND x.loan_entry_id=b.id)
 OR (x.loan_book='OPENING' AND x.loan_entry_id=o.id)
 OR (x.loan_book='CASH' AND x.loan_entry_id=c.id)
 OR x.cashbook_entry_id=c.id OR x.bankbook_entry_id=b.id))
"""

def check_database(path):
    report = dict(checked_at=datetime.now().isoformat(timespec="seconds"), checks=0, issues={}, skipped=0)
    if not path.is_file():
        return dict(report, status="missing")
    try:
        with closing(sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True, timeout=2)) as db:
            db.execute("PRAGMA query_only=ON")
            db.execute("BEGIN")
            if db.execute("PRAGMA quick_check(1)").fetchone() != ("ok",):
                return dict(report, status="damaged")
            report['checks'] += 1

            def count(label, sql):
                try:
                    n = db.execute("SELECT COUNT(*) FROM (" + sql + ")").fetchone()[0]
                except sqlite3.OperationalError as exc:
                    if not str(exc).startswith(("no such table", "no such column")):
                        raise
                    report['skipped'] += 1
                    return
                report['checks'] += 1
                if n:
                    report['issues'][label] = n

            count("Foreign key violations", "SELECT * FROM pragma_foreign_key_check")
            for child, column, parent in LINKS:
                exempt = f'AND c."{column}" != 0' if child in {"purchasepayment", "purchasereturn"} else ""
                count(f"Missing links in {child}.{column}", f"""
                    SELECT 1 FROM "{child}" c LEFT JOIN "{parent}" p ON p.id=c."{column}"
                    WHERE c."{column}" IS NOT NULL AND p.id IS NULL {exempt}
                """)
            count("Negative stock", "SELECT 1 FROM item WHERE stock < 0")
            count("Invalid receipt balances", """SELECT 1 FROM partyreceipt WHERE is_deleted=0
                AND (unallocated_amount < -0.005 OR unallocated_amount > total_amount + 0.005)""")
            count("Unbalanced vouchers", """SELECT voucher_id FROM voucherentry GROUP BY voucher_id
                HAVING abs(sum(CASE WHEN entry_type='DR' THEN amount ELSE -amount END)) >= 0.005""")
            count("Possible duplicate opening loans to review in Loans & Advances", PAIR_SQL)
    except (sqlite3.Error, OSError):
        return dict(report, status="unavailable")
    return dict(report, status="review" if report['issues'] or report['skipped'] else "ok")


if __name__ == "__main__":
    from backend.db_path import resolve_db_file

    result = check_database(resolve_db_file())
    print("Local database check (read-only):", result["status"])
    print("Completed:", result["checks"], "Skipped:", result["skipped"])
    for category, count in result["issues"].items():
        print(category, count)
    if result["status"] in ("damaged", "unavailable"):
        print("Cannot verify the database. Close other instances and contact support if the check still fails.")
        raise SystemExit(2)
    if result["status"] == "missing":
        print("No database file found. No file was created.")
    if result["status"] == "review":
        print("Review findings in Settings. No automatic corrections were made.")
        raise SystemExit(1)
