from __future__ import annotations

import json
import shutil
from datetime import datetime, timezone
from pathlib import Path
from fastapi import APIRouter, Depends, File, HTTPException, Response, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from ..auth import get_current_user
from ..config import (
    MAX_AUDIO_UPLOAD_BYTES,
    MAX_IMAGE_UPLOAD_BYTES,
    PRINTABLES_OUT_DIR,
    resolve_data_path,
    safe_rel_path,
    save_upload_limited,
)
from ..database import get_db
from ..models import CustomSong, User, UserLibrarySong
from ..services.audio_service import (
    crop_image_to_square,
    download_youtube_audio,
    extract_embedded_cover,
    inspect_youtube_playlist,
    is_pure_playlist_url,
    probe_audio_duration,
    probe_audio_tags,
)
from ..services.library_service import library_song_dir, library_song_dto
from ..services.printables_service import (
    download_cover_from_url,
    extract_cover_palette,
    generate_auto_back_cover,
    generate_placeholder_front_cover,
    render_label_preview_png,
)

router = APIRouter(prefix="/api/library", tags=["library"])


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _parse_filename_meta(filename: str) -> tuple[str, str]:
    stem = Path(filename or "Song").stem.strip()
    if " - " in stem:
        a, t = stem.split(" - ", 1)
        return a.strip() or "Unknown Artist", t.strip() or stem
    return "Unknown Artist", stem or "Untitled"


def _get_library_song_checked(db: Session, lib_id: int, user: User) -> UserLibrarySong:
    ls = db.get(UserLibrarySong, lib_id)
    if ls is None:
        raise HTTPException(status_code=404, detail="Chanson introuvable dans votre bibliothèque")
    if ls.user_id != user.id:
        raise HTTPException(status_code=403, detail="Accès refusé à cette chanson")
    return ls


class LibraryYoutubeAddBody(BaseModel):
    url: str = Field(..., min_length=8)


class LibrarySongUpdateBody(BaseModel):
    artist: str | None = None
    title: str | None = None
    album: str | None = None
    has_saved_trim: bool | None = None
    saved_trim_start_s: float | None = None
    saved_trim_end_s: float | None = None
    auto_back: bool | None = None
    label_mode: str | None = None
    label_preset_slug: str | None = None
    label_config: dict | None = None


class LibraryFetchCoverBody(BaseModel):
    url: str
    side: str = "front"


