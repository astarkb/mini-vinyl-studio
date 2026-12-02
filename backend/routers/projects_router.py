from __future__ import annotations

import hashlib
import io
import json
import shutil
import zipfile
from pathlib import Path
from fastapi import APIRouter, Depends, File, HTTPException, Query, Response, UploadFile
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from ..auth import get_current_user, require_flipper_permission
from ..config import (
    BUILDS_DIR,
    MAX_AUDIO_UPLOAD_BYTES,
    MAX_IMAGE_UPLOAD_BYTES,
    PRINTABLES_OUT_DIR,
    USERS_DATA_DIR,
    find_flipper_fap_path,
    resolve_data_path,
    safe_rel_path,
    save_upload_limited,
)
from ..database import get_db
from ..models import Build, CustomSong, FactoryAsset, Project, User, UserLibrarySong
from ..services.audio_service import (
    crop_image_to_square,
    download_youtube_audio,
    encode_to_tritan_and_preview,
    estimate_trd_bytes,
    extract_embedded_cover,
    inspect_youtube_playlist,
    is_pure_playlist_url,
    probe_audio_duration,
    probe_audio_tags,
)
from ..services.factory_catalog import (
    FACTORY_OVERRIDE_SONGS,
    FACTORY_VERSION_KEYS,
    load_song_csv,
    parse_project_factory_overrides,
)
from ..services.flash_builder import build_project_rom, compute_memory_summary, generate_nfc_content
from ..services.library_service import (
    add_library_song_to_project,
    create_library_song_from_custom_song,
    sync_custom_song_artwork_to_library,
    sync_custom_song_trim_to_library,
)
from ..services.printables_service import (
    download_cover_from_url,
    extract_cover_palette,
    generate_auto_back_cover,
    generate_avery_labels_pdf_v2,
    generate_placeholder_front_cover,
    generate_sleeves_pdf_for_specs,
    render_label_preview_png,
)

router = APIRouter(prefix="/api", tags=["projects"])


def normalize_factory_selection(entry: dict) -> dict:
    """Support both legacy {checked, copies} and new {print_checked, print_copies, write_vinyl, vinyl_copies}."""
    if not isinstance(entry, dict):
        return {"print_checked": False, "print_copies": 1, "write_vinyl": False, "vinyl_copies": 1}
    print_checked = bool(entry.get("print_checked", entry.get("checked", False)))
    print_copies = max(1, int(entry.get("print_copies", entry.get("copies", 1)) or 1))
    write_vinyl = bool(entry.get("write_vinyl", False))
    vinyl_copies = max(1, int(entry.get("vinyl_copies", 1) or 1))
    return {
        "print_checked": print_checked,
        "print_copies": print_copies,
        "write_vinyl": write_vinyl,
        "vinyl_copies": vinyl_copies,
    }


def compute_project_counts(project: Project) -> dict:
    num_custom_songs = len(project.custom_songs)
    active_overrides = parse_project_factory_overrides(
        getattr(project, "factory_overrides_json", "{}"),
        legacy_nlu_flag=bool(project.use_uncensored_not_like_us),
    )
    touches_memory_chip = bool(num_custom_songs > 0 or len(active_overrides) > 0)

    try:
        fp = json.loads(project.factory_prints_json or "{}")
    except Exception:
        fp = {}

    factory_prints = 0
    factory_vinyls = 0
    for _k, raw_entry in fp.items():
        norm = normalize_factory_selection(raw_entry)
        if norm["print_checked"]:
            factory_prints += norm["print_copies"]
        if norm["write_vinyl"]:
            factory_vinyls += norm["vinyl_copies"]

    custom_prints = 0
    custom_vinyls = 0
    for cs in project.custom_songs:
        if cs.print_checked:
            custom_prints += max(1, int(cs.print_copies or 1))
        if cs.write_vinyl:
            custom_vinyls += max(1, int(cs.vinyl_copies or 1))

    return {
        "touches_memory_chip": touches_memory_chip,
        "custom_songs": num_custom_songs,
        "factory_overrides": len(active_overrides),
        "factory_prints": factory_prints,
        "custom_prints": custom_prints,
        "total_prints": factory_prints + custom_prints,
        "factory_vinyls": factory_vinyls,
        "custom_vinyls": custom_vinyls,
        "total_vinyls_to_write": factory_vinyls + custom_vinyls,
    }


class ProjectCreateBody(BaseModel):
    name: str = Field("My Custom Vinyl", min_length=1, max_length=120)
    chip_size_mb: int = Field(8)


class ProjectUpdateBody(BaseModel):
    name: str | None = None
    chip_size_mb: int | None = None
    use_uncensored_not_like_us: bool | None = None
    factory_overrides: dict[str, str] | None = None
    status: str | None = None
    notes: str | None = None
    factory_prints: dict | None = None
    avery_start_cell: int | None = None
    avery_spares: int | None = None


class YoutubeAddBody(BaseModel):
    url: str = Field(..., min_length=8)


class CustomSongUpdateBody(BaseModel):
    artist: str | None = None
    title: str | None = None
    album: str | None = None
    trim_start_s: float | None = None
    trim_end_s: float | None = None
    bitrate_kbps: int | None = None
    auto_normalize: bool | None = None
    gain_db: float | None = None
    write_vinyl: bool | None = None
    vinyl_copies: int | None = None
    print_checked: bool | None = None
    print_copies: int | None = None
    auto_back: bool | None = None
    label_mode: str | None = None
    label_preset_slug: str | None = None
    label_config: dict | None = None
    save_trim_to_library: bool | None = None
    clear_library_trim: bool | None = None


