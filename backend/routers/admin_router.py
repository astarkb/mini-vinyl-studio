from __future__ import annotations

import json
import shutil
import struct
from pathlib import Path
from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from ..auth import require_admin
from ..config import (
    BUILDS_DIR,
    FACTORY_DIR,
    FLIPPER_DATA_DIR,
    MAX_AUDIO_UPLOAD_BYTES,
    MAX_ROM_UPLOAD_BYTES,
    OVERRIDES_DIR,
    PRINTABLES_OUT_DIR,
    USERS_DATA_DIR,
    find_factory_rom_path,
    find_flipper_fap_path,
    find_flipper_nfc_fap_path,
    save_upload_limited,
)
from ..database import get_db
from ..models import Project, User
from ..services.audio_service import download_youtube_audio, encode_to_tritan_and_preview, probe_audio_duration
from ..services.factory_catalog import (
    FACTORY_OVERRIDE_SONGS,
    FACTORY_VERSION_KEYS,
    FACTORY_VERSION_LABELS_FR,
    find_override_source_path,
    get_all_factory_overrides_summary,
    get_factory_override_info,
    get_factory_rom_stats,
    get_factory_song_overrides_summary,
    get_uncensored_not_like_us_info,
    invalidate_factory_rom_cache,
    parse_project_factory_overrides,
)
from ..services.flash_builder import compute_memory_summary
from .projects_router import compute_project_counts, project_full_dto

router = APIRouter(prefix="/api", tags=["admin"])


class UserAdminUpdateBody(BaseModel):
    role: str | None = None
    can_flash_flipper: bool | None = None


class UncensoredYoutubeBody(BaseModel):
    url: str = Field(..., min_length=8)
    start_s: float = 0.0
    duration_s: float = 24.048
    bitrate_kbps: int = 36


class UncensoredEncodeBody(BaseModel):
    start_s: float = Field(0.0, ge=0.0)
    end_s: float = Field(..., gt=0.0)
    bitrate_kbps: int = 36
    auto_normalize: bool = True
    gain_db: float = 0.0


@router.get("/admin/users")
def admin_list_users(db: Session = Depends(get_db), _admin: User = Depends(require_admin)):
    users = db.query(User).order_by(User.created_at.asc()).all()
    return {
        "users": [
            {
                "id": u.id,
                "username": u.username,
                "email": u.email,
                "role": u.role,
                "can_flash_flipper": bool(u.role == "admin" or u.can_flash_flipper),
                "project_count": len(u.projects),
                "created_at": u.created_at.isoformat() if u.created_at else None,
            }
            for u in users
        ]
    }


@router.patch("/admin/users/{user_id}")
def admin_update_user(
    user_id: int,
    body: UserAdminUpdateBody,
    db: Session = Depends(get_db),
    admin: User = Depends(require_admin),
):
    u = db.get(User, user_id)
    if u is None:
        raise HTTPException(status_code=404, detail="Utilisateur introuvable")
    if body.role in ("user", "admin"):
        if u.id == admin.id and body.role != "admin":
            admin_count = db.query(User).filter(User.role == "admin").count()
            if admin_count <= 1:
                raise HTTPException(status_code=400, detail="Impossible de retirer le dernier administrateur")
        u.role = body.role
        if body.role == "admin":
            u.can_flash_flipper = True
    if body.can_flash_flipper is not None and u.role != "admin":
        u.can_flash_flipper = body.can_flash_flipper
    db.commit()
    db.refresh(u)
    return {
        "user": {
            "id": u.id,
            "username": u.username,
            "email": u.email,
            "role": u.role,
            "can_flash_flipper": bool(u.role == "admin" or u.can_flash_flipper),
        }
    }


