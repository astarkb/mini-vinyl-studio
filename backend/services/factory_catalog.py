from __future__ import annotations

import csv
import json
import shutil
import struct
from pathlib import Path
from sqlalchemy.orm import Session

from ..config import (
    DECODED_FACTORY_DIR,
    FACTORY_COVERS_DIR,
    OVERRIDES_DIR,
    SONG_LIST_CSV,
    find_decoded_factory_dirs,
    find_factory_rom_path,
    safe_rel_path,
)
from ..core import tritan_codec as tc
from ..models import FactoryAsset

# Map handcrafted Cairo vector label slugs to all 45 factory song numbers
FACTORY_PRESET_MAP: dict[int, tuple[str, str]] = {
    1: ("song_01", "squabble_up"),
    2: ("song_02", "low_down"),
    3: ("song_03", "every_breath_you_take"),
    4: ("song_04", "message_in_a_bottle"),
    5: ("song_05", "dance_dance"),
    6: ("song_06", "thunder"),
    7: ("song_07", "youngblood"),
    8: ("song_08", "sugar_were_goin_down"),
    9: ("song_09", "brick_house"),
    10: ("song_10", "imagination"),
    11: ("sweet_caroline", "sweet_caroline"),
    12: ("song_12", "abc"),
    13: ("song_13", "sucker"),
    14: ("song_14", "good_vibrations"),
    15: ("song_15", "roar"),
    16: ("song_16", "man_i_feel_like_a_woman"),
    17: ("song_17", "last_friday_night"),
    18: ("not_like_us", "not_like_us"),
    19: ("song_19", "wild_thing"),
    20: ("song_20", "woah"),
    21: ("lola_young_messy", "lola_young_messy"),
    22: ("song_22", "sweet_home_alabama"),
    23: ("delicious", "delicious"),
    24: ("song_24", "walkin_on_the_sun"),
    25: ("song_25", "a_little_too_much"),
    26: ("song_26", "cant_imagine"),
    27: ("song_27", "california_dreamin"),
    28: ("birds_of_a_feather", "birds_of_a_feather"),
    29: ("song_29", "renegades"),
    30: ("song_30", "shake_your_groove_thing"),
    31: ("song_31", "all_star"),
    32: ("song_32", "born_to_be_wild"),
    33: ("song_33", "beautiful_things"),
    34: ("song_34", "ordinary"),
    35: ("song_35", "here_it_goes_again"),
    36: ("song_36", "apt"),
    37: ("song_37", "good_luck_babe"),
    38: ("song_38", "pink_pony_club"),
    39: ("song_39", "down"),
    40: ("song_40", "englishman_in_new_york"),
    41: ("song_41", "if_i_ever_lose_my_faith"),
    42: ("song_42", "centuries"),
    43: ("song_43", "my_songs_know"),
    44: ("song_44", "rock_and_roll_all_nite"),
    45: ("song_45", "super_freak"),
}

_catalog_cache: list[dict] | None = None
_rom_stats_cache: dict | None = None


def load_song_csv() -> list[dict]:
    global _catalog_cache
    if _catalog_cache is not None:
        return _catalog_cache
    rows: list[dict] = []
    with open(SONG_LIST_CSV, newline="", encoding="utf-8") as f:
        for r in csv.DictReader(f):
            num = int(r["number"])
            rows.append(
                {
                    "number": num,
                    "hex": r["hex"].strip().upper(),
                    "artist": r["artist"].strip(),
                    "title": r["title"].strip(),
                    "rarity": r["rarity"].strip() or "Common",
                    "vinyl_colour": r["vinyl_colour"].strip() or "black",
                    "clone_disc_args": r.get("clone_disc_args", "").strip(),
                }
            )
    _catalog_cache = rows
    return rows


def invalidate_factory_rom_cache() -> None:
    global _rom_stats_cache
    _rom_stats_cache = None