class ReorderBody(BaseModel):
    song_ids: list[int]


class FetchCoverBody(BaseModel):
    url: str
    side: str = "front"


class BuildRequestBody(BaseModel):
    baseline_type: str | None = None  # factory_8mb | blank_chip | previous_build
    baseline_build_id: int | None = None


def _get_project_checked(db: Session, project_id: int, user: User) -> Project:
    proj = db.get(Project, project_id)
    if proj is None:
        raise HTTPException(status_code=404, detail="Projet introuvable")
    if proj.user_id != user.id and user.role != "admin":
        raise HTTPException(status_code=403, detail="Accès refusé à ce projet")
    return proj


def _custom_song_dto(cs: CustomSong) -> dict:
    snum = 46 + cs.position
    dur_trim = max(1.0, (cs.trim_end_s or 20.0) - (cs.trim_start_s or 0.0))
    est_bytes = cs.trd_size_bytes if (cs.trd_size_bytes and not cs.encode_dirty) else estimate_trd_bytes(dur_trim, cs.bitrate_kbps or 36)
    try:
        lcfg = json.loads(cs.label_config_json or "{}")
    except Exception:
        lcfg = {}
    try:
        stats = json.loads(cs.encode_stats_json) if cs.encode_stats_json else None
    except Exception:
        stats = None
    front_p = resolve_data_path(cs.front_cover_path) if cs.front_cover_path else None
    back_p = resolve_data_path(cs.back_cover_path) if cs.back_cover_path else None
    prev_p = resolve_data_path(cs.preview_mp3_path) if cs.preview_mp3_path else None
    ls = cs.library_song
    lib_has_trim = bool(
        ls
        and ls.has_saved_trim
        and ls.saved_trim_start_s is not None
        and ls.saved_trim_end_s is not None
        and ls.saved_trim_end_s > ls.saved_trim_start_s
    )
    return {
        "id": cs.id,
        "project_id": cs.project_id,
        "library_song_id": cs.library_song_id,
        "library_has_saved_trim": lib_has_trim,
        "library_saved_trim_start_s": (
            round(ls.saved_trim_start_s, 2) if (lib_has_trim and ls and ls.saved_trim_start_s is not None) else None
        ),
        "library_saved_trim_end_s": (
            round(ls.saved_trim_end_s, 2) if (lib_has_trim and ls and ls.saved_trim_end_s is not None) else None
        ),
        "position": cs.position,
        "song_number": snum,
        "hex": f"{snum:02X}",
        "artist": cs.artist,
        "title": cs.title,
        "album": cs.album,
        "source_type": cs.source_type,
        "source_url": cs.source_url,
        "source_duration_s": round(cs.source_duration_s, 2),
        "trim_start_s": round(cs.trim_start_s, 2),
        "trim_end_s": round(cs.trim_end_s, 2),
        "bitrate_kbps": cs.bitrate_kbps,
        "mode_byte": cs.mode_byte,
        "auto_normalize": cs.auto_normalize,
        "gain_db": round(cs.gain_db, 2),
        "trd_size_bytes": cs.trd_size_bytes,
        "effective_bytes": est_bytes,
        "encoded_duration_s": cs.encoded_duration_s,
        "encode_dirty": cs.encode_dirty,
        "has_tritan_preview": bool(prev_p and prev_p.is_file()),
        "encode_stats": stats,
        "has_front_cover": bool(front_p and front_p.is_file()),
        "has_back_cover": bool(back_p and back_p.is_file()),
        "auto_back": cs.auto_back,
        "label_mode": cs.label_mode,
        "label_preset_slug": cs.label_preset_slug,
        "label_config": lcfg,
        "write_vinyl": cs.write_vinyl,
        "vinyl_copies": cs.vinyl_copies,
        "print_checked": cs.print_checked,
        "print_copies": cs.print_copies,
        "updated_ts": int(cs.updated_at.timestamp()) if cs.updated_at else 0,
    }


def _build_dto(b: Build) -> dict:
    try:
        manifest = json.loads(b.manifest_json or "{}")
    except Exception:
        manifest = {}
    return {
        "id": b.id,
        "project_id": b.project_id,
        "chip_size_mb": b.chip_size_mb,
        "baseline_type": b.baseline_type,
        "baseline_build_id": b.baseline_build_id,
        "rom_size_bytes": b.rom_size_bytes,
        "used_bytes": b.used_bytes,
        "patch_sectors": b.patch_sectors,
        "patch_size_bytes": b.patch_size_bytes,
        "track_count": b.track_count,
        "rom_md5": b.rom_md5,
        "patch_md5": b.patch_md5,
        "is_flashed": b.is_flashed,
        "layout_mode": manifest.get("layout_mode"),
        "not_like_us_uncensored": manifest.get("not_like_us_uncensored", False),
        "tracks_custom": [t for t in manifest.get("tracks", []) if t.get("is_custom")],
        "created_at": b.created_at.isoformat() if b.created_at else None,
    }


