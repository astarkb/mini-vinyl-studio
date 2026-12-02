from __future__ import annotations

import json
import shutil
from datetime import datetime, timezone
from pathlib import Path
from sqlalchemy.orm import Session

from ..config import USERS_DATA_DIR, resolve_data_path, safe_rel_path
from ..models import CustomSong, Project, UserLibrarySong


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def library_song_dir(user_id: int, lib_id: int) -> Path:
    return USERS_DATA_DIR / f"u{user_id}" / "library" / f"lib_{lib_id}"


def library_song_dto(ls: UserLibrarySong) -> dict:
    try:
        lcfg = json.loads(ls.label_config_json or "{}")
    except Exception:
        lcfg = {}
    front_p = resolve_data_path(ls.front_cover_path) if ls.front_cover_path else None
    back_p = resolve_data_path(ls.back_cover_path) if ls.back_cover_path else None
    has_trim = bool(
        ls.has_saved_trim
        and ls.saved_trim_start_s is not None
        and ls.saved_trim_end_s is not None
        and ls.saved_trim_end_s > ls.saved_trim_start_s
    )
    return {
        "id": ls.id,
        "user_id": ls.user_id,
        "artist": ls.artist,
        "title": ls.title,
        "album": ls.album,
        "source_type": ls.source_type,
        "source_url": ls.source_url,
        "source_duration_s": round(ls.source_duration_s, 2),
        "has_saved_trim": has_trim,
        "saved_trim_start_s": round(ls.saved_trim_start_s, 2) if has_trim and ls.saved_trim_start_s is not None else None,
        "saved_trim_end_s": round(ls.saved_trim_end_s, 2) if has_trim and ls.saved_trim_end_s is not None else None,
        "has_front_cover": bool(front_p and front_p.is_file()),
        "has_back_cover": bool(back_p and back_p.is_file()),
        "auto_back": ls.auto_back,
        "label_mode": ls.label_mode,
        "label_preset_slug": ls.label_preset_slug,
        "label_config": lcfg,
        "created_at": ls.created_at.isoformat() if ls.created_at else None,
        "updated_at": ls.updated_at.isoformat() if ls.updated_at else None,
        "updated_ts": int(ls.updated_at.timestamp()) if ls.updated_at else 0,
    }


def _copy_if_file(src: Path | None, dst: Path) -> Path | None:
    if not src or not src.is_file():
        return None
    dst.parent.mkdir(parents=True, exist_ok=True)
    if src.resolve() != dst.resolve():
        shutil.copy2(src, dst)
    return dst