def get_factory_rom_stats() -> dict:
    """Parse factory ROM track offsets, sizes, and approximate durations once and cache."""
    global _rom_stats_cache
    rom_path = find_factory_rom_path()
    if rom_path is None:
        return {
            "available": False,
            "rom_path": None,
            "tracks": {},
            "t00_size": 11504,
            "t01_size": 410,
            "factory_end": 0x4E5C27,
        }
    mtime = rom_path.stat().st_mtime
    if _rom_stats_cache is not None and _rom_stats_cache.get("_mtime") == mtime:
        return _rom_stats_cache

    data, entries = tc.load_rom_entries(str(rom_path))
    tracks: dict[int, dict] = {}
    for ti in range(len(entries) - 1):
        ttype, off = entries[ti]
        nxt = entries[ti + 1][1]
        size = max(0, nxt - off)
        song_num = ti - 1  # T02 = Song #1 .. T46 = Song #45
        raw = data[off:nxt]
        dur_s = 0.0
        rate_hz = 24000
        if ti >= 1 and len(raw) >= 6 and (raw[0] & 0xFC) == 0xA8 and raw[1] == 0x00:
            rate_hz = raw[2] * 250
            # Fast estimate from byte size unless cached
            dur_s = round(size * 8.0 / 35500.0, 1)
        tracks[ti] = {
            "track_index": ti,
            "song_number": song_num if ti >= 2 else None,
            "offset": off,
            "end": nxt,
            "size_bytes": size,
            "rate_hz": rate_hz,
            "est_duration_s": dur_s,
        }

    _rom_stats_cache = {
        "_mtime": mtime,
        "available": True,
        "rom_path": str(rom_path),
        "rom_size": len(data),
        "track_count": len(entries) - 1,
        "t00_size": tracks[0]["size_bytes"] if 0 in tracks else 11504,
        "t01_size": tracks[1]["size_bytes"] if 1 in tracks else 410,
        "t02_offset": tracks[2]["offset"] if 2 in tracks else 0x194 + 11504 + 410,
        "t03_offset": tracks[3]["offset"] if 3 in tracks else 0x012D41,
        "factory_end": entries[-1][1],
        "tracks": tracks,
    }
    return _rom_stats_cache


def get_factory_song_audio_path(song_number: int) -> Path | None:
    """Find (or decode on demand) the browser-playable MP3 for a factory song (1..45)."""
    prefix = f"{song_number:02d} - "
    for d in find_decoded_factory_dirs():
        if not d.is_dir():
            continue
        for f in d.iterdir():
            if f.suffix.lower() == ".mp3" and f.name.startswith(prefix):
                return f

    # Auto-decode on demand from factory ROM if available
    rom_path = find_factory_rom_path()
    if rom_path is None:
        return None
    DECODED_FACTORY_DIR.mkdir(parents=True, exist_ok=True)
    catalog = {s["number"]: s for s in load_song_csv()}
    song = catalog.get(song_number)
    if not song:
        return None
    ti = song_number + 1
    data, entries = tc.load_rom_entries(str(rom_path))
    if ti >= len(entries) - 1:
        return None
    raw = data[entries[ti][1] : entries[ti + 1][1]]
    label = tc._safe_filename(f"{song_number:02d} - {song['artist']} - {song['title']}")
    out_mp3 = DECODED_FACTORY_DIR / f"{label}.mp3"
    tc.decode_tritan_to_audio_file(
        raw,
        str(out_mp3),
        metadata={
            "title": song["title"],
            "artist": song["artist"],
            "album": "Mini Vinyl",
            "track": f"{song_number}/45",
        },
    )
    return out_mp3


FACTORY_VERSION_KEYS: tuple[str, ...] = ("censored", "clean_radio", "uncensored")

FACTORY_VERSION_LABELS_FR: dict[str, str] = {
    "censored": "Censurée",
    "clean_radio": "Édition radio",
    "uncensored": "Non censurée",
}