@router.delete("/admin/users/{user_id}")
def admin_delete_user(user_id: int, db: Session = Depends(get_db), admin: User = Depends(require_admin)):
    if user_id == admin.id:
        raise HTTPException(status_code=400, detail="Cannot delete your own account")
    u = db.get(User, user_id)
    if u is None:
        raise HTTPException(status_code=404, detail="User not found")
    project_ids = [p.id for p in u.projects]
    build_ids = [b.id for p in u.projects for b in p.builds]
    db.delete(u)
    db.commit()
    shutil.rmtree(USERS_DATA_DIR / f"u{user_id}", ignore_errors=True)
    for bid in build_ids:
        shutil.rmtree(BUILDS_DIR / f"build_{bid}", ignore_errors=True)
    for pid in project_ids:
        for pdf_f in PRINTABLES_OUT_DIR.glob(f"project_{pid}_*.pdf"):
            pdf_f.unlink(missing_ok=True)
    return {"ok": True}


@router.get("/admin/projects")
def admin_list_projects(db: Session = Depends(get_db), _admin: User = Depends(require_admin)):
    projs = db.query(Project).order_by(Project.updated_at.desc()).all()
    out = []
    for p in projs:
        counts = compute_project_counts(p)
        mem = compute_memory_summary(p)
        latest_build = p.builds[0] if p.builds else None
        active_ov = parse_project_factory_overrides(
            getattr(p, "factory_overrides_json", "{}"),
            legacy_nlu_flag=bool(p.use_uncensored_not_like_us),
        )
        out.append(
            {
                "id": p.id,
                "name": p.name,
                "owner_id": p.user_id,
                "owner_username": p.user.username if p.user else "",
                "owner_email": p.user.email if p.user else "",
                "chip_size_mb": p.chip_size_mb,
                "use_uncensored_not_like_us": p.use_uncensored_not_like_us,
                "factory_overrides": {str(k): v for k, v in active_ov.items()},
                "status": p.status,
                "notes": p.notes,
                "custom_song_count": len(p.custom_songs),
                "touches_memory_chip": counts["touches_memory_chip"],
                "total_prints": counts["total_prints"],
                "memory_percent": mem["percent_used"],
                "latest_build": (
                    {
                        "id": latest_build.id,
                        "chip_size_mb": latest_build.chip_size_mb,
                        "patch_size_bytes": latest_build.patch_size_bytes,
                        "patch_sectors": latest_build.patch_sectors,
                        "patch_md5": latest_build.patch_md5,
                        "rom_md5": latest_build.rom_md5,
                        "is_flashed": latest_build.is_flashed,
                        "created_at": latest_build.created_at.isoformat() if latest_build.created_at else None,
                    }
                    if latest_build
                    else None
                ),
                "updated_at": p.updated_at.isoformat() if p.updated_at else None,
            }
        )
    return {"projects": out}


@router.get("/admin/projects/{project_id}")
def admin_get_project(project_id: int, db: Session = Depends(get_db), _admin: User = Depends(require_admin)):
    proj = db.get(Project, project_id)
    if proj is None:
        raise HTTPException(status_code=404, detail="Project not found")
    return {"project": project_full_dto(db, proj)}


def _validate_override_target(song_num: int, variant: str) -> dict:
    cfg = FACTORY_OVERRIDE_SONGS.get(song_num)
    if not cfg:
        raise HTTPException(status_code=404, detail=f"Chanson #{song_num} non éligible aux versions alternatives")
    if variant not in FACTORY_VERSION_KEYS:
        raise HTTPException(status_code=400, detail="Variante invalide (censored | clean_radio | uncensored)")
    if variant == cfg["factory_version"]:
        raise HTTPException(status_code=400, detail="Cette variante correspond déjà à la version d'origine de la ROM")
    return cfg


def _clear_old_override_sources(song_num: int, variant: str) -> None:
    OVERRIDES_DIR.mkdir(parents=True, exist_ok=True)
    for f in OVERRIDES_DIR.glob(f"song_{song_num:02d}_{variant}_source.*"):
        f.unlink(missing_ok=True)
    if song_num == 18 and variant == "uncensored":
        for f in OVERRIDES_DIR.glob("song_18_source.*"):
            f.unlink(missing_ok=True)


def _read_override_meta(song_num: int, variant: str) -> dict:
    p = OVERRIDES_DIR / f"song_{song_num:02d}_{variant}.json"
    if p.is_file():
        try:
            return json.loads(p.read_text(encoding="utf-8"))
        except Exception:
            pass
    return {}