def project_full_dto(db: Session, proj: Project) -> dict:
    counts = compute_project_counts(proj)
    memory = compute_memory_summary(proj)
    try:
        raw_fp = json.loads(proj.factory_prints_json or "{}")
    except Exception:
        raw_fp = {}
    fp = {str(k): normalize_factory_selection(v) for k, v in raw_fp.items()}
    active_ov = parse_project_factory_overrides(
        getattr(proj, "factory_overrides_json", "{}"),
        legacy_nlu_flag=bool(proj.use_uncensored_not_like_us),
    )
    return {
        "id": proj.id,
        "user_id": proj.user_id,
        "owner_username": proj.user.username if proj.user else "",
        "owner_email": proj.user.email if proj.user else "",
        "name": proj.name,
        "chip_size_mb": proj.chip_size_mb,
        "use_uncensored_not_like_us": proj.use_uncensored_not_like_us,
        "factory_overrides": {str(k): v for k, v in active_ov.items()},
        "status": proj.status,
        "notes": proj.notes,
        "factory_prints": fp,
        "avery_start_cell": proj.avery_start_cell,
        "avery_spares": proj.avery_spares,
        "last_flashed_build_id": proj.last_flashed_build_id,
        "memory": memory,
        "counts": counts,
        "custom_songs": [_custom_song_dto(cs) for cs in proj.custom_songs],
        "builds": [_build_dto(b) for b in proj.builds[:12]],
        "created_at": proj.created_at.isoformat() if proj.created_at else None,
        "updated_at": proj.updated_at.isoformat() if proj.updated_at else None,
    }