# Factory songs that exist in censored / clean-radio versions on the stock ROM
FACTORY_OVERRIDE_SONGS: dict[int, dict] = {
    2: {
        "song_number": 2,
        "track_index": 3,
        "artist": "Lil Baby",
        "title": "Low Down",
        "factory_version": "censored",
        "factory_duration_s": 30.600,
        "stock_slot_bytes": 132456,
    },
    18: {
        "song_number": 18,
        "track_index": 19,
        "artist": "Kendrick Lamar",
        "title": "Not Like Us",
        "factory_version": "censored",
        "factory_duration_s": 24.048,
        "stock_slot_bytes": 103907,
    },
    20: {
        "song_number": 20,
        "track_index": 21,
        "artist": "Lil Baby",
        "title": "Woah",
        "factory_version": "clean_radio",
        "factory_duration_s": 27.312,
        "stock_slot_bytes": 118184,
    },
    21: {
        "song_number": 21,
        "track_index": 22,
        "artist": "Lola Young",
        "title": "Messy",
        "factory_version": "clean_radio",
        "factory_duration_s": 37.632,
        "stock_slot_bytes": 162376,
    },
}


def find_override_source_path(song_number: int, variant: str) -> Path | None:
    if not OVERRIDES_DIR.is_dir():
        return None
    exts = (".mp3", ".wav", ".flac", ".m4a", ".ogg", ".opus", ".webm")
    for ext in exts:
        p = OVERRIDES_DIR / f"song_{song_number:02d}_{variant}_source{ext}"
        if p.is_file():
            return p
    # Legacy fallback for song_18_source.* -> song 18 uncensored
    if variant == "uncensored":
        for ext in exts:
            p = OVERRIDES_DIR / f"song_{song_number:02d}_source{ext}"
            if p.is_file():
                return p
    return None


def get_factory_override_info(song_number: int, variant: str) -> dict:
    cfg = FACTORY_OVERRIDE_SONGS.get(song_number)
    if not cfg or variant not in FACTORY_VERSION_KEYS:
        return {"available": False, "variant": variant, "is_factory": False}
    rom_stats = get_factory_rom_stats()
    tracks = rom_stats.get("tracks", {})
    ti = song_number + 1
    slot_bytes = tracks[ti]["size_bytes"] if ti in tracks else cfg["stock_slot_bytes"]

    if variant == cfg["factory_version"]:
        return {
            "song_number": song_number,
            "variant": variant,
            "label": FACTORY_VERSION_LABELS_FR[variant],
            "is_factory": True,
            "available": True,
            "trd_path": None,
            "mp3_path": None,
            "size_bytes": slot_bytes,
            "stock_slot_bytes": slot_bytes,
            "in_place_fit": True,
            "duration_s": cfg["factory_duration_s"],
            "source_available": False,
            "source_filename": None,
            "source_duration_s": 0.0,
            "trim_start_s": 0.0,
            "trim_end_s": cfg["factory_duration_s"],
            "source_label": f"{cfg['artist']} - {cfg['title']} ({FACTORY_VERSION_LABELS_FR[variant]})",
            "stats": {},
        }

    meta_path = OVERRIDES_DIR / f"song_{song_number:02d}_{variant}.json"
    trd_path = OVERRIDES_DIR / f"song_{song_number:02d}_{variant}.trd"
    mp3_path = OVERRIDES_DIR / f"song_{song_number:02d}_{variant}.mp3"
    src_path = find_override_source_path(song_number, variant)
    meta = {}
    if meta_path.is_file():
        try:
            meta = json.loads(meta_path.read_text(encoding="utf-8"))
        except Exception:
            meta = {}
    available = trd_path.is_file()
    sz = trd_path.stat().st_size if available else 0
    return {
        "song_number": song_number,
        "variant": variant,
        "label": FACTORY_VERSION_LABELS_FR[variant],
        "is_factory": False,
        "available": available,
        "trd_path": str(trd_path) if available else None,
        "mp3_path": str(mp3_path) if mp3_path.is_file() else None,
        "size_bytes": sz,
        "stock_slot_bytes": slot_bytes,
        "in_place_fit": available and sz <= slot_bytes,
        "duration_s": float(meta.get("duration_s", 0.0)),
        "source_available": src_path is not None,
        "source_filename": src_path.name if src_path is not None else None,
        "source_duration_s": float(meta.get("source_duration_s", 0.0)),
        "trim_start_s": float(meta.get("trim_start_s", 0.0)),
        "trim_end_s": float(meta.get("trim_end_s", cfg["factory_duration_s"])),
        "source_label": meta.get("source_label", f"{cfg['title']} ({FACTORY_VERSION_LABELS_FR[variant]})"),
        "stats": meta.get("stats", {}),
    }


