"""Prepare changed files and supervise both local Windows services."""
from hashlib import sha256
from http.client import HTTPConnection, HTTPException
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import time
import webbrowser

from backend.db_path import BASE_DIR, resolve_db_file

FRONT = BASE_DIR / "frontend"
STATE = BASE_DIR / ".venv" / "client-start.json"
VITE = FRONT / "node_modules/vite/bin/vite.js"


def fingerprint(paths):
    digest = sha256()
    for path in sorted(paths):
        if path.is_file() and "__pycache__" not in path.parts:
            digest.update(str(path).encode())
            digest.update(sha256(path.read_bytes()).digest())
    return digest.hexdigest()


def versions(db):
    deps = fingerprint([FRONT / "package.json", FRONT / "package-lock.json", FRONT / ".npmrc"])
    ui = fingerprint([*FRONT.glob("*.ts"), *FRONT.glob("tsconfig*.json"),
                      FRONT / "index.html", *FRONT.glob(".env*"),
                      *(p for folder in ("src", "public") for p in (FRONT / folder).rglob("*"))])
    python = fingerprint([BASE_DIR / "requirements.txt", Path(sys.executable)])
    server = fingerprint((BASE_DIR / "backend").rglob("*.py"))
    return dict(python=python, deps=deps, ui=deps + ui, server=server + python + str(db))


def built_assets():
    return fingerprint((FRONT / "dist").rglob("*"))


def prepare():
    db = resolve_db_file()
    if not db.is_file() or not db.stat().st_size:
        raise RuntimeError(f"Existing database missing or empty at {db}. Check the database location.")
    try:
        previous = json.loads(STATE.read_text())
        if not isinstance(previous, dict):
            previous = {}
    except (OSError, ValueError):
        previous = {}
    current = versions(db)
    npm = shutil.which("npm.cmd" if os.name == "nt" else "npm")
    if not npm or not shutil.which("node"):
        raise RuntimeError("Install Node.js with npm before starting the client.")
    # A failed update must not leave a valid marker for a half-installed build.
    STATE.unlink(missing_ok=True)
    if previous.get("python") != current["python"]:
        subprocess.run([sys.executable, "-m", "pip", "install", "--disable-pip-version-check",
                        "-r", "requirements.txt"], check=True)
    install = previous.get("deps") != current["deps"] or not VITE.is_file()
    if install:
        subprocess.run([npm, "ci", "--prefer-offline", "--no-audit", "--no-fund"], cwd=FRONT, check=True)
    if (install or previous.get("ui") != current["ui"]
            or not (FRONT / "dist/index.html").is_file() or previous.get("assets") != built_assets()):
        subprocess.run([npm, "run", "build"], cwd=FRONT, check=True)
    current["assets"] = built_assets()
    if previous.get("server") != current["server"]:
        from backend.db_health import check_database
        report = check_database(db)
        if report["status"] not in ("ok", "review"):
            raise RuntimeError(f"Database preflight failed ({report['status']}). Run check_database_windows.bat.")
        from scripts.optimize_client_db import main as backup_and_optimize
        backup_and_optimize()
    return current


def ready(port):
    connection = HTTPConnection("127.0.0.1", port, timeout=1)
    try:
        connection.request("GET", "/")
        response = connection.getresponse()
        return response.status == 200 and (port == 4173 or b"Medical Inventory System" in response.read())
    except (OSError, HTTPException):
        return False
    finally:
        connection.close()


def main():
    os.chdir(BASE_DIR)
    for port in (8000, 4173):
        with socket.socket() as probe:
            if probe.connect_ex(("127.0.0.1", port)) == 0:
                raise RuntimeError(f"Port {port} is already in use. Close the running app before restarting.")
    started = time.monotonic()
    print("Checking local application files. Keep this window open during updates.")
    # Pin the checked file for the backend even when a custom path was supplied.
    os.environ["MEDICAL_SHOP_DB_PATH"] = str(resolve_db_file())
    os.environ["MEDICAL_CLIENT_START"] = "1"
    current = prepare()
    print(f"Preparation finished in {time.monotonic()-started:.1f}s. Starting services...")
    services = []
    try:
        services.append(subprocess.Popen([sys.executable, "-m", "uvicorn", "backend.main:app",
                                          "--host", "127.0.0.1", "--port", "8000"]))
        services.append(subprocess.Popen(["node", str(VITE), "preview", "--host", "127.0.0.1",
                                          "--port", "4173", "--strictPort"], cwd=FRONT))
        deadline = time.monotonic() + 180
        while not (ready(8000) and ready(4173)):
            if any(service.poll() is not None for service in services):
                raise RuntimeError("A service failed to start. Check the error above.")
            if time.monotonic() > deadline:
                raise RuntimeError("Startup exceeded three minutes. Check the server output above.")
            time.sleep(0.3)
        temp = STATE.with_suffix(".tmp")
        temp.write_text(json.dumps(current))
        temp.replace(STATE)
        print(f"Ready in {time.monotonic()-started:.1f}s. Keep this window open. Press Ctrl+C to stop.")
        webbrowser.open("http://127.0.0.1:4173")
        while all(service.poll() is None for service in services):
            time.sleep(1)
        raise RuntimeError("A service stopped unexpectedly. Check the messages above.")
    finally:
        for service in reversed(services):
            if service.poll() is None:
                service.terminate()
            service.wait()


if __name__ == "__main__":
    try:
        with STATE.with_suffix(".lock").open("a+b") as lock:
            if os.name == "nt":
                import msvcrt
                lock.seek(0)
                try:
                    msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
                except OSError:
                    sys.exit("Medical Inventory is already starting or running.")
            main()
    except KeyboardInterrupt:
        pass
    except (RuntimeError, OSError, subprocess.CalledProcessError) as error:
        sys.exit(f"Client startup failed. {error}")
