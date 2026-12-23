"""Local Windows update summary."""
import argparse
from datetime import datetime
import os
from pathlib import Path

from backend.db_health import check_database
from backend.db_path import resolve_db_file

STAGES = {
    "setup": "Initial setup failed",
    "health": "Update stopped during database preflight",
    "python": "Python dependencies failed",
    "install": "Frontend dependencies failed",
    "build": "Frontend build failed",
    "database": "Database backup or optimization failed",
    "complete": "Update completed",
}


def summary(stage, health):
    lines = [
        STAGES[stage],
        "Local time " + datetime.now().astimezone().isoformat(timespec="seconds"),
    ]
    if health:
        lines.extend([
            "Database check " + health["status"],
            f"Completed {health['checks']} checks, skipped {health['skipped']}",
        ])
        lines.extend(f"{label} - {count}" for label, count in health["issues"].items())
    else:
        lines.append("Database check did not run")
    return "\n".join(lines)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("stage", choices=STAGES)
    stage = parser.parse_args().stage
    health = None if stage == "setup" else check_database(resolve_db_file())
    body = summary(stage, health)
    print(body)
    folder = Path(os.environ.get("LOCALAPPDATA") or Path.home()) / "MedicalInventory" / "UpdateReports"
    try:
        folder.mkdir(parents=True, exist_ok=True)
        report = folder / datetime.now().strftime("update-%Y%m%d-%H%M%S-%f.txt")
        report.write_text(body, encoding="utf-8")
        print("Local report saved to", report)
    except OSError:
        print("Could not save the local report. You can copy the summary above.")


if __name__ == "__main__":
    main()
