from __future__ import annotations

import json
import shutil
from pathlib import Path
from fastapi import APIRouter, Depends, File, HTTPException, Query, Response, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel
from sqlalchemy.orm import Session

from ..auth import get_current_user, require_admin
from ..config import (
    FACTORY_COVERS_DIR,
    MAX_IMAGE_UPLOAD_BYTES,
    PRINTABLES_OUT_DIR,
    resolve_data_path,
    safe_rel_path,
    save_upload_limited,
)
from ..database import get_db
from ..models import FactoryAsset, User
from ..services.audio_service import crop_image_to_square
from ..services.factory_catalog import (
    FACTORY_OVERRIDE_SONGS,
    FACTORY_VERSION_KEYS,
    get_all_factory_overrides_summary,
    get_factory_override_info,
    get_factory_rom_stats,
    get_factory_song_audio_path,
    get_factory_song_overrides_summary,
    get_uncensored_not_like_us_info,
    load_song_csv,
)
from ..services.printables_service import (
    PARAMETRIC_STYLES,
    PRESET_LABELS_META,
    download_cover_from_url,
    extract_cover_palette,
    generate_auto_back_cover,
    generate_placeholder_front_cover,
    render_label_preview_png,
    search_cover_art,
)

router = APIRouter(prefix="/api/factory", tags=["factory"])


class FactoryAssetUpdate(BaseModel):
    auto_back: bool | None = None
    label_mode: str | None = None
    label_preset_slug: str | None = None
    label_config: dict | None = None


class FetchCoverBody(BaseModel):
    url: str
    side: str = "front"


def _get_or_create_factory_asset(db: Session, song_num: int) -> FactoryAsset:
    asset = db.get(FactoryAsset, song_num)
    if asset is None:
        asset = FactoryAsset(song_number=song_num, auto_back=True, label_mode="parametric", label_config_json="{}")
        db.add(asset)
        db.commit()
        db.refresh(asset)
    return asset


@router.get("/presets")
def get_label_presets(_user: User = Depends(get_current_user)):
    return {
        "presets": PRESET_LABELS_META,
        "styles": PARAMETRIC_STYLES,
    }


@router.get("/search-covers")
async def api_search_covers(
    q: str = Query(""),
    artist: str = Query(""),
    title: str = Query(""),
    album: str = Query(""),
    side: str = Query("front"),
    _user: User = Depends(get_current_user),
):
    target_side = "back" if side == "back" else "front"
    results = await search_cover_art(artist=artist, title=title, album=album, query=q, side=target_side, limit=8)
    return {"results": results, "side": target_side}


@router.get("/songs")
def list_factory_songs(db: Session = Depends(get_db), _user: User = Depends(get_current_user)):
    catalog = load_song_csv()
    rom_stats = get_factory_rom_stats()
    tracks = rom_stats.get("tracks", {})
    unc_info = get_uncensored_not_like_us_info()
    assets = {a.song_number: a for a in db.query(FactoryAsset).all()}

    items = []
    for song in catalog:
        num = song["number"]
        ti = num + 1
        tinfo = tracks.get(ti, {})
        asset = assets.get(num)
        has_front = bool(asset and asset.front_cover_path and (resolve_data_path(asset.front_cover_path) or Path()).is_file())
        has_back = bool(asset and asset.back_cover_path and (resolve_data_path(asset.back_cover_path) or Path()).is_file())
        try:
            lcfg = json.loads(asset.label_config_json) if asset and asset.label_config_json else {}
        except Exception:
            lcfg = {}
        entry = {
            **song,
            "size_bytes": tinfo.get("size_bytes", 0),
            "est_duration_s": tinfo.get("est_duration_s", 0.0),
            "has_front_cover": has_front,
            "has_back_cover": has_back,
            "auto_back": asset.auto_back if asset else True,
            "label_mode": asset.label_mode if asset else "parametric",
            "label_preset_slug": asset.label_preset_slug if asset else None,
            "label_config": lcfg,
            "cover_updated_ts": int(asset.updated_at.timestamp()) if asset and asset.updated_at else 0,
        }
        if num in FACTORY_OVERRIDE_SONGS:
            ov_sum = get_factory_song_overrides_summary(num)
            entry["version_options"] = ov_sum
            if num == 18:
                entry["uncensored_available"] = unc_info["available"]
                entry["uncensored_size_bytes"] = unc_info["size_bytes"]
                entry["uncensored_duration_s"] = unc_info["duration_s"]
        items.append(entry)

    return {
        "songs": items,
        "rom_available": rom_stats["available"],
        "not_like_us_uncensored": unc_info,
        "factory_overrides": get_all_factory_overrides_summary(),
    }


