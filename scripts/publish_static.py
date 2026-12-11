"""Export the dashboard's data as static JSON and upload the static site by FTP.

The static site (../static_site: index.html, style.css, app.js) reads
data/*.json, which this script writes from the local API:

  1. If the API isn't already running on 127.0.0.1:8000, start the backend
     (backend/.venv) and wait for its first TSETMC and IEE collection cycle,
     so the export holds the latest trades. It is stopped again at the end.
  2. Save every API response the pages need into static_site/data/.
  3. Upload index.html, style.css, app.js and data/ to the cPanel host over
     FTP (FTPS when the host supports it), as set in publish_static.ini.

Usage (from the repo root, or via scripts/publish_static.bat):
  backend\\.venv\\Scripts\\python.exe scripts\\publish_static.py            export + upload
  backend\\.venv\\Scripts\\python.exe scripts\\publish_static.py --no-upload  export only (test locally)

Uses only the standard library.
"""

from __future__ import annotations

import argparse
import configparser
import ftplib
import json
import logging
import os
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BACKEND = ROOT / "backend"
SITE = ROOT / "static_site"
DATA = SITE / "data"
CONFIG = Path(__file__).with_name("publish_static.ini")
LOG = Path(__file__).with_name("publish_static.log")
API = "http://127.0.0.1:8000"
SERIES = ("all", "weekly", "monthly")
SITE_FILES = ("index.html", "style.css", "app.js")
BOOK_LEVELS = (1, 2, 3, 4)

log = logging.getLogger("publish_static")


# --------------------------------------------------------------------- API