@router.get("/projects")
def list_projects(db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    projs = db.query(Project).filter(Project.user_id == user.id).order_by(Project.updated_at.desc()).all()
    if not projs:
        p = Project(user_id=user.id, name="My Custom Vinyl", chip_size_mb=8)
        db.add(p)
        db.commit()
        db.refresh(p)
        projs = [p]
    return {
        "projects": [
            {
                "id": p.id,
                "name": p.name,
                "chip_size_mb": p.chip_size_mb,
                "status": p.status,
                "custom_song_count": len(p.custom_songs),
                "updated_at": p.updated_at.isoformat() if p.updated_at else None,
            }
            for p in projs
        ]
    }


@router.post("/projects")
def create_project(body: ProjectCreateBody, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    chip = 16 if body.chip_size_mb == 16 else 8
    p = Project(user_id=user.id, name=body.name.strip(), chip_size_mb=chip)
    db.add(p)
    db.commit()
    db.refresh(p)
    return {"project": project_full_dto(db, p)}


@router.get("/projects/{project_id}")
def get_project(project_id: int, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    proj = _get_project_checked(db, project_id, user)
    return {"project": project_full_dto(db, proj)}


@router.patch("/projects/{project_id}")
def update_project(
    project_id: int,
    body: ProjectUpdateBody,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    proj = _get_project_checked(db, project_id, user)
    if body.name is not None and body.name.strip():
        proj.name = body.name.strip()[:120]
    if body.chip_size_mb in (8, 16):
        proj.chip_size_mb = body.chip_size_mb
    if body.factory_overrides is not None:
        cleaned: dict[str, str] = {}
        for k, v in body.factory_overrides.items():
            try:
                snum = int(k)
            except (TypeError, ValueError):
                continue
            cfg = FACTORY_OVERRIDE_SONGS.get(snum)
            if not cfg:
                continue
            if isinstance(v, str) and v in FACTORY_VERSION_KEYS and v != cfg["factory_version"]:
                cleaned[str(snum)] = v
        proj.factory_overrides_json = json.dumps(cleaned)
        proj.use_uncensored_not_like_us = cleaned.get("18") == "uncensored"
    elif body.use_uncensored_not_like_us is not None:
        proj.use_uncensored_not_like_us = body.use_uncensored_not_like_us
        cur_ov = parse_project_factory_overrides(getattr(proj, "factory_overrides_json", "{}"), legacy_nlu_flag=False)
        if body.use_uncensored_not_like_us:
            cur_ov[18] = "uncensored"
        else:
            cur_ov.pop(18, None)
        proj.factory_overrides_json = json.dumps({str(k): v for k, v in cur_ov.items()})
    if body.notes is not None:
        proj.notes = body.notes
    if body.factory_prints is not None:
        proj.factory_prints_json = json.dumps(body.factory_prints)
    if body.avery_start_cell is not None:
        proj.avery_start_cell = max(0, min(29, int(body.avery_start_cell)))
    if body.avery_spares is not None:
        proj.avery_spares = max(0, min(2, int(body.avery_spares)))
    if body.status is not None:
        allowed_user = ("draft", "completed")
        allowed_admin = ("draft", "flashed", "completed")
        if user.role == "admin" and body.status in allowed_admin:
            proj.status = body.status
        elif body.status in allowed_user:
            proj.status = body.status
    db.commit()
    db.refresh(proj)
    return {"project": project_full_dto(db, proj)}


@router.delete("/projects/{project_id}")
def delete_project(project_id: int, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    proj = _get_project_checked(db, project_id, user)
    proj_dir = USERS_DATA_DIR / f"u{proj.user_id}" / f"p{proj.id}"
    build_ids = [b.id for b in proj.builds]
    db.delete(proj)
    db.commit()
    shutil.rmtree(proj_dir, ignore_errors=True)
    for bid in build_ids:
        shutil.rmtree(BUILDS_DIR / f"build_{bid}", ignore_errors=True)
    for pdf_name in (f"project_{project_id}_sleeves.pdf", f"project_{project_id}_avery5160.pdf"):
        (PRINTABLES_OUT_DIR / pdf_name).unlink(missing_ok=True)
    return {"ok": True}


# ---------------------------------------------------------------------------
# Custom Songs (Upload, YouTube, Trim, Encode, Artwork)
# ---------------------------------------------------------------------------

def _parse_filename_meta(filename: str) -> tuple[str, str]:
    stem = Path(filename or "Song").stem.strip()
    if " - " in stem:
        a, t = stem.split(" - ", 1)
        return a.strip() or "Unknown Artist", t.strip() or stem
    return "Unknown Artist", stem or "Untitled"


@router.post("/projects/{project_id}/songs/upload")
async def upload_custom_song(
    project_id: int,
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    proj = _get_project_checked(db, project_id, user)
    artist, title = _parse_filename_meta(file.filename or "audio.mp3")
    pos = len(proj.custom_songs)
    cs = CustomSong(
        project_id=proj.id,
        position=pos,
        artist=artist,
        title=title,
        source_type="upload",
        source_path="",
        bitrate_kbps=36,
        mode_byte=0xA9,
        auto_normalize=True,
        gain_db=0.0,
        encode_dirty=True,
        print_checked=True,
        print_copies=1,
    )
    db.add(cs)
    db.flush()

    ext = Path(file.filename or "audio.mp3").suffix.lower()
    if ext not in (".wav", ".mp3", ".flac", ".m4a", ".ogg", ".opus", ".aac", ".webm"):
        ext = ".mp3"
    sdir = USERS_DATA_DIR / f"u{proj.user_id}" / f"p{proj.id}" / f"song_{cs.id}"
    sdir.mkdir(parents=True, exist_ok=True)
    src_path = sdir / f"source{ext}"
    try:
        save_upload_limited(file.file, src_path, MAX_AUDIO_UPLOAD_BYTES)
    except OverflowError as exc:
        shutil.rmtree(sdir, ignore_errors=True)
        db.rollback()
        raise HTTPException(status_code=413, detail=str(exc))

    dur = probe_audio_duration(src_path)
    if dur <= 0.2:
        shutil.rmtree(sdir, ignore_errors=True)
        db.rollback()
        raise HTTPException(status_code=400, detail="Invalid or unreadable audio file")

    tags = probe_audio_tags(src_path)
    if tags.get("artist") and artist == "Unknown Artist":
        cs.artist = tags["artist"][:160]
    if tags.get("title"):
        cs.title = tags["title"][:200]
    if tags.get("album"):
        cs.album = tags["album"][:160]

    embedded_cover = extract_embedded_cover(src_path, sdir / "front.png")
    if embedded_cover:
        cs.front_cover_path = safe_rel_path(embedded_cover)
        palette = extract_cover_palette(embedded_cover)
        cs.label_config_json = json.dumps({"style": "classic", **palette})

    cs.source_path = safe_rel_path(src_path)
    cs.source_duration_s = dur
    cs.trim_start_s = 0.0
    cs.trim_end_s = round(min(20.0, dur), 2)  # 20 seconds default!
    create_library_song_from_custom_song(db, cs, proj.user_id, save_trim=False, dedupe_by_url=False)
    db.commit()
    db.refresh(proj)
    return {"song": _custom_song_dto(cs), "project": project_full_dto(db, proj)}


@router.post("/projects/{project_id}/songs/youtube")
def add_youtube_song(
    project_id: int,
    body: YoutubeAddBody,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    proj = _get_project_checked(db, project_id, user)
    url = body.url.strip()

    # If user pasted a YouTube / YouTube Music album or playlist URL, return the track list so they can pick the exact song!
    if is_pure_playlist_url(url):
        try:
            pl = inspect_youtube_playlist(url)
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc))
        if pl and pl["entries"]:
            return {
                "needs_selection": True,
                "playlist_title": pl["playlist_title"],
                "entries": pl["entries"],
            }

    pos = len(proj.custom_songs)
    cs = CustomSong(
        project_id=proj.id,
        position=pos,
        artist="Téléchargement...",
        title="YouTube",
        source_type="youtube",
        source_url=url,
        source_path="",
        bitrate_kbps=36,
        mode_byte=0xA9,
        auto_normalize=True,
        gain_db=0.0,
        encode_dirty=True,
        print_checked=True,
        print_copies=1,
    )
    db.add(cs)
    db.flush()

    sdir = USERS_DATA_DIR / f"u{proj.user_id}" / f"p{proj.id}" / f"song_{cs.id}"
    try:
        res = download_youtube_audio(url, sdir)
    except Exception as exc:
        shutil.rmtree(sdir, ignore_errors=True)
        db.rollback()
        raise HTTPException(status_code=400, detail=str(exc))

    dur = res["duration_s"]
    cs.artist = res["artist"][:160]
    cs.title = res["title"][:200]
    cs.album = res["album"][:160]
    cs.source_path = safe_rel_path(res["audio_path"])
    cs.source_duration_s = dur
    cs.trim_start_s = 0.0
    cs.trim_end_s = round(min(20.0, dur), 2)
    if res["front_cover_path"]:
        cs.front_cover_path = safe_rel_path(res["front_cover_path"])
        palette = extract_cover_palette(res["front_cover_path"])
        cs.label_config_json = json.dumps({"style": "classic", **palette})

    create_library_song_from_custom_song(db, cs, proj.user_id, save_trim=False, dedupe_by_url=True)
    db.commit()
    db.refresh(proj)
    return {"song": _custom_song_dto(cs), "project": project_full_dto(db, proj)}


@router.post("/projects/{project_id}/songs/from-library/{lib_song_id}")
def add_song_from_library(
    project_id: int,
    lib_song_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    proj = _get_project_checked(db, project_id, user)
    ls = db.get(UserLibrarySong, lib_song_id)
    if ls is None:
        raise HTTPException(status_code=404, detail="Chanson introuvable dans votre bibliothèque")
    if ls.user_id != user.id and not (user.role == "admin" and ls.user_id == proj.user_id):
        raise HTTPException(status_code=403, detail="Accès refusé à cette chanson de bibliothèque")
    try:
        cs = add_library_song_to_project(db, proj, ls)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    db.commit()
    db.refresh(proj)
    db.refresh(cs)
    return {"song": _custom_song_dto(cs), "project": project_full_dto(db, proj)}


@router.patch("/projects/{project_id}/songs/{song_id}")
def update_custom_song(
    project_id: int,
    song_id: int,
    body: CustomSongUpdateBody,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    proj = _get_project_checked(db, project_id, user)
    cs = db.get(CustomSong, song_id)
    if cs is None or cs.project_id != proj.id:
        raise HTTPException(status_code=404, detail="Chanson personnalisée introuvable")

    audio_changed = False
    if body.artist is not None:
        cs.artist = body.artist.strip()[:160] or "Unknown Artist"
    if body.title is not None:
        cs.title = body.title.strip()[:200] or "Untitled"
    if body.album is not None:
        cs.album = body.album.strip()[:160]
    if body.trim_start_s is not None:
        val = max(0.0, min(float(body.trim_start_s), max(0.0, cs.source_duration_s - 0.5)))
        if abs(val - cs.trim_start_s) > 0.01:
            cs.trim_start_s = round(val, 2)
            audio_changed = True
    if body.trim_end_s is not None:
        val = max(cs.trim_start_s + 0.5, min(float(body.trim_end_s), cs.source_duration_s or 9999.0))
        if abs(val - cs.trim_end_s) > 0.01:
            cs.trim_end_s = round(val, 2)
            audio_changed = True
    if body.bitrate_kbps in (24, 36, 48) and body.bitrate_kbps != cs.bitrate_kbps:
        cs.bitrate_kbps = body.bitrate_kbps
        audio_changed = True
    if body.auto_normalize is not None and body.auto_normalize != cs.auto_normalize:
        cs.auto_normalize = body.auto_normalize
        audio_changed = True
    if body.gain_db is not None:
        g = max(-12.0, min(12.0, float(body.gain_db)))
        if abs(g - cs.gain_db) > 0.05:
            cs.gain_db = round(g, 2)
            audio_changed = True
    if audio_changed:
        cs.encode_dirty = True

    if body.write_vinyl is not None:
        cs.write_vinyl = body.write_vinyl
    if body.vinyl_copies is not None:
        cs.vinyl_copies = max(1, min(30, int(body.vinyl_copies)))
    if body.print_checked is not None:
        cs.print_checked = body.print_checked
    if body.print_copies is not None:
        cs.print_copies = max(1, min(30, int(body.print_copies)))
    if body.auto_back is not None:
        cs.auto_back = body.auto_back
    if body.label_mode is not None:
        cs.label_mode = body.label_mode
    if body.label_preset_slug is not None:
        cs.label_preset_slug = body.label_preset_slug or None
    if body.label_config is not None:
        cs.label_config_json = json.dumps(body.label_config, ensure_ascii=False)

    meta_or_art_changed = any(
        v is not None
        for v in (
            body.artist,
            body.title,
            body.album,
            body.auto_back,
            body.label_mode,
            body.label_preset_slug,
            body.label_config,
        )
    )
    if meta_or_art_changed:
        sync_custom_song_artwork_to_library(db, cs, proj.user_id)

    if body.clear_library_trim:
        sync_custom_song_trim_to_library(db, cs, proj.user_id, clear_trim=True)
    elif body.save_trim_to_library:
        sync_custom_song_trim_to_library(db, cs, proj.user_id, save_trim=True)

    db.commit()
    db.refresh(proj)
    db.refresh(cs)
    return {"song": _custom_song_dto(cs), "project": project_full_dto(db, proj)}


@router.post("/projects/{project_id}/songs/reorder")
def reorder_custom_songs(
    project_id: int,
    body: ReorderBody,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    proj = _get_project_checked(db, project_id, user)
    by_id = {cs.id: cs for cs in proj.custom_songs}
    for idx, sid in enumerate(body.song_ids):
        if sid in by_id:
            by_id[sid].position = idx
    db.commit()
    db.refresh(proj)
    return {"project": project_full_dto(db, proj)}


@router.delete("/projects/{project_id}/songs/{song_id}")
def delete_custom_song(
    project_id: int,
    song_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    proj = _get_project_checked(db, project_id, user)
    cs = db.get(CustomSong, song_id)
    if cs is None or cs.project_id != proj.id:
        raise HTTPException(status_code=404, detail="Chanson introuvable")
    src_p = resolve_data_path(cs.source_path)
    if src_p and src_p.parent.is_dir():
        shutil.rmtree(src_p.parent, ignore_errors=True)
    db.delete(cs)
    db.flush()
    remaining = db.query(CustomSong).filter(CustomSong.project_id == proj.id).order_by(CustomSong.position).all()
    for idx, item in enumerate(remaining):
        item.position = idx
    db.commit()
    db.refresh(proj)
    return {"project": project_full_dto(db, proj)}


@router.post("/projects/{project_id}/songs/{song_id}/encode")
def encode_custom_song_endpoint(
    project_id: int,
    song_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    proj = _get_project_checked(db, project_id, user)
    cs = db.get(CustomSong, song_id)
    if cs is None or cs.project_id != proj.id:
        raise HTTPException(status_code=404, detail="Chanson introuvable")
    src_p = resolve_data_path(cs.source_path)
    if not src_p or not src_p.is_file():
        raise HTTPException(status_code=400, detail="Fichier audio source introuvable")
    sdir = src_p.parent
    trd_out = sdir / "track.trd"
    prev_out = sdir / "preview_tritan.mp3"
    try:
        res = encode_to_tritan_and_preview(
            source_path=src_p,
            trd_out_path=trd_out,
            preview_mp3_path=prev_out,
            start_s=cs.trim_start_s,
            end_s=cs.trim_end_s,
            bitrate_kbps=cs.bitrate_kbps,
            mode_byte=cs.mode_byte or 0xA9,
            auto_normalize=cs.auto_normalize,
            gain_db=cs.gain_db,
        )
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Erreur d'encodage Tritan : {exc}")

    cs.trd_path = safe_rel_path(trd_out)
    cs.preview_mp3_path = safe_rel_path(prev_out)
    cs.trd_size_bytes = res["trd_size_bytes"]
    cs.encoded_duration_s = res["duration_s"]
    cs.encode_stats_json = json.dumps(res["stats"])
    cs.encode_dirty = False
    db.commit()
    db.refresh(proj)
    return {"song": _custom_song_dto(cs), "project": project_full_dto(db, proj)}


@router.get("/projects/{project_id}/songs/{song_id}/audio/{kind}")
def stream_custom_song_audio(
    project_id: int,
    song_id: int,
    kind: str,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    proj = _get_project_checked(db, project_id, user)
    cs = db.get(CustomSong, song_id)
    if cs is None or cs.project_id != proj.id:
        raise HTTPException(status_code=404, detail="Introuvable")
    if kind == "source":
        p = resolve_data_path(cs.source_path)
    elif kind == "tritan":
        p = resolve_data_path(cs.preview_mp3_path)
    else:
        raise HTTPException(status_code=400, detail="Type audio invalide")
    if not p or not p.is_file():
        raise HTTPException(status_code=404, detail="Fichier audio non disponible")
    return FileResponse(p)


@router.post("/projects/{project_id}/songs/{song_id}/upload-cover/{side}")
async def upload_custom_cover(
    project_id: int,
    song_id: int,
    side: str,
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    proj = _get_project_checked(db, project_id, user)
    cs = db.get(CustomSong, song_id)
    if cs is None or cs.project_id != proj.id or side not in ("front", "back"):
        raise HTTPException(status_code=404, detail="Introuvable")
    src_p = resolve_data_path(cs.source_path)
    sdir = src_p.parent if src_p else (USERS_DATA_DIR / f"u{proj.user_id}" / f"p{proj.id}" / f"song_{cs.id}")
    sdir.mkdir(parents=True, exist_ok=True)
    tmp_p = sdir / f"{side}_upload.tmp"
    final_p = sdir / f"{side}.png"
    try:
        save_upload_limited(file.file, tmp_p, MAX_IMAGE_UPLOAD_BYTES)
        crop_image_to_square(tmp_p, final_p)
    except OverflowError as exc:
        raise HTTPException(status_code=413, detail=str(exc))
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid or unsupported image file")
    finally:
        tmp_p.unlink(missing_ok=True)

    palette = None
    if side == "front":
        cs.front_cover_path = safe_rel_path(final_p)
        palette = extract_cover_palette(final_p)
    else:
        cs.back_cover_path = safe_rel_path(final_p)
        cs.auto_back = False
    sync_custom_song_artwork_to_library(db, cs, proj.user_id)
    db.commit()
    db.refresh(proj)
    return {"ok": True, "palette": palette, "song": _custom_song_dto(cs)}


@router.post("/projects/{project_id}/songs/{song_id}/fetch-cover")
async def fetch_custom_cover(
    project_id: int,
    song_id: int,
    body: FetchCoverBody,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    proj = _get_project_checked(db, project_id, user)
    cs = db.get(CustomSong, song_id)
    if cs is None or cs.project_id != proj.id or body.side not in ("front", "back"):
        raise HTTPException(status_code=404, detail="Not found")
    src_p = resolve_data_path(cs.source_path)
    sdir = src_p.parent if src_p else (USERS_DATA_DIR / f"u{proj.user_id}" / f"p{proj.id}" / f"song_{cs.id}")
    final_p = sdir / f"{body.side}.png"
    try:
        await download_cover_from_url(body.url, final_p)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Unable to fetch cover image: {exc}")
    palette = None
    if body.side == "front":
        cs.front_cover_path = safe_rel_path(final_p)
        palette = extract_cover_palette(final_p)
    else:
        cs.back_cover_path = safe_rel_path(final_p)
        cs.auto_back = False
    sync_custom_song_artwork_to_library(db, cs, proj.user_id)
    db.commit()
    db.refresh(proj)
    return {"ok": True, "palette": palette, "song": _custom_song_dto(cs)}


@router.get("/projects/{project_id}/songs/{song_id}/cover/{side}")
def get_custom_cover(
    project_id: int,
    song_id: int,
    side: str,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    proj = _get_project_checked(db, project_id, user)
    cs = db.get(CustomSong, song_id)
    if cs is None or cs.project_id != proj.id or side not in ("front", "back"):
        raise HTTPException(status_code=404, detail="Introuvable")
    snum = 46 + cs.position
    front_p = resolve_data_path(cs.front_cover_path) if cs.front_cover_path else None
    back_p = resolve_data_path(cs.back_cover_path) if cs.back_cover_path else None
    cdir = PRINTABLES_OUT_DIR / "preview_cache" / f"custom_{cs.id}"

    if side == "front":
        if front_p and front_p.is_file():
            return FileResponse(front_p, media_type="image/png")
        ph = generate_placeholder_front_cover(cs.artist, cs.title, snum, cdir / "front_placeholder.png")
        return FileResponse(ph, media_type="image/png")

    if back_p and back_p.is_file() and not cs.auto_back:
        return FileResponse(back_p, media_type="image/png")
    gen = generate_auto_back_cover(
        front_p if (front_p and front_p.is_file()) else None,
        cs.artist,
        cs.title,
        snum,
        cdir / "back_auto.png",
        album=cs.album or "",
    )
    return FileResponse(gen, media_type="image/png")


@router.get("/projects/{project_id}/songs/{song_id}/label-preview")
def get_custom_label_preview(
    project_id: int,
    song_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    proj = _get_project_checked(db, project_id, user)
    cs = db.get(CustomSong, song_id)
    if cs is None or cs.project_id != proj.id:
        raise HTTPException(status_code=404, detail="Introuvable")
    front_p = resolve_data_path(cs.front_cover_path) if cs.front_cover_path else None
    try:
        lcfg = json.loads(cs.label_config_json or "{}")
    except Exception:
        lcfg = {}
    png = render_label_preview_png(
        {
            "song_number": 46 + cs.position,
            "artist": cs.artist,
            "title": cs.title,
            "front_path": front_p if (front_p and front_p.is_file()) else None,
            "label_mode": cs.label_mode,
            "label_preset_slug": cs.label_preset_slug,
            "label_config": lcfg,
        },
        vinyl_colour="black",
    )
    return Response(content=png, media_type="image/png")


# ---------------------------------------------------------------------------
# Builds, Downloads, Printables & Flipper FAP
# ---------------------------------------------------------------------------

@router.post("/projects/{project_id}/build")
def trigger_project_build(
    project_id: int,
    body: BuildRequestBody,
    db: Session = Depends(get_db),
    user: User = Depends(require_flipper_permission),
):
    proj = _get_project_checked(db, project_id, user)
    mem = compute_memory_summary(proj)
    if mem["over_capacity"]:
        raise HTTPException(
            status_code=400,
            detail=f"Capacité mémoire dépassée sur la puce {proj.chip_size_mb} Mo. Réduisez la durée ou passez en 16 Mo.",
        )
    try:
        build = build_project_rom(
            db,
            proj,
            baseline_type=body.baseline_type,
            baseline_build_id=body.baseline_build_id,
        )
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))

    db.refresh(proj)
    return {"build": _build_dto(build), "project": project_full_dto(db, proj)}


@router.get("/projects/{project_id}/builds/{build_id}/download/{kind}")
def download_build_artifact(
    project_id: int,
    build_id: int,
    kind: str,
    db: Session = Depends(get_db),
    user: User = Depends(require_flipper_permission),
):
    proj = _get_project_checked(db, project_id, user)
    b = db.get(Build, build_id)
    if b is None or b.project_id != proj.id:
        raise HTTPException(status_code=404, detail="Build introuvable")
    safe_name = "".join(c if c.isalnum() or c in "-_" else "_" for c in proj.name).strip("_") or f"projet_{proj.id}"

    if kind == "rom":
        p = resolve_data_path(b.rom_path)
        if not p or not p.is_file():
            raise HTTPException(status_code=404, detail="Fichier ROM manquant")
        return FileResponse(p, media_type="application/octet-stream", filename=f"{safe_name}_{b.chip_size_mb}MB_b{b.id}.bin")
    if kind == "patch":
        p = resolve_data_path(b.patch_path)
        if not p or not p.is_file():
            raise HTTPException(status_code=404, detail="Fichier patch manquant")
        return FileResponse(p, media_type="application/octet-stream", filename=f"{safe_name}_u2_patch_b{b.id}.bin")
    if kind == "nfc_zip":
        manifest = json.loads(b.manifest_json or "{}")
        try:
            raw_fp = json.loads(proj.factory_prints_json or "{}")
        except Exception:
            raw_fp = {}
        wanted_factory = {
            int(k): normalize_factory_selection(v)["vinyl_copies"]
            for k, v in raw_fp.items()
            if str(k).isdigit() and normalize_factory_selection(v)["write_vinyl"]
        }
        wanted_custom = {46 + cs.position: cs.vinyl_copies for cs in proj.custom_songs if cs.write_vinyl}
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
            lines = [f"# Liste NFC — {proj.name} (Build #{b.id}, {b.chip_size_mb} Mo)\n"]
            for t in manifest.get("tracks", []):
                snum = int(t["song_number"])
                if snum in wanted_factory or snum in wanted_custom or t.get("is_custom"):
                    qty = wanted_factory.get(snum, wanted_custom.get(snum, 1))
                    fname = f"{snum:02d}_{t['artist']}_{t['title']}"
                    fname = "".join(c if c.isalnum() or c in "-_" else "_" for c in fname)[:60]
                    zf.writestr(f"{fname}.nfc", generate_nfc_content(snum))
                    tag = "Perso" if t.get("is_custom") else "Usine"
                    lines.append(f"#{snum:02d} (0x{snum:02X}) [{tag}, {qty}x] — {t['artist']} - {t['title']}\n")
            zf.writestr("LISTE_NFC.txt", "".join(lines))
        buf.seek(0)
        return StreamingResponse(
            buf,
            media_type="application/zip",
            headers={"Content-Disposition": f'attachment; filename="{safe_name}_nfc_b{b.id}.zip"'},
        )
    raise HTTPException(status_code=400, detail="Type de téléchargement invalide")


@router.post("/projects/{project_id}/builds/{build_id}/mark-flashed")
def mark_build_flashed(
    project_id: int,
    build_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(require_flipper_permission),
):
    proj = _get_project_checked(db, project_id, user)
    b = db.get(Build, build_id)
    if b is None or b.project_id != proj.id:
        raise HTTPException(status_code=404, detail="Build introuvable")
    b.is_flashed = True
    proj.last_flashed_build_id = b.id
    if proj.status == "draft":
        proj.status = "flashed"
    db.commit()
    db.refresh(proj)
    return {"ok": True, "project": project_full_dto(db, proj)}


def _collect_printable_specs(db: Session, proj: Project) -> list[dict]:
    catalog = {s["number"]: s for s in load_song_csv()}
    assets = {a.song_number: a for a in db.query(FactoryAsset).all()}
    try:
        raw_fp = json.loads(proj.factory_prints_json or "{}")
    except Exception:
        raw_fp = {}
    fp = {str(k): normalize_factory_selection(v) for k, v in raw_fp.items()}

    specs: list[dict] = []
    # Factory songs checked for printing
    for k in sorted(fp.keys(), key=lambda x: int(x) if str(x).isdigit() else 999):
        norm = normalize_factory_selection(fp[k])
        if not norm["print_checked"]:
            continue
        snum = int(k)
        if snum not in catalog:
            continue
        song = catalog[snum]
        asset = assets.get(snum)
        front_p = resolve_data_path(asset.front_cover_path) if asset and asset.front_cover_path else None
        back_p = resolve_data_path(asset.back_cover_path) if asset and asset.back_cover_path else None
        try:
            lcfg = json.loads(asset.label_config_json) if asset and asset.label_config_json else {}
        except Exception:
            lcfg = {}
        specs.append(
            {
                "song_number": snum,
                "artist": song["artist"],
                "title": song["title"],
                "album": "",
                "count": norm["print_copies"],
                "front_path": front_p if (front_p and front_p.is_file()) else None,
                "back_path": back_p if (back_p and back_p.is_file()) else None,
                "auto_back": asset.auto_back if asset else True,
                "label_mode": asset.label_mode if asset else "parametric",
                "label_preset_slug": asset.label_preset_slug if asset else None,
                "label_config": lcfg,
            }
        )

    # Custom songs checked
    for cs in proj.custom_songs:
        if not cs.print_checked:
            continue
        front_p = resolve_data_path(cs.front_cover_path) if cs.front_cover_path else None
        back_p = resolve_data_path(cs.back_cover_path) if cs.back_cover_path else None
        try:
            lcfg = json.loads(cs.label_config_json or "{}")
        except Exception:
            lcfg = {}
        specs.append(
            {
                "song_number": 46 + cs.position,
                "artist": cs.artist,
                "title": cs.title,
                "album": cs.album or "",
                "count": max(1, int(cs.print_copies or 1)),
                "front_path": front_p if (front_p and front_p.is_file()) else None,
                "back_path": back_p if (back_p and back_p.is_file()) else None,
                "auto_back": cs.auto_back,
                "label_mode": cs.label_mode,
                "label_preset_slug": cs.label_preset_slug,
                "label_config": lcfg,
            }
        )
    return specs


@router.get("/projects/{project_id}/printables/sleeves.pdf")
def generate_project_sleeves(
    project_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    proj = _get_project_checked(db, project_id, user)
    specs = _collect_printable_specs(db, proj)
    if not specs:
        raise HTTPException(status_code=400, detail="Cochez au moins une chanson pour générer les pochettes PDF.")
    out_pdf = PRINTABLES_OUT_DIR / f"project_{proj.id}_sleeves.pdf"
    generate_sleeves_pdf_for_specs(specs, out_pdf, batch_title=f"Pochettes — {proj.name}")
    safe_name = "".join(c if c.isalnum() or c in "-_" else "_" for c in proj.name).strip("_") or f"projet_{proj.id}"
    return FileResponse(out_pdf, media_type="application/pdf", filename=f"{safe_name}_pochettes.pdf")


@router.get("/projects/{project_id}/printables/labels.pdf")
def generate_project_labels(
    project_id: int,
    start_cell: int | None = Query(None),
    spares: int | None = Query(None),
    debug_grid: bool = Query(False),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    proj = _get_project_checked(db, project_id, user)
    specs = _collect_printable_specs(db, proj)
    if not specs:
        raise HTTPException(status_code=400, detail="Cochez au moins une chanson pour générer les étiquettes PDF.")
    sc = proj.avery_start_cell if start_cell is None else max(0, min(29, start_cell))
    sp_cnt = proj.avery_spares if spares is None else max(0, min(2, spares))
    out_pdf = PRINTABLES_OUT_DIR / f"project_{proj.id}_avery5160.pdf"
    generate_avery_labels_pdf_v2(
        specs,
        out_pdf,
        start_cell=sc,
        spares_per_album=sp_cnt,
        debug_grid=debug_grid,
    )
    safe_name = "".join(c if c.isalnum() or c in "-_" else "_" for c in proj.name).strip("_") or f"projet_{proj.id}"
    return FileResponse(out_pdf, media_type="application/pdf", filename=f"{safe_name}_etiquettes_avery5160.pdf")


@router.get("/flipper/fap")
def get_flipper_fap(_user: User = Depends(require_flipper_permission)):
    fap_path = find_flipper_fap_path()
    if fap_path is None:
        raise HTTPException(status_code=404, detail="Fichier u2_spi_patcher.fap introuvable sur le serveur")
    data = fap_path.read_bytes()
    md5 = hashlib.md5(data).hexdigest()
    return Response(
        content=data,
        media_type="application/octet-stream",
        headers={"X-File-MD5": md5, "Content-Disposition": 'attachment; filename="u2_spi_patcher.fap"'},
    )