def _write_override_meta(song_num: int, variant: str, meta: dict) -> None:
    OVERRIDES_DIR.mkdir(parents=True, exist_ok=True)
    (OVERRIDES_DIR / f"song_{song_num:02d}_{variant}.json").write_text(
        json.dumps(meta, ensure_ascii=False), encoding="utf-8"
    )


def _encode_override_master(
    song_num: int,
    variant: str,
    raw_p: Path,
    start_s: float,
    end_s: float,
    bitrate_kbps: int = 36,
    auto_normalize: bool = True,
    gain_db: float = 0.0,
) -> dict:
    cfg = FACTORY_OVERRIDE_SONGS[song_num]
    rom_stats = get_factory_rom_stats()
    tracks = rom_stats.get("tracks", {})
    ti = song_num + 1
    slot_bytes = tracks[ti]["size_bytes"] if ti in tracks else cfg["stock_slot_bytes"]

    trd_p = OVERRIDES_DIR / f"song_{song_num:02d}_{variant}.trd"
    mp3_p = OVERRIDES_DIR / f"song_{song_num:02d}_{variant}.mp3"
    br = bitrate_kbps if bitrate_kbps in (24, 34, 36, 48) else 36
    res = encode_to_tritan_and_preview(
        source_path=raw_p,
        trd_out_path=trd_p,
        preview_mp3_path=mp3_p,
        start_s=start_s,
        end_s=end_s,
        bitrate_kbps=br,
        mode_byte=0xA8,
        auto_normalize=auto_normalize,
        gain_db=gain_db,
    )
    # Auto-step down from 36 -> 34 kbps if slightly above stock slot so it fits IN-PLACE on 8 MB!
    if br == 36 and slot_bytes < res["trd_size_bytes"] <= slot_bytes + 16000:
        res = encode_to_tritan_and_preview(
            source_path=raw_p,
            trd_out_path=trd_p,
            preview_mp3_path=mp3_p,
            start_s=start_s,
            end_s=end_s,
            bitrate_kbps=34,
            mode_byte=0xA8,
            auto_normalize=auto_normalize,
            gain_db=gain_db,
        )
    return res


@router.get("/admin/overrides")
def admin_list_overrides(_admin: User = Depends(require_admin)):
    return {"overrides": get_all_factory_overrides_summary()}


@router.get("/admin/overrides/{song_num}/{variant}/source-audio")
def admin_stream_override_source(song_num: int, variant: str, _admin: User = Depends(require_admin)):
    _validate_override_target(song_num, variant)
    src = find_override_source_path(song_num, variant)
    if src is None:
        raise HTTPException(status_code=404, detail="Aucune piste source importée pour cette variante")
    return FileResponse(src)


@router.post("/admin/overrides/{song_num}/{variant}/source-upload")
async def admin_upload_override_source(
    song_num: int,
    variant: str,
    file: UploadFile = File(...),
    _admin: User = Depends(require_admin),
):
    cfg = _validate_override_target(song_num, variant)
    _clear_old_override_sources(song_num, variant)
    ext = Path(file.filename or "audio.mp3").suffix.lower()
    if ext not in (".mp3", ".wav", ".flac", ".m4a", ".ogg", ".opus", ".webm"):
        ext = ".mp3"
    raw_p = OVERRIDES_DIR / f"song_{song_num:02d}_{variant}_source{ext}"
    try:
        save_upload_limited(file.file, raw_p, MAX_AUDIO_UPLOAD_BYTES)
    except OverflowError as exc:
        raise HTTPException(status_code=413, detail=str(exc))
    total_dur = probe_audio_duration(raw_p)
    if total_dur <= 0.5:
        raw_p.unlink(missing_ok=True)
        raise HTTPException(status_code=400, detail="Invalid or unreadable audio file")
    meta = _read_override_meta(song_num, variant)
    meta.update(
        {
            "source_duration_s": round(total_dur, 3),
            "source_label": file.filename or f"{cfg['title']} ({FACTORY_VERSION_LABELS_FR[variant]})",
            "trim_start_s": float(meta.get("trim_start_s", 0.0)),
            "trim_end_s": round(min(cfg["factory_duration_s"], total_dur), 3)
            if not meta.get("trim_end_s")
            else min(float(meta["trim_end_s"]), round(total_dur, 3)),
        }
    )
    _write_override_meta(song_num, variant, meta)
    return {
        "ok": True,
        "override": get_factory_override_info(song_num, variant),
        "song": get_factory_song_overrides_summary(song_num),
        "overrides": get_all_factory_overrides_summary(),
    }