def get(path: str, timeout: float = 120) -> object:
    with urllib.request.urlopen(API + path, timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8"))


def api_up() -> bool:
    try:
        get("/api/health/live", timeout=3)
        return True
    except (urllib.error.URLError, OSError, ValueError):
        return False


def start_backend() -> subprocess.Popen:
    python = BACKEND / ".venv" / "Scripts" / "python.exe"
    if not python.exists():
        python = BACKEND / ".venv" / "bin" / "python"
    if not python.exists():
        raise SystemExit(f"Backend venv not found at {BACKEND / '.venv'} - run scripts/dev_backend.ps1 once first.")
    log.info("Starting the backend API ...")
    flags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
    return subprocess.Popen(
        [str(python), "-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", "8000"],
        cwd=BACKEND,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        creationflags=flags,
    )


def wait_for_collection(started: datetime, timeout: float = 150) -> None:
    """Wait until both collectors have finished a successful cycle since `started`."""
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            sources = get("/api/health/sources", timeout=10)
            fresh = {
                s["source_id"]
                for s in sources
                if s.get("last_success_at")
                and datetime.fromisoformat(s["last_success_at"].replace("Z", "+00:00")) >= started
            }
            if {"tsetmc", "iee_new"} <= fresh:
                log.info("Both sources collected.")
                return
        except (urllib.error.URLError, OSError, ValueError, KeyError):
            pass
        time.sleep(5)
    log.warning("Not every source finished a cycle within %ss (VPN off?); exporting what is stored.", timeout)


# ------------------------------------------------------------------ export


def live_board(quotes: list[dict]) -> dict:
    """The TSETMC overview and order book, as the market page shows them."""
    by_symbol = {q["source_symbol"]: q for q in quotes}
    overview = (by_symbol.get("TSETMC_FREE_POWER_OVERVIEW") or {}).get("raw") or None

    def side(name: str) -> list[dict]:
        rows = []
        for level in BOOK_LEVELS:
            q = by_symbol.get(f"TSETMC_FREE_{name}_L{level}")
            if q and q.get("last_price") is not None:
                raw = q.get("raw") or {}
                rows.append(
                    {
                        "level": level,
                        "title": raw.get("title") or q["source_symbol"],
                        "price": q["last_price"],
                        "volume": q.get("volume"),
                        "orders": q.get("transaction_count"),
                    }
                )
        return rows

    return {"overview": overview, "demand": side("DEMAND"), "supply": side("SUPPLY")}


def export() -> None:
    DATA.mkdir(parents=True, exist_ok=True)
    files: dict[str, object] = {
        "board": get("/api/market/board"),
        "history": get("/api/history/free-power?start=2024-01-01&contract_type=all"),
        "status": get("/api/health/data-status"),
        "live": live_board(get("/api/market/quotes")),  # type: ignore[arg-type]
    }
    for s in SERIES:
        files[f"overview_{s}"] = get(f"/api/analytics/overview?series={s}&window_days=90")
        files[f"anomalies_{s}"] = get(f"/api/analytics/anomalies?series={s}&window_days=180")
        files[f"forecast_{s}"] = get(f"/api/analytics/forecast?series={s}")
        files[f"patterns_{s}"] = get(f"/api/analytics/patterns?series={s}")
        files[f"recs_{s}"] = get(f"/api/analytics/recommendations?series={s}")

    board = files["board"]
    files["meta"] = {
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z"),
        "last_day": board.get("day"),  # type: ignore[union-attr]
        "last_jalali": board.get("jalali"),  # type: ignore[union-attr]
    }
    for name, body in files.items():
        (DATA / f"{name}.json").write_text(json.dumps(body, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    log.info("Exported %d data files to %s (last trading day %s).", len(files), DATA, files["meta"]["last_jalali"])  # type: ignore[index]


# ------------------------------------------------------------------ upload


def load_config() -> configparser.SectionProxy:
    if not CONFIG.exists():
        raise SystemExit(
            f"{CONFIG.name} not found: copy publish_static.example.ini to {CONFIG.name} next to it and fill in the FTP account."
        )
    cfg = configparser.ConfigParser()
    cfg.read(CONFIG, encoding="utf-8")
    ftp = cfg["ftp"]
    for key in ("host", "user", "password", "remote_dir"):
        if not ftp.get(key, "").strip():
            raise SystemExit(f"{CONFIG.name}: [ftp] {key} is empty.")
    return ftp


def connect(ftp_cfg: configparser.SectionProxy) -> ftplib.FTP:
    host, port = ftp_cfg["host"].strip(), ftp_cfg.getint("port", 21)
    tls = ftp_cfg.getboolean("use_tls", True)
    ftp: ftplib.FTP = ftplib.FTP_TLS(timeout=60) if tls else ftplib.FTP(timeout=60)
    ftp.connect(host, port)
    ftp.login(ftp_cfg["user"].strip(), ftp_cfg["password"])
    if tls:
        ftp.prot_p()  # type: ignore[attr-defined]  # encrypt file transfers too
    ftp.set_pasv(True)
    return ftp


def cd_make(ftp: ftplib.FTP, path: str) -> None:
    """cd into path (relative to the FTP account's home), creating folders as needed."""
    for part in [p for p in path.replace("\\", "/").split("/") if p]:
        try:
            ftp.cwd(part)
        except ftplib.error_perm:
            ftp.mkd(part)
            ftp.cwd(part)


def put(ftp: ftplib.FTP, local: Path, name: str) -> None:
    """Upload under a temporary name, then rename, so visitors never read half a file."""
    tmp = name + ".uploading"
    with local.open("rb") as f:
        ftp.storbinary(f"STOR {tmp}", f)
    try:
        ftp.delete(name)
    except ftplib.error_perm:
        pass
    ftp.rename(tmp, name)


def upload() -> None:
    cfg = load_config()
    remote = cfg["remote_dir"].strip()
    log.info("Uploading to %s:%s ...", cfg["host"].strip(), remote)
    ftp = connect(cfg)
    try:
        cd_make(ftp, remote)
        base = ftp.pwd()
        for name in SITE_FILES:
            put(ftp, SITE / name, name)
        cd_make(ftp, "data")
        data_files = sorted(DATA.glob("*.json"), key=lambda p: p.name == "meta.json")  # meta.json last
        for path in data_files:
            put(ftp, path, path.name)
        ftp.cwd(base)
        log.info("Uploaded %d site files and %d data files.", len(SITE_FILES), len(data_files))
    finally:
        try:
            ftp.quit()
        except (ftplib.Error, OSError):
            ftp.close()


# -------------------------------------------------------------------- main


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--no-upload", action="store_true", help="only export the data into static_site/data")
    parser.add_argument("--no-wait", action="store_true", help="don't wait for a fresh collection cycle when starting the backend")
    args = parser.parse_args()

    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)s %(message)s",
        handlers=[logging.StreamHandler(sys.stdout), logging.FileHandler(LOG, encoding="utf-8")],
    )
    socket.setdefaulttimeout(120)

    proc = None
    try:
        if not api_up():
            started = datetime.now(timezone.utc)
            proc = start_backend()
            for _ in range(90):
                if api_up():
                    break
                if proc.poll() is not None:
                    raise SystemExit("The backend exited while starting; run scripts/dev_backend.ps1 to see why.")
                time.sleep(1)
            else:
                raise SystemExit("The backend did not answer within 90 s.")
            if not args.no_wait:
                wait_for_collection(started)
        else:
            log.info("Using the backend that is already running.")
        export()
        if not args.no_upload:
            upload()
        log.info("Done.")
        return 0
    except SystemExit as e:
        log.error("%s", e)
        return 1
    except Exception:  # noqa: BLE001 - log everything when run from Task Scheduler
        log.exception("Publishing failed")
        return 1
    finally:
        if proc is not None:
            proc.terminate()
            try:
                proc.wait(timeout=20)
            except subprocess.TimeoutExpired:
                proc.kill()


if __name__ == "__main__":
    sys.exit(main())