@router.get("/songs/{song_num}/audio")
def stream_factory_audio(
    song_num: int,
    uncensored: bool = Query(False),
    variant: str | None = Query(None),
    _user: User = Depends(get_current_user),
):
    if not (1 <= song_num <= 45):
        raise HTTPException(status_code=404, detail="Chanson d'origine introuvable")
    eff_variant = variant if variant in FACTORY_VERSION_KEYS else ("uncensored" if uncensored else None)
    if eff_variant and song_num in FACTORY_OVERRIDE_SONGS:
        cfg = FACTORY_OVERRIDE_SONGS[song_num]
        if eff_variant != cfg["factory_version"]:
            ov = get_factory_override_info(song_num, eff_variant)
            if not ov.get("available") or not ov.get("mp3_path"):
                raise HTTPException(status_code=404, detail="Version alternative non configurée")
            return FileResponse(ov["mp3_path"], media_type="audio/mpeg")
    p = get_factory_song_audio_path(song_num)
    if p is None or not p.is_file():
        raise HTTPException(status_code=404, detail="Fichier audio introuvable (dump SPI manquant ?)")
    return FileResponse(p, media_type="audio/mpeg")


@router.get("/songs/{song_num}/cover/{side}")
def get_factory_cover(song_num: int, side: str, db: Session = Depends(get_db), _user: User = Depends(get_current_user)):
    if not (1 <= song_num <= 45) or side not in ("front", "back"):
        raise HTTPException(status_code=404, detail="Introuvable")
    catalog = {s["number"]: s for s in load_song_csv()}
    song = catalog[song_num]
    asset = db.get(FactoryAsset, song_num)
    front_p = resolve_data_path(asset.front_cover_path) if asset and asset.front_cover_path else None
    back_p = resolve_data_path(asset.back_cover_path) if asset and asset.back_cover_path else None
    cdir = PRINTABLES_OUT_DIR / "preview_cache" / f"factory_{song_num:02d}"

    if side == "front":
        if front_p and front_p.is_file():
            return FileResponse(front_p, media_type="image/png")
        ph = generate_placeholder_front_cover(song["artist"], song["title"], song_num, cdir / "front_placeholder.png")
        return FileResponse(ph, media_type="image/png")

    # Back cover
    if back_p and back_p.is_file() and not (asset and asset.auto_back):
        return FileResponse(back_p, media_type="image/png")
    if back_p and back_p.is_file() and (asset is None or not asset.auto_back):
        return FileResponse(back_p, media_type="image/png")
    gen = generate_auto_back_cover(
        front_p if (front_p and front_p.is_file()) else None,
        song["artist"],
        song["title"],
        song_num,
        cdir / "back_auto.png",
    )
    return FileResponse(gen, media_type="image/png")