def create_library_song_from_custom_song(
    db: Session,
    cs: CustomSong,
    user_id: int,
    *,
    save_trim: bool = False,
    dedupe_by_url: bool = True,
) -> UserLibrarySong | None:
    """Create (or link an existing URL-matched) UserLibrarySong from a CustomSong."""
    src_p = resolve_data_path(cs.source_path) if cs.source_path else None
    if not src_p or not src_p.is_file():
        return None

    # For YouTube imports, reuse an existing library entry for the exact same URL if present
    if dedupe_by_url and cs.source_type == "youtube" and cs.source_url:
        existing = (
            db.query(UserLibrarySong)
            .filter(UserLibrarySong.user_id == user_id, UserLibrarySong.source_url == cs.source_url)
            .first()
        )
        if existing is not None:
            cs.library_song_id = existing.id
            # If the library song had no front cover yet, copy it over
            ex_front = resolve_data_path(existing.front_cover_path) if existing.front_cover_path else None
            cs_front = resolve_data_path(cs.front_cover_path) if cs.front_cover_path else None
            if (not ex_front or not ex_front.is_file()) and cs_front and cs_front.is_file():
                ldir = library_song_dir(user_id, existing.id)
                copied = _copy_if_file(cs_front, ldir / "front.png")
                if copied:
                    existing.front_cover_path = safe_rel_path(copied)
                    existing.updated_at = _utcnow()
            return existing

    ls = UserLibrarySong(
        user_id=user_id,
        artist=cs.artist,
        title=cs.title,
        album=cs.album or "",
        source_type=cs.source_type,
        source_url=cs.source_url,
        source_path="",
        source_duration_s=cs.source_duration_s,
        has_saved_trim=save_trim,
        saved_trim_start_s=round(cs.trim_start_s, 2) if save_trim else None,
        saved_trim_end_s=round(cs.trim_end_s, 2) if save_trim else None,
        auto_back=cs.auto_back,
        label_mode=cs.label_mode,
        label_preset_slug=cs.label_preset_slug,
        label_config_json=cs.label_config_json or "{}",
    )
    db.add(ls)
    db.flush()

    ldir = library_song_dir(user_id, ls.id)
    ext = src_p.suffix.lower() or ".mp3"
    copied_src = _copy_if_file(src_p, ldir / f"source{ext}")
    if not copied_src:
        db.delete(ls)
        return None
    ls.source_path = safe_rel_path(copied_src)

    cs_front = resolve_data_path(cs.front_cover_path) if cs.front_cover_path else None
    copied_front = _copy_if_file(cs_front, ldir / "front.png")
    if copied_front:
        ls.front_cover_path = safe_rel_path(copied_front)

    cs_back = resolve_data_path(cs.back_cover_path) if cs.back_cover_path else None
    copied_back = _copy_if_file(cs_back, ldir / "back.png")
    if copied_back:
        ls.back_cover_path = safe_rel_path(copied_back)

    cs.library_song_id = ls.id
    return ls


def sync_custom_song_artwork_to_library(db: Session, cs: CustomSong, user_id: int) -> UserLibrarySong | None:
    """Keep the user's library artwork & metadata in sync when editing a custom song."""
    ls = db.get(UserLibrarySong, cs.library_song_id) if cs.library_song_id else None
    if ls is None or ls.user_id != user_id:
        return None

    ldir = library_song_dir(user_id, ls.id)
    ls.artist = cs.artist
    ls.title = cs.title
    ls.album = cs.album or ""
    ls.auto_back = cs.auto_back
    ls.label_mode = cs.label_mode
    ls.label_preset_slug = cs.label_preset_slug
    ls.label_config_json = cs.label_config_json or "{}"

    cs_front = resolve_data_path(cs.front_cover_path) if cs.front_cover_path else None
    copied_front = _copy_if_file(cs_front, ldir / "front.png")
    if copied_front:
        ls.front_cover_path = safe_rel_path(copied_front)

    cs_back = resolve_data_path(cs.back_cover_path) if cs.back_cover_path else None
    copied_back = _copy_if_file(cs_back, ldir / "back.png")
    if copied_back:
        ls.back_cover_path = safe_rel_path(copied_back)

    ls.updated_at = _utcnow()
    return ls


def sync_custom_song_trim_to_library(
    db: Session,
    cs: CustomSong,
    user_id: int,
    *,
    save_trim: bool = False,
    clear_trim: bool = False,
) -> UserLibrarySong | None:
    """Save or clear the start & stop time on the user's library song."""
    ls = db.get(UserLibrarySong, cs.library_song_id) if cs.library_song_id else None
    if ls is not None and ls.user_id != user_id:
        return None

    if ls is None:
        if not save_trim:
            return None
        ls = create_library_song_from_custom_song(db, cs, user_id, save_trim=True, dedupe_by_url=False)
        return ls

    if clear_trim:
        ls.has_saved_trim = False
        ls.saved_trim_start_s = None
        ls.saved_trim_end_s = None
        ls.updated_at = _utcnow()
    elif save_trim:
        ls.artist = cs.artist
        ls.title = cs.title
        ls.album = cs.album or ""
        ls.has_saved_trim = True
        ls.saved_trim_start_s = round(cs.trim_start_s, 2)
        ls.saved_trim_end_s = round(cs.trim_end_s, 2)
        ls.updated_at = _utcnow()
    return ls