@router.post("/admin/overrides/{song_num}/{variant}/source-youtube")
def admin_youtube_override_source(
    song_num: int,
    variant: str,
    body: UncensoredYoutubeBody,
    _admin: User = Depends(require_admin),
):
    cfg = _validate_override_target(song_num, variant)
    tmp_dir = OVERRIDES_DIR / f"yt_tmp_{song_num:02d}_{variant}"
    shutil.rmtree(tmp_dir, ignore_errors=True)
    try:
        dl = download_youtube_audio(body.url.strip(), tmp_dir)
        _clear_old_override_sources(song_num, variant)
        ext = dl["audio_path"].suffix.lower() or ".mp3"
        dst = OVERRIDES_DIR / f"song_{song_num:02d}_{variant}_source{ext}"
        shutil.move(str(dl["audio_path"]), str(dst))
        total_dur = float(dl["duration_s"])
        meta = _read_override_meta(song_num, variant)
        meta.update(
            {
                "source_duration_s": round(total_dur, 3),
                "source_label": f"{dl['artist']} - {dl['title']}",
                "trim_start_s": 0.0,
                "trim_end_s": round(min(cfg["factory_duration_s"], total_dur), 3),
            }
        )
        _write_override_meta(song_num, variant, meta)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)
    return {
        "ok": True,
        "override": get_factory_override_info(song_num, variant),
        "song": get_factory_song_overrides_summary(song_num),
        "overrides": get_all_factory_overrides_summary(),
    }


@router.post("/admin/overrides/{song_num}/{variant}/encode")
def admin_encode_override(
    song_num: int,
    variant: str,
    body: UncensoredEncodeBody,
    _admin: User = Depends(require_admin),
):
    _validate_override_target(song_num, variant)
    raw_p = find_override_source_path(song_num, variant)
    if raw_p is None:
        raise HTTPException(status_code=400, detail="Importez d'abord la source audio (fichier ou YouTube).")
    total_dur = probe_audio_duration(raw_p)
    start_s = max(0.0, min(body.start_s, max(0.0, total_dur - 1.0)))
    end_s = max(start_s + 1.0, min(body.end_s, total_dur))
    res = _encode_override_master(
        song_num=song_num,
        variant=variant,
        raw_p=raw_p,
        start_s=start_s,
        end_s=end_s,
        bitrate_kbps=body.bitrate_kbps,
        auto_normalize=body.auto_normalize,
        gain_db=body.gain_db,
    )
    meta = _read_override_meta(song_num, variant)
    meta.update(
        {
            "duration_s": res["duration_s"],
            "source_duration_s": round(total_dur, 3),
            "trim_start_s": round(start_s, 3),
            "trim_end_s": round(end_s, 3),
            "stats": res["stats"],
        }
    )
    _write_override_meta(song_num, variant, meta)
    return {
        "ok": True,
        "override": get_factory_override_info(song_num, variant),
        "song": get_factory_song_overrides_summary(song_num),
        "overrides": get_all_factory_overrides_summary(),
    }


@router.delete("/admin/overrides/{song_num}/{variant}")
def admin_delete_override(song_num: int, variant: str, _admin: User = Depends(require_admin)):
    _validate_override_target(song_num, variant)
    _clear_old_override_sources(song_num, variant)
    for ext in (".trd", ".mp3", ".json"):
        (OVERRIDES_DIR / f"song_{song_num:02d}_{variant}{ext}").unlink(missing_ok=True)
    return {
        "ok": True,
        "overrides": get_all_factory_overrides_summary(),
    }