@router.get("/songs/{song_num}/label-preview")
def get_factory_label_preview(song_num: int, db: Session = Depends(get_db), _user: User = Depends(get_current_user)):
    if not (1 <= song_num <= 45):
        raise HTTPException(status_code=404, detail="Introuvable")
    catalog = {s["number"]: s for s in load_song_csv()}
    song = catalog[song_num]
    asset = db.get(FactoryAsset, song_num)
    front_p = resolve_data_path(asset.front_cover_path) if asset and asset.front_cover_path else None
    try:
        lcfg = json.loads(asset.label_config_json) if asset and asset.label_config_json else {}
    except Exception:
        lcfg = {}
    png = render_label_preview_png(
        {
            "song_number": song_num,
            "artist": song["artist"],
            "title": song["title"],
            "front_path": front_p if (front_p and front_p.is_file()) else None,
            "label_mode": asset.label_mode if asset else "parametric",
            "label_preset_slug": asset.label_preset_slug if asset else None,
            "label_config": lcfg,
        },
        vinyl_colour=song.get("vinyl_colour", "black"),
    )
    return Response(content=png, media_type="image/png")


@router.put("/songs/{song_num}/assets")
def update_factory_assets(
    song_num: int,
    body: FactoryAssetUpdate,
    db: Session = Depends(get_db),
    _admin: User = Depends(require_admin),
):
    if not (1 <= song_num <= 45):
        raise HTTPException(status_code=404, detail="Factory song not found")
    asset = _get_or_create_factory_asset(db, song_num)
    if body.auto_back is not None:
        asset.auto_back = body.auto_back
    if body.label_mode is not None:
        asset.label_mode = body.label_mode
    if body.label_preset_slug is not None:
        asset.label_preset_slug = body.label_preset_slug or None
    if body.label_config is not None:
        asset.label_config_json = json.dumps(body.label_config, ensure_ascii=False)
    db.commit()
    db.refresh(asset)
    return {"ok": True, "song_number": song_num}


@router.post("/songs/{song_num}/upload-cover/{side}")
async def upload_factory_cover(
    song_num: int,
    side: str,
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    _admin: User = Depends(require_admin),
):
    if not (1 <= song_num <= 45) or side not in ("front", "back"):
        raise HTTPException(status_code=400, detail="Invalid parameters")
    asset = _get_or_create_factory_asset(db, song_num)
    dst_dir = FACTORY_COVERS_DIR / f"song_{song_num:02d}"
    dst_dir.mkdir(parents=True, exist_ok=True)
    tmp_path = dst_dir / f"{side}_upload.tmp"
    final_path = dst_dir / f"{side}.png"
    try:
        save_upload_limited(file.file, tmp_path, MAX_IMAGE_UPLOAD_BYTES)
        crop_image_to_square(tmp_path, final_path)
    except OverflowError as exc:
        raise HTTPException(status_code=413, detail=str(exc))
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid or unsupported image file")
    finally:
        tmp_path.unlink(missing_ok=True)

    if side == "front":
        asset.front_cover_path = safe_rel_path(final_path)
        palette = extract_cover_palette(final_path)
    else:
        asset.back_cover_path = safe_rel_path(final_path)
        asset.auto_back = False
        palette = None
    db.commit()
    return {"ok": True, "side": side, "palette": palette}


@router.post("/songs/{song_num}/fetch-cover")
async def fetch_factory_cover(
    song_num: int,
    body: FetchCoverBody,
    db: Session = Depends(get_db),
    _admin: User = Depends(require_admin),
):
    if not (1 <= song_num <= 45) or body.side not in ("front", "back"):
        raise HTTPException(status_code=400, detail="Invalid parameters")
    asset = _get_or_create_factory_asset(db, song_num)
    dst_dir = FACTORY_COVERS_DIR / f"song_{song_num:02d}"
    final_path = dst_dir / f"{body.side}.png"
    try:
        await download_cover_from_url(body.url, final_path)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Unable to fetch cover image: {exc}")
    palette = None
    if body.side == "front":
        asset.front_cover_path = safe_rel_path(final_path)
        palette = extract_cover_palette(final_path)
    else:
        asset.back_cover_path = safe_rel_path(final_path)
        asset.auto_back = False
    db.commit()
    return {"ok": True, "side": body.side, "palette": palette}