def get_factory_song_overrides_summary(song_number: int) -> dict | None:
    cfg = FACTORY_OVERRIDE_SONGS.get(song_number)
    if not cfg:
        return None
    rom_stats = get_factory_rom_stats()
    tracks = rom_stats.get("tracks", {})
    ti = song_number + 1
    slot_bytes = tracks[ti]["size_bytes"] if ti in tracks else cfg["stock_slot_bytes"]
    variants = {v: get_factory_override_info(song_number, v) for v in FACTORY_VERSION_KEYS}
    return {
        "song_number": song_number,
        "artist": cfg["artist"],
        "title": cfg["title"],
        "factory_version": cfg["factory_version"],
        "factory_version_label": FACTORY_VERSION_LABELS_FR[cfg["factory_version"]],
        "factory_duration_s": cfg["factory_duration_s"],
        "stock_slot_bytes": slot_bytes,
        "variants": variants,
    }


def get_all_factory_overrides_summary() -> list[dict]:
    return [get_factory_song_overrides_summary(n) for n in sorted(FACTORY_OVERRIDE_SONGS.keys())]  # type: ignore[misc]


def parse_project_factory_overrides(raw_json: str | None, legacy_nlu_flag: bool = False) -> dict[int, str]:
    """Return active non-factory version overrides: {song_number: variant}."""
    out: dict[int, str] = {}
    if raw_json:
        try:
            parsed = json.loads(raw_json)
            if isinstance(parsed, dict):
                for k, v in parsed.items():
                    try:
                        snum = int(k)
                    except (TypeError, ValueError):
                        continue
                    cfg = FACTORY_OVERRIDE_SONGS.get(snum)
                    if not cfg:
                        continue
                    if isinstance(v, str) and v in FACTORY_VERSION_KEYS and v != cfg["factory_version"]:
                        out[snum] = v
        except Exception:
            pass
    if legacy_nlu_flag and 18 not in out:
        out[18] = "uncensored"
    return out


def find_nlu_source_path() -> Path | None:
    return find_override_source_path(18, "uncensored")


def get_uncensored_not_like_us_info() -> dict:
    return get_factory_override_info(18, "uncensored")


def seed_initial_factory_assets(db: Session) -> None:
    """Initialize factory song presets and link any local cover art present in DATA_DIR/factory/covers/."""
    for song_num, (_folder_name, preset_slug) in FACTORY_PRESET_MAP.items():
        asset = db.get(FactoryAsset, song_num)
        if asset is None:
            asset = FactoryAsset(
                song_number=song_num,
                label_mode="preset",
                label_preset_slug=preset_slug,
                auto_back=True,
                label_config_json="{}",
            )
            db.add(asset)
        else:
            if not asset.label_preset_slug:
                asset.label_preset_slug = preset_slug
                asset.label_mode = "preset"

        # Link existing covers in DATA_DIR (e.g. factory/covers/song_XX/)
        dst_dir = FACTORY_COVERS_DIR / f"song_{song_num:02d}"
        dst_front = dst_dir / "front.png"
        dst_back = dst_dir / "back.png"
        if dst_front.is_file() and not asset.front_cover_path:
            asset.front_cover_path = safe_rel_path(dst_front)
        if dst_back.is_file() and not asset.back_cover_path:
            asset.back_cover_path = safe_rel_path(dst_back)
            asset.auto_back = False
    db.commit()