@router.get("/songs")
def list_library_songs(db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    songs = (
        db.query(UserLibrarySong)
        .filter(UserLibrarySong.user_id == user.id)
        .order_by(UserLibrarySong.updated_at.desc(), UserLibrarySong.id.desc())
        .all()
    )
    return {"songs": [library_song_dto(s) for s in songs]}


@router.post("/songs/upload")
async def upload_library_song(
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    artist, title = _parse_filename_meta(file.filename or "audio.mp3")
    ls = UserLibrarySong(
        user_id=user.id,
        artist=artist,
        title=title,
        source_type="upload",
        source_path="",
        has_saved_trim=False,
    )
    db.add(ls)
    db.flush()

    ext = Path(file.filename or "audio.mp3").suffix.lower()
    if ext not in (".wav", ".mp3", ".flac", ".m4a", ".ogg", ".opus", ".aac", ".webm"):
        ext = ".mp3"
    ldir = library_song_dir(user.id, ls.id)
    ldir.mkdir(parents=True, exist_ok=True)
    src_path = ldir / f"source{ext}"
    try:
        save_upload_limited(file.file, src_path, MAX_AUDIO_UPLOAD_BYTES)
    except OverflowError as exc:
        shutil.rmtree(ldir, ignore_errors=True)
        db.rollback()
        raise HTTPException(status_code=413, detail=str(exc))

    dur = probe_audio_duration(src_path)
    if dur <= 0.2:
        shutil.rmtree(ldir, ignore_errors=True)
        db.rollback()
        raise HTTPException(status_code=400, detail="Invalid or unreadable audio file")

    tags = probe_audio_tags(src_path)
    if tags.get("artist") and artist == "Unknown Artist":
        ls.artist = tags["artist"][:160]
    if tags.get("title"):
        ls.title = tags["title"][:200]
    if tags.get("album"):
        ls.album = tags["album"][:160]

    embedded_cover = extract_embedded_cover(src_path, ldir / "front.png")
    if embedded_cover:
        ls.front_cover_path = safe_rel_path(embedded_cover)
        palette = extract_cover_palette(embedded_cover)
        ls.label_config_json = json.dumps({"style": "classic", **palette})

    ls.source_path = safe_rel_path(src_path)
    ls.source_duration_s = dur
    db.commit()
    db.refresh(ls)
    return {"song": library_song_dto(ls)}


@router.post("/songs/youtube")
def add_library_youtube_song(
    body: LibraryYoutubeAddBody,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    url = body.url.strip()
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

    existing = (
        db.query(UserLibrarySong)
        .filter(UserLibrarySong.user_id == user.id, UserLibrarySong.source_url == url)
        .first()
    )
    if existing is not None:
        return {"song": library_song_dto(existing), "already_in_library": True}

    ls = UserLibrarySong(
        user_id=user.id,
        artist="Téléchargement...",
        title="YouTube",
        source_type="youtube",
        source_url=url,
        source_path="",
        has_saved_trim=False,
    )
    db.add(ls)
    db.flush()

    ldir = library_song_dir(user.id, ls.id)
    try:
        res = download_youtube_audio(url, ldir)
    except Exception as exc:
        shutil.rmtree(ldir, ignore_errors=True)
        db.rollback()
        raise HTTPException(status_code=400, detail=str(exc))

    ls.artist = res["artist"][:160]
    ls.title = res["title"][:200]
    ls.album = res["album"][:160]
    ls.source_path = safe_rel_path(res["audio_path"])
    ls.source_duration_s = res["duration_s"]
    if res["front_cover_path"]:
        ls.front_cover_path = safe_rel_path(res["front_cover_path"])
        palette = extract_cover_palette(res["front_cover_path"])
        ls.label_config_json = json.dumps({"style": "classic", **palette})

    db.commit()
    db.refresh(ls)
    return {"song": library_song_dto(ls)}


@router.patch("/songs/{lib_id}")
def update_library_song(
    lib_id: int,
    body: LibrarySongUpdateBody,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    ls = _get_library_song_checked(db, lib_id, user)
    if body.artist is not None:
        ls.artist = body.artist.strip()[:160] or "Unknown Artist"
    if body.title is not None:
        ls.title = body.title.strip()[:200] or "Untitled"
    if body.album is not None:
        ls.album = body.album.strip()[:160]

    if body.has_saved_trim is False:
        ls.has_saved_trim = False
        ls.saved_trim_start_s = None
        ls.saved_trim_end_s = None
    elif body.has_saved_trim is True or body.saved_trim_start_s is not None or body.saved_trim_end_s is not None:
        dur = ls.source_duration_s or 9999.0
        raw_start = body.saved_trim_start_s if body.saved_trim_start_s is not None else (ls.saved_trim_start_s or 0.0)
        start_val = round(max(0.0, min(float(raw_start), max(0.0, dur - 0.5))), 2)
        raw_end = body.saved_trim_end_s if body.saved_trim_end_s is not None else (ls.saved_trim_end_s or min(20.0, dur))
        end_val = round(max(start_val + 0.5, min(float(raw_end), dur)), 2)
        ls.has_saved_trim = True
        ls.saved_trim_start_s = start_val
        ls.saved_trim_end_s = end_val

    if body.auto_back is not None:
        ls.auto_back = body.auto_back
    if body.label_mode is not None:
        ls.label_mode = body.label_mode
    if body.label_preset_slug is not None:
        ls.label_preset_slug = body.label_preset_slug or None
    if body.label_config is not None:
        ls.label_config_json = json.dumps(body.label_config, ensure_ascii=False)

    ls.updated_at = _utcnow()
    db.commit()
    db.refresh(ls)
    return {"song": library_song_dto(ls)}


@router.delete("/songs/{lib_id}")
def delete_library_song(
    lib_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    ls = _get_library_song_checked(db, lib_id, user)
    # Detach any existing project custom songs safely without removing their own project files
    db.query(CustomSong).filter(CustomSong.library_song_id == ls.id).update(
        {CustomSong.library_song_id: None}, synchronize_session=False
    )
    ldir = library_song_dir(user.id, ls.id)
    if ldir.is_dir():
        shutil.rmtree(ldir, ignore_errors=True)
    cdir = PRINTABLES_OUT_DIR / "preview_cache" / f"library_{ls.id}"
    if cdir.is_dir():
        shutil.rmtree(cdir, ignore_errors=True)
    db.delete(ls)
    db.commit()
    return {"ok": True}


@router.get("/songs/{lib_id}/audio")
def stream_library_song_audio(
    lib_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    ls = _get_library_song_checked(db, lib_id, user)
    p = resolve_data_path(ls.source_path)
    if not p or not p.is_file():
        raise HTTPException(status_code=404, detail="Fichier audio non disponible")
    return FileResponse(p)


@router.post("/songs/{lib_id}/upload-cover/{side}")
async def upload_library_cover(
    lib_id: int,
    side: str,
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    if side not in ("front", "back"):
        raise HTTPException(status_code=404, detail="Introuvable")
    ls = _get_library_song_checked(db, lib_id, user)
    ldir = library_song_dir(user.id, ls.id)
    ldir.mkdir(parents=True, exist_ok=True)
    tmp_p = ldir / f"{side}_upload.tmp"
    final_p = ldir / f"{side}.png"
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
        ls.front_cover_path = safe_rel_path(final_p)
        palette = extract_cover_palette(final_p)
    else:
        ls.back_cover_path = safe_rel_path(final_p)
        ls.auto_back = False
    ls.updated_at = _utcnow()
    db.commit()
    db.refresh(ls)
    return {"ok": True, "palette": palette, "song": library_song_dto(ls)}


@router.post("/songs/{lib_id}/fetch-cover")
async def fetch_library_cover(
    lib_id: int,
    body: LibraryFetchCoverBody,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    if body.side not in ("front", "back"):
        raise HTTPException(status_code=404, detail="Not found")
    ls = _get_library_song_checked(db, lib_id, user)
    ldir = library_song_dir(user.id, ls.id)
    ldir.mkdir(parents=True, exist_ok=True)
    final_p = ldir / f"{body.side}.png"
    try:
        await download_cover_from_url(body.url, final_p)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Unable to fetch cover image: {exc}")
    palette = None
    if body.side == "front":
        ls.front_cover_path = safe_rel_path(final_p)
        palette = extract_cover_palette(final_p)
    else:
        ls.back_cover_path = safe_rel_path(final_p)
        ls.auto_back = False
    ls.updated_at = _utcnow()
    db.commit()
    db.refresh(ls)
    return {"ok": True, "palette": palette, "song": library_song_dto(ls)}


@router.get("/songs/{lib_id}/cover/{side}")
def get_library_cover(
    lib_id: int,
    side: str,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    if side not in ("front", "back"):
        raise HTTPException(status_code=404, detail="Introuvable")
    ls = _get_library_song_checked(db, lib_id, user)
    front_p = resolve_data_path(ls.front_cover_path) if ls.front_cover_path else None
    back_p = resolve_data_path(ls.back_cover_path) if ls.back_cover_path else None
    cdir = PRINTABLES_OUT_DIR / "preview_cache" / f"library_{ls.id}"

    if side == "front":
        if front_p and front_p.is_file():
            return FileResponse(front_p, media_type="image/png")
        ph = generate_placeholder_front_cover(ls.artist, ls.title, 46, cdir / "front_placeholder.png")
        return FileResponse(ph, media_type="image/png")

    if back_p and back_p.is_file() and not ls.auto_back:
        return FileResponse(back_p, media_type="image/png")
    gen = generate_auto_back_cover(
        front_p if (front_p and front_p.is_file()) else None,
        ls.artist,
        ls.title,
        46,
        cdir / "back_auto.png",
        album=ls.album or "",
    )
    return FileResponse(gen, media_type="image/png")


@router.get("/songs/{lib_id}/label-preview")
def get_library_label_preview(
    lib_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    ls = _get_library_song_checked(db, lib_id, user)
    front_p = resolve_data_path(ls.front_cover_path) if ls.front_cover_path else None
    try:
        lcfg = json.loads(ls.label_config_json or "{}")
    except Exception:
        lcfg = {}
    png = render_label_preview_png(
        {
            "song_number": 46,
            "artist": ls.artist,
            "title": ls.title,
            "front_path": front_p if (front_p and front_p.is_file()) else None,
            "label_mode": ls.label_mode,
            "label_preset_slug": ls.label_preset_slug,
            "label_config": lcfg,
        },
        vinyl_colour="black",
    )
    return Response(content=png, media_type="image/png")