def _system_status_payload() -> dict:
    rom_p = find_factory_rom_path()
    fap_p = find_flipper_fap_path()
    writer_p = find_flipper_nfc_fap_path("song_writer")
    reader_p = find_flipper_nfc_fap_path("disc_reader")
    return {
        "factory_rom": {
            "available": rom_p is not None,
            "filename": rom_p.name if rom_p else None,
            "size_bytes": rom_p.stat().st_size if rom_p and rom_p.is_file() else 0,
        },
        "flipper_fap": {"available": fap_p is not None, "filename": fap_p.name if fap_p else None},
        "flipper_nfc_apps": {
            "song_writer": {"available": writer_p is not None, "filename": writer_p.name if writer_p else None},
            "disc_reader": {"available": reader_p is not None, "filename": reader_p.name if reader_p else None},
        },
        "not_like_us_uncensored": get_uncensored_not_like_us_info(),
        "factory_overrides": get_all_factory_overrides_summary(),
        "tools": {
            "ffmpeg": shutil.which("ffmpeg") is not None,
            "lame": shutil.which("lame") is not None,
            "yt_dlp": shutil.which("yt-dlp") is not None,
        },
    }


@router.get("/admin/system-status")
def admin_system_status(_admin: User = Depends(require_admin)):
    return _system_status_payload()


@router.get("/admin/system/download-rom")
def admin_download_factory_rom(_admin: User = Depends(require_admin)):
    rom_p = find_factory_rom_path()
    if rom_p is None or not rom_p.is_file():
        raise HTTPException(status_code=404, detail="No stock 8 MB chip backup uploaded yet")
    return FileResponse(
        rom_p,
        media_type="application/octet-stream",
        filename="u2_dump_original.bin",
        headers={"Cache-Control": "no-store"},
    )


@router.post("/admin/system/upload-rom")
async def admin_upload_factory_rom(file: UploadFile = File(...), _admin: User = Depends(require_admin)):
    FACTORY_DIR.mkdir(parents=True, exist_ok=True)
    tmp_p = FACTORY_DIR / "u2_dump_original.bin.tmp"
    try:
        size = save_upload_limited(file.file, tmp_p, MAX_ROM_UPLOAD_BYTES)
        if size != 8 * 1024 * 1024:
            tmp_p.unlink(missing_ok=True)
            raise HTTPException(
                status_code=400,
                detail=f"Expected an 8 MB (8,388,608 bytes) stock SPI dump, got {size:,} bytes",
            )
        with open(tmp_p, "rb") as f:
            hdr = f.read(0x20)
        track_cnt = struct.unpack_from("<H", hdr, 0x12)[0]
        if track_cnt != 47:
            tmp_p.unlink(missing_ok=True)
            raise HTTPException(
                status_code=400,
                detail=f"Invalid stock SPI dump header (expected 47 tracks at 0x12, found {track_cnt})",
            )
        tmp_p.replace(FACTORY_DIR / "u2_dump_original.bin")
        invalidate_factory_rom_cache()
    except OverflowError as exc:
        tmp_p.unlink(missing_ok=True)
        raise HTTPException(status_code=413, detail=str(exc))
    return {"ok": True, "system": _system_status_payload()}


@router.post("/admin/system/upload-fap")
async def admin_upload_flipper_fap(file: UploadFile = File(...), _admin: User = Depends(require_admin)):
    FLIPPER_DATA_DIR.mkdir(parents=True, exist_ok=True)
    tmp_p = FLIPPER_DATA_DIR / "u2_spi_patcher.fap.tmp"
    try:
        size = save_upload_limited(file.file, tmp_p, 2 * 1024 * 1024)
        if size < 64:
            tmp_p.unlink(missing_ok=True)
            raise HTTPException(status_code=400, detail="Invalid Flipper .fap file (too small)")
        tmp_p.replace(FLIPPER_DATA_DIR / "u2_spi_patcher.fap")
    except OverflowError as exc:
        tmp_p.unlink(missing_ok=True)
        raise HTTPException(status_code=413, detail=str(exc))
    return {"ok": True, "system": _system_status_payload()}
