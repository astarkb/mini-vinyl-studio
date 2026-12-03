from __future__ import annotations

import os
import secrets
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent
WEB_DIR = BACKEND_DIR.parent

DATA_DIR = Path(os.environ.get("DATA_DIR", str(WEB_DIR / "data"))).resolve()
FACTORY_DIR = DATA_DIR / "factory"
DECODED_FACTORY_DIR = FACTORY_DIR / "decoded"
FACTORY_COVERS_DIR = FACTORY_DIR / "covers"
OVERRIDES_DIR = FACTORY_DIR / "overrides"
USERS_DATA_DIR = DATA_DIR / "users"
BUILDS_DIR = DATA_DIR / "builds"
PRINTABLES_OUT_DIR = DATA_DIR / "printables"
FLIPPER_DATA_DIR = DATA_DIR / "flipper"

SONG_LIST_CSV = BACKEND_DIR / "core" / "song_list.csv"
FRONTEND_DIST_DIR = WEB_DIR / "frontend" / "dist"

COOKIE_NAME = "mbv_session"
COOKIE_MAX_AGE = 60 * 60 * 24 * 30  # 30 days
COOKIE_SECURE = os.environ.get("COOKIE_SECURE", "0").lower() in ("1", "true", "yes")
ALLOW_REGISTRATION = os.environ.get("ALLOW_REGISTRATION", "1").lower() not in ("0", "false", "no")

MAX_UPLOAD_MB = max(5, int(os.environ.get("MAX_UPLOAD_MB", "100") or "100"))
MAX_AUDIO_UPLOAD_BYTES = MAX_UPLOAD_MB * 1024 * 1024
MAX_IMAGE_UPLOAD_BYTES = 20 * 1024 * 1024
MAX_ROM_UPLOAD_BYTES = 20 * 1024 * 1024


def ensure_data_dirs() -> None:
    for d in (
        DATA_DIR,
        FACTORY_DIR,
        DECODED_FACTORY_DIR,
        FACTORY_COVERS_DIR,
        OVERRIDES_DIR,
        USERS_DATA_DIR,
        BUILDS_DIR,
        PRINTABLES_OUT_DIR,
        FLIPPER_DATA_DIR,
    ):
        d.mkdir(parents=True, exist_ok=True)


def get_secret_key() -> str:
    env_secret = os.environ.get("SECRET_KEY", "").strip()
    if env_secret:
        return env_secret
    ensure_data_dirs()
    key_file = DATA_DIR / ".secret_key"
    if key_file.exists():
        return key_file.read_text(encoding="utf-8").strip()
    generated = secrets.token_urlsafe(48)
    key_file.write_text(generated, encoding="utf-8")
    try:
        os.chmod(key_file, 0o600)
    except OSError:
        pass
    return generated


def find_factory_rom_path() -> Path | None:
    candidates = [
        FACTORY_DIR / "u2_dump_original.bin",
        FACTORY_DIR / "u2_dump_ORIGINAL_BACKUP.bin",
    ]
    for c in candidates:
        if c.is_file():
            return c
    return None


def find_decoded_factory_dirs() -> list[Path]:
    return [DECODED_FACTORY_DIR]


def find_flipper_fap_path() -> Path | None:
    candidates = [
        FLIPPER_DATA_DIR / "u2_spi_patcher.fap",
        BACKEND_DIR / "core" / "u2_spi_patcher.fap",
    ]
    for c in candidates:
        if c.is_file():
            return c
    return None


def find_flipper_nfc_fap_path(app_kind: str) -> Path | None:
    fname_map = {
        "song_writer": "mini_brands_song_writer.fap",
        "disc_reader": "mini_brands_vinyl.fap",
    }
    fname = fname_map.get(app_kind)
    if not fname:
        return None
    for c in (FLIPPER_DATA_DIR / fname, BACKEND_DIR / "core" / fname):
        if c.is_file():
            return c
    return None


def safe_rel_path(path: Path) -> str:
    return str(path.resolve().relative_to(DATA_DIR.resolve()))


def resolve_data_path(rel_path: str | None) -> Path | None:
    if not rel_path:
        return None
    base = DATA_DIR.resolve()
    p = (base / rel_path).resolve()
    if not p.is_relative_to(base):
        raise ValueError("Invalid path outside DATA_DIR")
    return p


def save_upload_limited(file_obj, dst_path: Path, max_bytes: int) -> int:
    """Stream an uploaded file to disk while enforcing a strict byte limit."""
    dst_path.parent.mkdir(parents=True, exist_ok=True)
    total = 0
    try:
        with open(dst_path, "wb") as f:
            while True:
                chunk = file_obj.read(65536)
                if not chunk:
                    break
                total += len(chunk)
                if total > max_bytes:
                    raise OverflowError(f"File exceeds maximum allowed size ({max_bytes // (1024 * 1024)} MB)")
                f.write(chunk)
    except Exception:
        dst_path.unlink(missing_ok=True)
        raise
    return total