def add_library_song_to_project(db: Session, proj: Project, ls: UserLibrarySong) -> CustomSong:
    """Instantiate a CustomSong in `proj` from a saved `UserLibrarySong`, preserving artwork & saved trim."""
    lib_src = resolve_data_path(ls.source_path) if ls.source_path else None
    if not lib_src or not lib_src.is_file():
        raise FileNotFoundError("Fichier audio introuvable dans votre bibliothèque")

    dur = ls.source_duration_s or 0.0
    if (
        ls.has_saved_trim
        and ls.saved_trim_start_s is not None
        and ls.saved_trim_end_s is not None
        and ls.saved_trim_end_s > ls.saved_trim_start_s
    ):
        trim_start = round(max(0.0, min(ls.saved_trim_start_s, max(0.0, dur - 0.5))), 2)
        trim_end = round(max(trim_start + 0.5, min(ls.saved_trim_end_s, dur or ls.saved_trim_end_s)), 2)
    else:
        trim_start = 0.0
        trim_end = round(min(20.0, dur), 2) if dur > 0 else 20.0

    pos = len(proj.custom_songs)
    cs = CustomSong(
        project_id=proj.id,
        library_song_id=ls.id,
        position=pos,
        artist=ls.artist,
        title=ls.title,
        album=ls.album or "",
        source_type=ls.source_type,
        source_url=ls.source_url,
        source_path="",
        source_duration_s=dur,
        trim_start_s=trim_start,
        trim_end_s=trim_end,
        bitrate_kbps=36,
        mode_byte=0xA9,
        auto_normalize=True,
        gain_db=0.0,
        encode_dirty=True,
        auto_back=ls.auto_back,
        label_mode=ls.label_mode,
        label_preset_slug=ls.label_preset_slug,
        label_config_json=ls.label_config_json or "{}",
        write_vinyl=True,
        vinyl_copies=1,
        print_checked=True,
        print_copies=1,
    )
    db.add(cs)
    db.flush()

    sdir = USERS_DATA_DIR / f"u{proj.user_id}" / f"p{proj.id}" / f"song_{cs.id}"
    ext = lib_src.suffix.lower() or ".mp3"
    copied_src = _copy_if_file(lib_src, sdir / f"source{ext}")
    if not copied_src:
        db.delete(cs)
        raise FileNotFoundError("Impossible de copier le fichier audio depuis la bibliothèque")
    cs.source_path = safe_rel_path(copied_src)

    lib_front = resolve_data_path(ls.front_cover_path) if ls.front_cover_path else None
    copied_front = _copy_if_file(lib_front, sdir / "front.png")
    if copied_front:
        cs.front_cover_path = safe_rel_path(copied_front)

    lib_back = resolve_data_path(ls.back_cover_path) if ls.back_cover_path else None
    copied_back = _copy_if_file(lib_back, sdir / "back.png")
    if copied_back:
        cs.back_cover_path = safe_rel_path(copied_back)

    return cs


def backfill_user_libraries(db: Session) -> None:
    """Ensure all previously uploaded CustomSongs are present in their owner's personal library."""
    unlinked = (
        db.query(CustomSong)
        .filter(CustomSong.library_song_id.is_(None))
        .order_by(CustomSong.created_at.asc())
        .all()
    )
    changed = False
    for cs in unlinked:
        proj = db.get(Project, cs.project_id)
        if proj is None:
            continue
        # Preserve non-default trim if user already customized start/stop on this existing song
        default_end = round(min(20.0, cs.source_duration_s or 20.0), 2)
        has_custom_trim = bool(
            (cs.trim_start_s or 0.0) > 0.05 or abs((cs.trim_end_s or 0.0) - default_end) > 0.5
        )
        ls = create_library_song_from_custom_song(
            db,
            cs,
            proj.user_id,
            save_trim=has_custom_trim,
            dedupe_by_url=True,
        )
        if ls is not None:
            changed = True
    if changed:
        db.commit()
