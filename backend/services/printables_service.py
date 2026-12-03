from __future__ import annotations

import asyncio
import hashlib
import io
import ipaddress
import json
import math
import os
import socket
import time
from pathlib import Path
from typing import Any
from urllib.parse import urljoin, urlparse
import cairo
import httpx
from PIL import Image, ImageEnhance, ImageFilter

from ..config import MAX_IMAGE_UPLOAD_BYTES, PRINTABLES_OUT_DIR, resolve_data_path
from ..core import label_presets as lp
from ..core import sleeve_pdf as sp
from .audio_service import crop_image_to_square

PRESET_LABELS_META = [
    {"slug": "squabble_up", "name": "Kendrick Lamar — Squabble Up (GNX)"},
    {"slug": "low_down", "name": "Lil Baby — Low Down (My Turn Deluxe)"},
    {"slug": "every_breath_you_take", "name": "Sting — Every Breath You Take (My Songs)"},
    {"slug": "message_in_a_bottle", "name": "Sting — Message in a Bottle (A&M)"},
    {"slug": "dance_dance", "name": "Fall Out Boy — Dance, Dance (Island)"},
    {"slug": "thunder", "name": "Imagine Dragons — Thunder (Evolve)"},
    {"slug": "youngblood", "name": "5 Seconds of Summer — Youngblood (Rayures)"},
    {"slug": "sugar_were_goin_down", "name": "Fall Out Boy — Sugar, We're Goin Down (Island)"},
    {"slug": "brick_house", "name": "Commodores — Brick House (Motown)"},
    {"slug": "imagination", "name": "Shawn Mendes — Imagination (Handwritten)"},
    {"slug": "sweet_caroline", "name": "Neil Diamond — Sweet Caroline (UNI 1969)"},
    {"slug": "abc", "name": "The Jackson 5 — ABC (Motown)"},
    {"slug": "sucker", "name": "Jonas Brothers — Sucker (Republic)"},
    {"slug": "good_vibrations", "name": "The Beach Boys — Good Vibrations (Brother)"},
    {"slug": "roar", "name": "Katy Perry — Roar (PRISM)"},
    {"slug": "man_i_feel_like_a_woman", "name": "Shania Twain — Man! I Feel Like a Woman! (Mercury)"},
    {"slug": "last_friday_night", "name": "Katy Perry — Last Friday Night (Teenage Dream)"},
    {"slug": "not_like_us", "name": "Kendrick Lamar — Not Like Us (Crimson)"},
    {"slug": "wild_thing", "name": "The Troggs — Wild Thing (Fontana)"},
    {"slug": "woah", "name": "Lil Baby — Woah (My Turn Or)"},
    {"slug": "lola_young_messy", "name": "Lola Young — Messy (Crème & Rouge)"},
    {"slug": "sweet_home_alabama", "name": "Lynyrd Skynyrd — Sweet Home Alabama (MCA)"},
    {"slug": "delicious", "name": "Nick Jonas — Delicious (Spaceman)"},
    {"slug": "walkin_on_the_sun", "name": "Smash Mouth — Walkin' On The Sun (Interscope)"},
    {"slug": "a_little_too_much", "name": "Shawn Mendes — A Little Too Much (Bleu)"},
    {"slug": "cant_imagine", "name": "Shawn Mendes — Can't Imagine (Wonder)"},
    {"slug": "california_dreamin", "name": "The Mamas & the Papas — California Dreamin' (Dunhill)"},
    {"slug": "birds_of_a_feather", "name": "Billie Eilish — Birds of a Feather (Océan)"},
    {"slug": "renegades", "name": "X Ambassadors — Renegades (VHS)"},
    {"slug": "shake_your_groove_thing", "name": "Peaches & Herb — Shake Your Groove Thing (Polydor)"},
    {"slug": "all_star", "name": "Smash Mouth — All Star (Astro Lounge)"},
    {"slug": "born_to_be_wild", "name": "Steppenwolf — Born to Be Wild (Dunhill)"},
    {"slug": "beautiful_things", "name": "Benson Boone — Beautiful Things (Warner)"},
    {"slug": "ordinary", "name": "Alex Warren — Ordinary (Atlantic)"},
    {"slug": "here_it_goes_again", "name": "OK Go — Here It Goes Again (Capitol)"},
    {"slug": "apt", "name": "ROSÉ & Bruno Mars — APT. (Rose & Noir)"},
    {"slug": "good_luck_babe", "name": "Chappell Roan — Good Luck, Babe! (Island)"},
    {"slug": "pink_pony_club", "name": "Chappell Roan — Pink Pony Club (Island)"},
    {"slug": "down", "name": "Marian Hill — Down (Or & Noir)"},
    {"slug": "englishman_in_new_york", "name": "Sting — Englishman in New York (A&M)"},
    {"slug": "if_i_ever_lose_my_faith", "name": "Sting — If I Ever Lose My Faith in You (A&M)"},
    {"slug": "centuries", "name": "Fall Out Boy — Centuries (Island)"},
    {"slug": "my_songs_know", "name": "Fall Out Boy — My Songs Know What You Did in the Dark"},
    {"slug": "rock_and_roll_all_nite", "name": "KISS — Rock and Roll All Nite (Casablanca)"},
    {"slug": "super_freak", "name": "Rick James — Super Freak (Gordy)"},
    {"slug": "angine_vol1", "name": "Angine de Poitrine — Vol. 1 (Pois & Or)"},
    {"slug": "angine_vol2", "name": "Angine de Poitrine — Vol. II (Nuit & Pyramide)"},
]

PARAMETRIC_STYLES = [
    {"id": "classic", "name": "Classique Uni"},
    {"id": "retro_stripe", "name": "Bande Rétro 70s"},
    {"id": "modern_dark", "name": "Sombre Moderne"},
    {"id": "split_color", "name": "Bicolore Vinyle"},
]


def _hex_to_rgb01(hex_str: str, fallback: tuple[float, float, float] = (0.14, 0.16, 0.20)) -> tuple[float, float, float]:
    s = (hex_str or "").strip().lstrip("#")
    if len(s) == 6:
        try:
            return (int(s[0:2], 16) / 255.0, int(s[2:4], 16) / 255.0, int(s[4:6], 16) / 255.0)
        except ValueError:
            pass
    return fallback


def _rgb01_to_hex(rgb: tuple[float, float, float]) -> str:
    return "#{:02x}{:02x}{:02x}".format(
        max(0, min(255, int(round(rgb[0] * 255)))),
        max(0, min(255, int(round(rgb[1] * 255)))),
        max(0, min(255, int(round(rgb[2] * 255)))),
    )


def _luminance(rgb: tuple[float, float, float]) -> float:
    return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]


def extract_cover_palette(image_path: Path | None) -> dict[str, str]:
    """Extract a cohesive bg / accent / text hex palette from an album cover."""
    if image_path is None or not image_path.is_file():
        return {"bg_color": "#1c2028", "accent_color": "#e5a93c", "text_color": "#f5f5f5"}
    try:
        with Image.open(image_path) as im:
            small = im.convert("RGB").resize((48, 48), Image.Resampling.BILINEAR)
            quant = small.quantize(colors=6, method=Image.Quantize.MEDIANCUT)
            palette = quant.getpalette() or []
            counts = sorted(quant.getcolors() or [], reverse=True)
            colors: list[tuple[float, float, float]] = []
            for _cnt, idx in counts[:6]:
                r, g, b = palette[idx * 3 : idx * 3 + 3]
                colors.append((r / 255.0, g / 255.0, b / 255.0))
            if not colors:
                return {"bg_color": "#1c2028", "accent_color": "#e5a93c", "text_color": "#f5f5f5"}
            bg = colors[0]
            # Pick the most vivid/contrasting second color as accent
            accent = colors[0]
            best_score = -1.0
            for c in colors:
                sat = max(c) - min(c)
                dist = sum(abs(c[i] - bg[i]) for i in range(3))
                score = sat * 1.4 + dist
                if score > best_score:
                    best_score = score
                    accent = c
            if best_score < 0.25:
                accent = (0.92, 0.72, 0.24) if _luminance(bg) < 0.5 else (0.12, 0.12, 0.14)
            text = (0.96, 0.96, 0.97) if _luminance(bg) < 0.52 else (0.09, 0.09, 0.10)
            return {
                "bg_color": _rgb01_to_hex(bg),
                "accent_color": _rgb01_to_hex(accent),
                "text_color": _rgb01_to_hex(text),
            }
    except Exception:
        return {"bg_color": "#1c2028", "accent_color": "#e5a93c", "text_color": "#f5f5f5"}


_mb_last_call = 0.0
_mb_lock = asyncio.Lock()


async def _musicbrainz_search_releases(client: httpx.AsyncClient, query: str, limit: int = 25) -> list[dict]:
    """Rate-limited MusicBrainz release search with automatic retry on 503."""
    global _mb_last_call
    for attempt in range(3):
        async with _mb_lock:
            wait = 1.15 - (time.monotonic() - _mb_last_call)
            if wait > 0:
                await asyncio.sleep(wait)
            _mb_last_call = time.monotonic()
            resp = await client.get(
                "https://musicbrainz.org/ws/2/release/",
                params={"query": query, "fmt": "json", "limit": limit},
            )
        if resp.status_code == 200:
            return resp.json().get("releases", [])
        if resp.status_code in (429, 503):
            await asyncio.sleep(1.2 * (attempt + 1))
            continue
        break
    return []


def _to_https(url: str) -> str:
    return url.replace("http://", "https://", 1) if url.startswith("http://") else url


async def search_cover_art(
    artist: str = "",
    title: str = "",
    album: str = "",
    query: str = "",
    side: str = "front",
    limit: int = 8,
) -> list[dict]:
    """
    Search official album covers:
      - side == 'front': iTunes Search API (album entity prioritized, then song entity) for 1000x1000 covers.
      - side == 'back': MusicBrainz release search (Vinyl/CD prioritized) + Cover Art Archive real 'Back' scans.
    Uses album name when available!
    """
    q = query.strip()
    if not q:
        if album.strip():
            q = f"{artist} {album}".strip()
        else:
            q = f"{artist} {title}".strip()
    if not q:
        return []

    results: list[dict] = []
    seen_urls: set[str] = set()
    headers = {"User-Agent": "MiniVinylStudio/1.0"}

    if side == "back":
        try:
            async with httpx.AsyncClient(timeout=15.0, follow_redirects=True, headers=headers) as client:
                releases = await _musicbrainz_search_releases(client, q, limit=25)
                if releases:

                    def _fmt_score(rel: dict) -> int:
                        fmts = " ".join((m.get("format") or "") for m in rel.get("media", [])).lower()
                        if "vinyl" in fmts:
                            return 0
                        if "cd" in fmts:
                            return 1
                        return 2

                    releases.sort(key=_fmt_score)

                    async def _fetch_caa(rel: dict) -> list[dict]:
                        mbid = rel.get("id")
                        if not mbid:
                            return []
                        try:
                            cr = await client.get(f"https://coverartarchive.org/release/{mbid}")
                            if cr.status_code != 200:
                                return []
                            imgs = cr.json().get("images", [])
                            rel_title = rel.get("title") or ""
                            credits = rel.get("artist-credit") or []
                            rel_artist = "".join(
                                (c.get("name") or "") + (c.get("joinphrase") or "")
                                for c in credits
                                if isinstance(c, dict)
                            ).strip()
                            fmts = ", ".join(
                                sorted({m.get("format") for m in rel.get("media", []) if m.get("format")})
                            )
                            found: list[dict] = []
                            for img in imgs:
                                types = img.get("types") or []
                                is_back = bool(img.get("back")) or ("Back" in types)
                                is_secondary = any(t in types for t in ("Tray", "Booklet", "Medium"))
                                if not (is_back or is_secondary):
                                    continue
                                full_u = _to_https(img.get("image") or "")
                                thumbs = img.get("thumbnails") or {}
                                prev_u = _to_https(thumbs.get("500") or thumbs.get("large") or thumbs.get("250") or full_u)
                                if not full_u:
                                    continue
                                found.append(
                                    {
                                        "url": full_u,
                                        "preview_url": prev_u,
                                        "artist": rel_artist,
                                        "title": rel_title,
                                        "album": fmts or "Release",
                                        "source": "Cover Art Archive (Dos)" if is_back else f"Cover Art Archive ({', '.join(types)})",
                                        "_priority": 0 if is_back else 1,
                                    }
                                )
                            return found
                        except Exception:
                            return []

                    batches = await asyncio.gather(*(_fetch_caa(rel) for rel in releases[:16]))
                    all_found = [item for sub in batches for item in sub]
                    all_found.sort(key=lambda x: x["_priority"])
                    for item in all_found:
                        if item["url"] in seen_urls:
                            continue
                        seen_urls.add(item["url"])
                        item.pop("_priority", None)
                        results.append(item)
                        if len(results) >= limit:
                            break
        except Exception:
            pass
        return results

    # Front cover search via iTunes (album entity first, then song entity)
    try:
        async with httpx.AsyncClient(timeout=12.0, follow_redirects=True, headers=headers) as client:
            for entity in ("album", "song"):
                if len(results) >= limit:
                    break
                resp = await client.get(
                    "https://itunes.apple.com/search",
                    params={"term": q, "media": "music", "entity": entity, "limit": limit},
                )
                if resp.status_code != 200:
                    continue
                for item in resp.json().get("results", []):
                    art100 = item.get("artworkUrl100") or ""
                    if not art100:
                        continue
                    art_hi = art100.replace("100x100bb", "1000x1000bb")
                    art_preview = art100.replace("100x100bb", "300x300bb")
                    if art_hi in seen_urls:
                        continue
                    seen_urls.add(art_hi)
                    results.append(
                        {
                            "url": art_hi,
                            "preview_url": art_preview,
                            "artist": item.get("artistName", ""),
                            "title": item.get("collectionName") or item.get("trackName") or "",
                            "album": item.get("collectionName", ""),
                            "source": "iTunes Album" if entity == "album" else "iTunes Single",
                        }
                    )
                    if len(results) >= limit:
                        break
    except Exception:
        pass
    return results


def _validate_public_http_url(raw_url: str) -> str:
    """Validate that `raw_url` uses HTTP(S) on standard ports and resolves exclusively to public global IPs."""
    url = (raw_url or "").strip()
    parsed = urlparse(url)
    if parsed.scheme not in ("https", "http") or not parsed.hostname:
        raise ValueError("Invalid image URL")
    if parsed.username or parsed.password:
        raise ValueError("Credentials in image URLs are not allowed")
    if parsed.port not in (None, 80, 443):
        raise ValueError("Non-standard ports are not allowed for image URLs")

    host = parsed.hostname
    try:
        infos = socket.getaddrinfo(host, parsed.port or (443 if parsed.scheme == "https" else 80), proto=socket.IPPROTO_TCP)
    except socket.gaierror as exc:
        raise ValueError(f"Unable to resolve image host '{host}'") from exc
    if not infos:
        raise ValueError(f"Unable to resolve image host '{host}'")

    for info in infos:
        ip_str = info[4][0]
        ip_obj = ipaddress.ip_address(ip_str)
        if (
            ip_obj.is_private
            or ip_obj.is_loopback
            or ip_obj.is_link_local
            or ip_obj.is_multicast
            or ip_obj.is_reserved
            or ip_obj.is_unspecified
        ):
            raise ValueError("Private or local network URLs are not allowed")
    return url


async def download_cover_from_url(url: str, dst_path: Path) -> Path:
    current_url = await asyncio.to_thread(_validate_public_http_url, url)
    headers = {"User-Agent": "MiniVinylStudio/1.0"}
    raw_path = dst_path.with_suffix(".dl")
    raw_path.parent.mkdir(parents=True, exist_ok=True)

    try:
        async with httpx.AsyncClient(timeout=20.0, follow_redirects=False, headers=headers) as client:
            for _hop in range(5):
                async with client.stream("GET", current_url) as resp:
                    if resp.status_code in (301, 302, 303, 307, 308):
                        loc = resp.headers.get("location")
                        if not loc:
                            raise ValueError("Redirect missing Location header")
                        next_url = urljoin(current_url, loc)
                        current_url = await asyncio.to_thread(_validate_public_http_url, next_url)
                        continue

                    resp.raise_for_status()
                    total = 0
                    with open(raw_path, "wb") as f:
                        async for chunk in resp.aiter_bytes(65536):
                            total += len(chunk)
                            if total > MAX_IMAGE_UPLOAD_BYTES:
                                raise ValueError(
                                    f"Remote image exceeds maximum allowed size ({MAX_IMAGE_UPLOAD_BYTES // (1024 * 1024)} MB)"
                                )
                            f.write(chunk)
                    break
            else:
                raise ValueError("Too many redirects while downloading image")

        return crop_image_to_square(raw_path, dst_path)
    finally:
        raw_path.unlink(missing_ok=True)


def generate_placeholder_front_cover(artist: str, title: str, song_number: int, out_path: Path) -> Path:
    """Clean dark vinyl placeholder front cover when no artwork has been uploaded yet."""
    size = 1000
    surf = cairo.ImageSurface(cairo.FORMAT_ARGB32, size, size)
    ctx = cairo.Context(surf)

    pat = cairo.LinearGradient(0, 0, size, size)
    pat.add_color_stop_rgb(0.0, 0.11, 0.12, 0.15)
    pat.add_color_stop_rgb(1.0, 0.05, 0.06, 0.08)
    ctx.set_source(pat)
    ctx.paint()

    # Subtle vinyl disc silhouette
    ctx.set_source_rgba(1, 1, 1, 0.04)
    ctx.arc(size * 0.5, size * 0.45, 310, 0, 2 * math.pi)
    ctx.fill()
    ctx.set_source_rgba(0.90, 0.66, 0.24, 0.85)
    ctx.arc(size * 0.5, size * 0.45, 115, 0, 2 * math.pi)
    ctx.fill()
    ctx.set_source_rgb(0.07, 0.08, 0.10)
    ctx.arc(size * 0.5, size * 0.45, 16, 0, 2 * math.pi)
    ctx.fill()

    def _fit_text(text: str, y: float, max_w: float, sz: float, col: tuple[float, float, float], bold: bool = True):
        ctx.save()
        ctx.select_font_face("Sans", cairo.FONT_SLANT_NORMAL, cairo.FONT_WEIGHT_BOLD if bold else cairo.FONT_WEIGHT_NORMAL)
        ctx.set_font_size(sz)
        ext = ctx.text_extents(text)
        sc = min(1.0, max_w / ext.width) if ext.width > 0 else 1.0
        ctx.translate(size / 2.0, y)
        ctx.scale(sc, sc)
        ctx.set_source_rgb(*col)
        ctx.move_to(-(ext.x_bearing + ext.width / 2.0), -(ext.y_bearing + ext.height / 2.0))
        ctx.show_text(text)
        ctx.restore()

    _fit_text(artist.upper(), 820, 840, 44, (0.76, 0.78, 0.82), bold=False)
    _fit_text(title, 895, 860, 56, (0.97, 0.97, 0.98), bold=True)

    out_path.parent.mkdir(parents=True, exist_ok=True)
    surf.write_to_png(str(out_path))
    return out_path


def generate_auto_back_cover(
    front_path: Path | None,
    artist: str,
    title: str,
    song_number: int,
    out_path: Path,
    album: str = "",
) -> Path:
    """Generate a polished vinyl back cover harmonized with the front artwork."""
    size = 1200
    palette = extract_cover_palette(front_path)
    bg_rgb = _hex_to_rgb01(palette["bg_color"])
    acc_rgb = _hex_to_rgb01(palette["accent_color"])

    # Create blurred darkened backdrop from front cover if available
    if front_path and front_path.is_file():
        with Image.open(front_path) as im:
            base = im.convert("RGB").resize((size, size), Image.Resampling.LANCZOS)
            base = base.filter(ImageFilter.GaussianBlur(radius=42))
            base = ImageEnhance.Brightness(base).enhance(0.32)
            base = ImageEnhance.Color(base).enhance(0.85)
    else:
        r, g, b = (int(bg_rgb[0] * 140), int(bg_rgb[1] * 140), int(bg_rgb[2] * 140))
        base = Image.new("RGB", (size, size), (max(18, r), max(18, g), max(22, b)))

    buf = io.BytesIO()
    base.save(buf, format="PNG")
    buf.seek(0)
    bg_surf = cairo.ImageSurface.create_from_png(buf)

    surf = cairo.ImageSurface(cairo.FORMAT_ARGB32, size, size)
    ctx = cairo.Context(surf)
    ctx.set_source_surface(bg_surf, 0, 0)
    ctx.paint()

    # Subtle inner border frame
    ctx.set_source_rgba(1, 1, 1, 0.22)
    ctx.set_line_width(3.0)
    ctx.rectangle(64, 64, size - 128, size - 128)
    ctx.stroke()

    # Accent top rule
    ctx.set_source_rgba(*acc_rgb, 0.90)
    ctx.rectangle(64, 64, size - 128, 12)
    ctx.fill()

    def _draw_text(
        text: str,
        x: float,
        y: float,
        max_w: float,
        sz: float,
        color: tuple[float, float, float],
        bold: bool = False,
        align: str = "left",
        alpha: float = 1.0,
    ):
        ctx.save()
        ctx.select_font_face("Sans", cairo.FONT_SLANT_NORMAL, cairo.FONT_WEIGHT_BOLD if bold else cairo.FONT_WEIGHT_NORMAL)
        ctx.set_font_size(sz)
        ext = ctx.text_extents(text)
        sc = min(1.0, max_w / ext.width) if ext.width > 0 else 1.0
        ctx.set_source_rgba(*color, alpha)
        ctx.translate(x, y)
        ctx.scale(sc, sc)
        if align == "center":
            tx = -(ext.x_bearing + ext.width / 2.0)
        elif align == "right":
            tx = -(ext.x_bearing + ext.width)
        else:
            tx = -ext.x_bearing
        ctx.move_to(tx, 0)
        ctx.show_text(text)
        ctx.restore()

    white = (0.96, 0.96, 0.97)
    muted = (0.78, 0.80, 0.84)

    # Top catalog header
    _draw_text("ÉDITION VINYLE MINIATURE", 110, 152, 620, 28, acc_rgb, bold=True)
    _draw_text("33⅓ RPM  •  STÉRÉO", size - 110, 152, 420, 26, muted, bold=True, align="right")

    # Small framed front thumbnail on upper-left + Artist/Title
    if front_path and front_path.is_file():
        with Image.open(front_path) as fim:
            th = fim.convert("RGB").resize((240, 240), Image.Resampling.LANCZOS)
            tbuf = io.BytesIO()
            th.save(tbuf, format="PNG")
            tbuf.seek(0)
            th_surf = cairo.ImageSurface.create_from_png(tbuf)
        ctx.save()
        ctx.set_source_surface(th_surf, 110, 220)
        ctx.paint()
        ctx.set_source_rgba(1, 1, 1, 0.35)
        ctx.set_line_width(3.0)
        ctx.rectangle(110, 220, 240, 240)
        ctx.stroke()
        ctx.restore()
        text_x = 390
        text_w = size - 110 - text_x
    else:
        text_x = 110
        text_w = size - 220

    _draw_text(artist.upper(), text_x, 295, text_w, 46, acc_rgb, bold=True)
    _draw_text(title, text_x, 375, text_w, 60, white, bold=True)
    if album:
        _draw_text(album, text_x, 435, text_w, 32, muted, bold=False)

    # Tracklist section
    ctx.set_source_rgba(1, 1, 1, 0.16)
    ctx.set_line_width(2.0)
    ctx.move_to(110, 540)
    ctx.line_to(size - 110, 540)
    ctx.stroke()

    _draw_text("FACE A", 110, 610, 300, 34, acc_rgb, bold=True)
    _draw_text(title, 110, 675, size - 260, 42, white, bold=True)
    _draw_text(f"Interprété par {artist}", 110, 725, size - 260, 28, muted, bold=False)

    # Bottom decorative vinyl barcode (right) & credits (left)
    bx, by, bw, bh = size - 340, size - 260, 220, 130
    ctx.set_source_rgb(0.96, 0.96, 0.96)
    ctx.rectangle(bx, by, bw, bh)
    ctx.fill()
    hbytes = hashlib.sha256(f"{artist}:{title}".encode()).digest()
    ctx.set_source_rgb(0.06, 0.06, 0.06)
    xcur = bx + 18
    for i in range(42):
        w_bar = 2 + (hbytes[i % len(hbytes)] >> (i % 4) & 3)
        if i % 2 == 0 and xcur + w_bar < bx + bw - 18:
            ctx.rectangle(xcur, by + 16, w_bar, bh - 44)
            ctx.fill()
        xcur += w_bar + 2
    code_digits = int.from_bytes(hbytes[:4], "big") % 100000
    _draw_text(f"0 60240 {code_digits:05d} 9", bx + bw / 2, by + bh - 10, bw - 20, 20, (0.08, 0.08, 0.08), bold=True, align="center")

    _draw_text("MINI VINYL EDITION", 110, size - 195, 620, 28, white, bold=True, alpha=0.85)
    _draw_text(
        "AUDIO HAUTE FIDÉLITÉ  •  STÉRÉO  •  33⅓ RPM",
        110,
        size - 152,
        680,
        22,
        muted,
        bold=False,
        alpha=0.80,
    )

    out_path.parent.mkdir(parents=True, exist_ok=True)
    surf.write_to_png(str(out_path))
    return out_path


# ---------------------------------------------------------------------------
# Parametric & Cover-Art Vinyl Center Label Renderers (Ø 14.3 mm around 0,0)
# ---------------------------------------------------------------------------

def draw_parametric_label(
    ctx: cairo.Context,
    r_cut: float,
    r_bleed: float,
    artist: str,
    title: str,
    song_number: int,
    config: dict[str, Any],
    front_path: Path | None = None,
) -> bool:
    """Draw a vector parametric or cover-art center label. Returns is_dark_edge."""
    mode = config.get("label_mode") or "parametric"
    style = config.get("style") or "classic"
    palette = extract_cover_palette(front_path)
    bg_rgb = _hex_to_rgb01(config.get("bg_color") or palette["bg_color"])
    acc_rgb = _hex_to_rgb01(config.get("accent_color") or palette["accent_color"])
    txt_rgb = _hex_to_rgb01(config.get("text_color") or palette["text_color"])
    side_txt = (config.get("side") or "FACE A").strip()
    rpm_txt = (config.get("rpm") or "33⅓ RPM").strip()

    is_dark = _luminance(bg_rgb) < 0.45

    if mode == "cover_art" and front_path and front_path.is_file():
        with Image.open(front_path) as im:
            sq = im.convert("RGB").resize((420, 420), Image.Resampling.LANCZOS)
            buf = io.BytesIO()
            sq.save(buf, format="PNG")
            buf.seek(0)
            csurf = cairo.ImageSurface.create_from_png(buf)
        ctx.save()
        scale = lp.mm(2.0 * r_bleed) / 420.0
        ctx.translate(lp.mm(-r_bleed), lp.mm(-r_bleed))
        ctx.scale(scale, scale)
        ctx.set_source_surface(csurf, 0, 0)
        ctx.get_source().set_filter(cairo.FILTER_BEST)
        ctx.paint()
        ctx.restore()
        # Subtle outer vignette & ring for crisp vinyl label finish
        ctx.set_source_rgba(1, 1, 1, 0.35)
        ctx.set_line_width(0.32)
        ctx.arc(0, 0, lp.mm(6.55), 0, 2 * math.pi)
        ctx.stroke()
        lp.draw_pressing_ring_and_spindle(ctx, dark_bg=is_dark)
        return is_dark

    if style == "modern_dark":
        # Deep matte charcoal radial base with cover-extracted accent ring
        pat = cairo.RadialGradient(0, 0, lp.mm(0.8), 0, 0, lp.mm(r_bleed))
        pat.add_color_stop_rgb(0.0, 0.16, 0.17, 0.20)
        pat.add_color_stop_rgb(0.75, 0.09, 0.10, 0.12)
        pat.add_color_stop_rgb(1.0, 0.06, 0.06, 0.08)
        ctx.set_source(pat)
        ctx.arc(0, 0, lp.mm(r_bleed), 0, 2 * math.pi)
        ctx.fill()

        ctx.set_source_rgba(*acc_rgb, 0.85)
        ctx.set_line_width(0.55)
        ctx.arc(0, 0, lp.mm(6.48), 0, 2 * math.pi)
        ctx.stroke()

        white = (0.96, 0.96, 0.97)
        lp.draw_centered_text(ctx, artist.upper(), 0.0, -3.10, 9.6, "Sans", 3.35, acc_rgb, bold=True)
        lp.draw_centered_text(ctx, side_txt, -4.15, 0.0, 3.3, "Sans", 2.00, white, bold=True)
        lp.draw_centered_text(ctx, rpm_txt, 4.15, 0.0, 3.3, "Sans", 1.90, acc_rgb, bold=True)
        lp.draw_centered_text(ctx, title.upper(), 0.0, 2.95, 9.6, "Sans", 3.75, white, bold=True)
        lp.draw_pressing_ring_and_spindle(ctx, dark_bg=True)
        return True

    if style == "retro_stripe":
        ctx.set_source_rgb(*bg_rgb)
        ctx.arc(0, 0, lp.mm(r_bleed), 0, 2 * math.pi)
        ctx.fill()

        # Three retro horizontal stripes across upper band
        band_y = -4.05
        stripe_cols = [
            acc_rgb,
            tuple(min(1.0, c * 0.75 + 0.25) for c in acc_rgb),
            tuple(max(0.0, c * 0.65) for c in acc_rgb),
        ]
        for idx, scol in enumerate(stripe_cols):
            ctx.set_source_rgb(*scol)
            ctx.rectangle(lp.mm(-r_bleed), lp.mm(band_y - 0.95 + idx * 0.48), lp.mm(2 * r_bleed), lp.mm(0.48))
            ctx.fill()

        # Center crest box on band
        ctx.set_source_rgb(0.08, 0.08, 0.09)
        ctx.rectangle(lp.mm(-1.85), lp.mm(band_y - 1.05), lp.mm(3.7), lp.mm(1.85))
        ctx.fill()
        lp.draw_centered_text(ctx, "HI-FI", 0.0, band_y - 0.12, 3.2, "Sans", 3.1, (0.97, 0.95, 0.90), bold=True)

        lp.draw_centered_text(ctx, side_txt, -4.10, -0.40, 3.4, "Sans", 2.00, txt_rgb, bold=True)
        lp.draw_centered_text(ctx, rpm_txt, 4.10, -0.40, 3.4, "Sans", 1.90, txt_rgb, bold=True)
        lp.draw_centered_text(ctx, artist.upper(), 0.0, 2.25, 9.6, "Sans", 3.20, txt_rgb, bold=True)
        lp.draw_centered_text(ctx, title.upper(), 0.0, 3.85, 8.8, "Sans", 3.10, acc_rgb if not is_dark else txt_rgb, bold=True)
        lp.draw_pressing_ring_and_spindle(ctx, dark_bg=is_dark)
        return is_dark

    if style == "split_color":
        # Upper half accent, lower half bg
        ctx.set_source_rgb(*bg_rgb)
        ctx.arc(0, 0, lp.mm(r_bleed), 0, 2 * math.pi)
        ctx.fill()
        ctx.set_source_rgb(*acc_rgb)
        ctx.rectangle(lp.mm(-r_bleed), lp.mm(-r_bleed), lp.mm(2 * r_bleed), lp.mm(r_bleed))
        ctx.fill()
        # Crisp horizon divider
        ctx.set_source_rgb(0.08, 0.08, 0.09)
        ctx.set_line_width(0.48)
        ctx.move_to(lp.mm(-r_bleed), 0)
        ctx.line_to(lp.mm(r_bleed), 0)
        ctx.stroke()

        top_txt = (0.97, 0.97, 0.98) if _luminance(acc_rgb) < 0.52 else (0.08, 0.08, 0.09)
        lp.draw_centered_text(ctx, artist.upper(), 0.0, -3.20, 9.6, "Sans", 3.45, top_txt, bold=True)
        lp.draw_centered_text(ctx, side_txt, -4.15, -1.10, 3.2, "Sans", 1.85, top_txt, bold=True)
        lp.draw_centered_text(ctx, rpm_txt, 4.15, -1.10, 3.2, "Sans", 1.80, top_txt, bold=True)
        lp.draw_centered_text(ctx, title.upper(), 0.0, 2.85, 9.6, "Sans", 3.65, txt_rgb, bold=True)
        lp.draw_pressing_ring_and_spindle(ctx, dark_bg=is_dark)
        return is_dark

    # Default: "classic" (solid + double outer vinyl border ring)
    ctx.set_source_rgb(*bg_rgb)
    ctx.arc(0, 0, lp.mm(r_bleed), 0, 2 * math.pi)
    ctx.fill()

    ctx.set_source_rgb(*acc_rgb)
    ctx.set_line_width(0.62)
    ctx.arc(0, 0, lp.mm(6.55), 0, 2 * math.pi)
    ctx.stroke()
    ctx.set_line_width(0.24)
    ctx.arc(0, 0, lp.mm(6.14), 0, 2 * math.pi)
    ctx.stroke()

    lp.draw_centered_text(ctx, artist.upper(), 0.0, -3.10, 9.6, "Sans", 3.40, txt_rgb, bold=True)
    lp.draw_centered_text(ctx, side_txt, -4.15, 0.0, 3.3, "Sans", 2.00, txt_rgb, bold=True)
    lp.draw_centered_text(ctx, rpm_txt, 4.15, 0.0, 3.3, "Sans", 1.90, txt_rgb, bold=True)
    lp.draw_centered_text(ctx, title.upper(), 0.0, 2.85, 9.6, "Sans", 3.65, acc_rgb if abs(_luminance(acc_rgb) - _luminance(bg_rgb)) > 0.22 else txt_rgb, bold=True)
    lp.draw_pressing_ring_and_spindle(ctx, dark_bg=is_dark)
    return is_dark


def _draw_sticker_spec(
    ctx: cairo.Context,
    spec: dict[str, Any],
    cx_mm: float,
    cy_mm: float,
    diameter_mm: float = lp.DEFAULT_DIAMETER_MM,
    bleed_mm: float = lp.DEFAULT_BLEED_MM,
    show_cut_guides: bool = True,
) -> None:
    r_cut = diameter_mm / 2.0
    r_bleed = r_cut + bleed_mm
    art_scale = diameter_mm / 14.30

    ctx.save()
    ctx.translate(lp.mm(cx_mm), lp.mm(cy_mm))

    ctx.save()
    ctx.arc(0, 0, lp.mm(r_bleed), 0, 2 * math.pi)
    ctx.clip()
    ctx.scale(art_scale, art_scale)

    label_mode = spec.get("label_mode") or "parametric"
    preset_slug = spec.get("label_preset_slug")
    if label_mode == "preset" and preset_slug in lp.LABEL_REGISTRY:
        renderer, is_dark_edge = lp.LABEL_REGISTRY[preset_slug]
        renderer(ctx, 14.30 / 2.0, r_bleed / art_scale)
    else:
        cfg = dict(spec.get("label_config") or {})
        cfg["label_mode"] = label_mode
        is_dark_edge = draw_parametric_label(
            ctx,
            14.30 / 2.0,
            r_bleed / art_scale,
            artist=spec.get("artist", ""),
            title=spec.get("title", ""),
            song_number=int(spec.get("song_number", 1)),
            config=cfg,
            front_path=spec.get("front_path"),
        )
    ctx.restore()

    if show_cut_guides:
        # Fine cut circle at exact diameter_mm
        ctx.save()
        if is_dark_edge:
            ctx.set_source_rgba(0.82, 0.82, 0.82, 0.55)
        else:
            ctx.set_source_rgba(0.32, 0.32, 0.32, 0.50)
        ctx.set_line_width(0.24)
        ctx.arc(0, 0, lp.mm(r_cut), 0, 2 * math.pi)
        ctx.stroke()
        ctx.restore()

        # 4 external alignment ticks (N/S/E/W)
        ctx.save()
        ctx.set_source_rgb(0.10, 0.10, 0.10)
        ctx.set_line_width(0.35)
        t0 = r_bleed + 0.30
        t1 = r_bleed + 1.25
        for ang in (0.0, math.pi / 2.0, math.pi, 3.0 * math.pi / 2.0):
            c, s = math.cos(ang), math.sin(ang)
            ctx.move_to(lp.mm(t0 * c), lp.mm(t0 * s))
            ctx.line_to(lp.mm(t1 * c), lp.mm(t1 * s))
        ctx.stroke()
        ctx.restore()

    ctx.restore()


def render_label_preview_png(spec: dict[str, Any], vinyl_colour: str = "black") -> bytes:
    """Render a crisp 380x380 PNG preview of the circular label centered on a grooved vinyl disc."""
    sz = 380
    surf = cairo.ImageSurface(cairo.FORMAT_ARGB32, sz, sz)
    ctx = cairo.Context(surf)
    cx = cy = sz / 2.0

    # Disc color mapping
    vc = (vinyl_colour or "black").lower()
    if "red" in vc or "rouge" in vc:
        disc_rgb = (0.78, 0.11, 0.12)
    elif "blue" in vc or "bleu" in vc:
        disc_rgb = (0.14, 0.36, 0.72)
    elif "pink" in vc or "rose" in vc or "magenta" in vc:
        disc_rgb = (0.86, 0.22, 0.54)
    elif "white" in vc or "blanc" in vc:
        disc_rgb = (0.90, 0.90, 0.91)
    else:
        disc_rgb = (0.10, 0.10, 0.11)

    # Vinyl disc & grooves
    ctx.set_source_rgb(*disc_rgb)
    ctx.arc(cx, cy, 182, 0, 2 * math.pi)
    ctx.fill()

    groove_col = (0.0, 0.0, 0.0, 0.12) if "white" in vc else (1.0, 1.0, 1.0, 0.08)
    ctx.set_source_rgba(*groove_col)
    ctx.set_line_width(1.1)
    for gr in range(132, 178, 5):
        ctx.arc(cx, cy, gr, 0, 2 * math.pi)
        ctx.stroke()

    # Center label clipped to exact Ø 14.3 mm scaled to 232 px diameter
    px_per_mm = 232.0 / 14.30
    scale_pt_to_px = px_per_mm / lp.MM_TO_PT
    ctx.save()
    ctx.translate(cx, cy)
    ctx.scale(scale_pt_to_px, scale_pt_to_px)
    r_cut = 14.30 / 2.0
    ctx.arc(0, 0, lp.mm(r_cut), 0, 2 * math.pi)
    ctx.clip()

    label_mode = spec.get("label_mode") or "parametric"
    preset_slug = spec.get("label_preset_slug")
    if label_mode == "preset" and preset_slug in lp.LABEL_REGISTRY:
        renderer, _ = lp.LABEL_REGISTRY[preset_slug]
        renderer(ctx, r_cut, r_cut + lp.DEFAULT_BLEED_MM)
    else:
        cfg = dict(spec.get("label_config") or {})
        cfg["label_mode"] = label_mode
        draw_parametric_label(
            ctx,
            r_cut,
            r_cut + lp.DEFAULT_BLEED_MM,
            artist=spec.get("artist", ""),
            title=spec.get("title", ""),
            song_number=int(spec.get("song_number", 1)),
            config=cfg,
            front_path=spec.get("front_path"),
        )
    ctx.restore()

    out = io.BytesIO()
    surf.write_to_png(out)
    return out.getvalue()


PAPER_SIZES_MM: dict[str, tuple[float, float]] = {
    "letter": (215.9, 279.4),
    "a4": (210.0, 297.0),
}

LABEL_TEMPLATE_IDS: tuple[str, ...] = ("full_sheet", "avery_5160", "avery_l7160", "custom")

DEFAULT_CUSTOM_SHEET: dict[str, Any] = {
    "cols": 3,
    "rows": 10,
    "label_w_mm": 66.7,
    "label_h_mm": 25.4,
    "margin_left_mm": 4.8,
    "margin_top_mm": 12.7,
    "gap_h_mm": 3.2,
    "gap_v_mm": 0.0,
}


def _clamp_float(val: Any, lo: float, hi: float, default: float) -> float:
    try:
        num = float(val)
        if not math.isfinite(num):
            return default
        return round(max(lo, min(hi, num)), 2)
    except (TypeError, ValueError):
        return default


def _clamp_int(val: Any, lo: int, hi: int, default: int) -> int:
    try:
        return max(lo, min(hi, int(val)))
    except (TypeError, ValueError):
        return default


def normalize_print_config(raw: dict[str, Any] | None) -> dict[str, Any]:
    """Normalize persisted project print settings (paper size, label sheet template, custom geometry, offsets)."""
    src = raw if isinstance(raw, dict) else {}
    paper_size = "a4" if str(src.get("paper_size", "letter")).lower() == "a4" else "letter"
    raw_tpl = str(src.get("label_template", "avery_5160")).lower()
    label_template = raw_tpl if raw_tpl in LABEL_TEMPLATE_IDS else "avery_5160"
    offset_x_mm = _clamp_float(src.get("offset_x_mm"), -10.0, 10.0, 0.0)
    offset_y_mm = _clamp_float(src.get("offset_y_mm"), -10.0, 10.0, 0.0)
    show_cut_guides = bool(src.get("show_cut_guides", True))

    raw_custom = src.get("custom") if isinstance(src.get("custom"), dict) else {}
    custom = {
        "cols": _clamp_int(raw_custom.get("cols"), 1, 12, DEFAULT_CUSTOM_SHEET["cols"]),
        "rows": _clamp_int(raw_custom.get("rows"), 1, 20, DEFAULT_CUSTOM_SHEET["rows"]),
        "label_w_mm": _clamp_float(raw_custom.get("label_w_mm"), 14.0, 200.0, DEFAULT_CUSTOM_SHEET["label_w_mm"]),
        "label_h_mm": _clamp_float(raw_custom.get("label_h_mm"), 14.0, 260.0, DEFAULT_CUSTOM_SHEET["label_h_mm"]),
        "margin_left_mm": _clamp_float(raw_custom.get("margin_left_mm"), 0.0, 50.0, DEFAULT_CUSTOM_SHEET["margin_left_mm"]),
        "margin_top_mm": _clamp_float(raw_custom.get("margin_top_mm"), 0.0, 50.0, DEFAULT_CUSTOM_SHEET["margin_top_mm"]),
        "gap_h_mm": _clamp_float(raw_custom.get("gap_h_mm"), 0.0, 30.0, DEFAULT_CUSTOM_SHEET["gap_h_mm"]),
        "gap_v_mm": _clamp_float(raw_custom.get("gap_v_mm"), 0.0, 30.0, DEFAULT_CUSTOM_SHEET["gap_v_mm"]),
    }
    return {
        "paper_size": paper_size,
        "label_template": label_template,
        "offset_x_mm": offset_x_mm,
        "offset_y_mm": offset_y_mm,
        "show_cut_guides": show_cut_guides,
        "custom": custom,
    }


def resolve_label_sheet_layout(print_config: dict[str, Any] | None = None) -> dict[str, Any]:
    """Compute exact page dimensions, cell grid, and per-cell sticker packing for any supported label template."""
    cfg = normalize_print_config(print_config)
    paper_size = cfg["paper_size"]
    tpl = cfg["label_template"]
    page_w_mm, page_h_mm = PAPER_SIZES_MM[paper_size]
    paper_label = "A4" if paper_size == "a4" else "US Letter"

    if tpl == "avery_5160":
        cols, rows = 3, 10
        margin_left, margin_top = lp.AVERY_LEFT_MARGIN_MM, lp.AVERY_TOP_MARGIN_MM
        cell_w, cell_h = lp.AVERY_LABEL_W_MM, lp.AVERY_LABEL_H_MM
        gap_h, gap_v = lp.AVERY_H_GAP_MM, lp.AVERY_V_GAP_MM
        per_cell_cols, per_cell_rows = 3, 1
        sticker_pitch_x, sticker_pitch_y = lp.DEFAULT_PITCH_X_MM, 0.0
        template_name = "Avery 5160 (3×10)"
        is_full_sheet = False
    elif tpl == "avery_l7160":
        cols, rows = 3, 7
        margin_left, margin_top = 7.25, 15.15
        cell_w, cell_h = 63.5, 38.1
        gap_h, gap_v = 2.5, 0.0
        per_cell_cols, per_cell_rows = 3, 1
        sticker_pitch_x, sticker_pitch_y = 19.2, 0.0
        template_name = "Avery L7160 (3×7)"
        is_full_sheet = False
    elif tpl == "full_sheet":
        if paper_size == "a4":
            cols, rows = 9, 13
            margin_left, margin_top = 10.0, 16.0
            cell_w, cell_h = 21.11, 20.38
        else:
            cols, rows = 9, 12
            margin_left, margin_top = 12.95, 16.7
            cell_w, cell_h = 21.11, 20.5
        gap_h, gap_v = 0.0, 0.0
        per_cell_cols, per_cell_rows = 1, 1
        sticker_pitch_x, sticker_pitch_y = 0.0, 0.0
        template_name = f"Full Sheet ({paper_label} {cols}×{rows})"
        is_full_sheet = True
    else:
        c = cfg["custom"]
        cols, rows = c["cols"], c["rows"]
        margin_left, margin_top = c["margin_left_mm"], c["margin_top_mm"]
        cell_w, cell_h = c["label_w_mm"], c["label_h_mm"]
        gap_h, gap_v = c["gap_h_mm"], c["gap_v_mm"]
        min_pitch = 19.0
        per_cell_cols = 1 if cell_w < 38.0 else max(1, int((cell_w - 3.5) // min_pitch))
        per_cell_rows = 1 if cell_h < 38.0 else max(1, int((cell_h - 3.5) // min_pitch))
        sticker_pitch_x = min(20.0, (cell_w - 17.5) / (per_cell_cols - 1)) if per_cell_cols > 1 else 0.0
        sticker_pitch_y = min(20.0, (cell_h - 17.5) / (per_cell_rows - 1)) if per_cell_rows > 1 else 0.0
        template_name = f"Custom ({cols}×{rows}, {cell_w:.1f}×{cell_h:.1f} mm)"
        is_full_sheet = False

    return {
        "paper_size": paper_size,
        "paper_label": paper_label,
        "page_w_mm": page_w_mm,
        "page_h_mm": page_h_mm,
        "template_id": tpl,
        "template_name": template_name,
        "is_full_sheet": is_full_sheet,
        "cols": cols,
        "rows": rows,
        "total_cells": cols * rows,
        "margin_left_mm": margin_left,
        "margin_top_mm": margin_top,
        "cell_w_mm": cell_w,
        "cell_h_mm": cell_h,
        "gap_h_mm": gap_h,
        "gap_v_mm": gap_v,
        "pitch_x_mm": cell_w + gap_h,
        "pitch_y_mm": cell_h + gap_v,
        "per_cell_cols": per_cell_cols,
        "per_cell_rows": per_cell_rows,
        "per_cell": per_cell_cols * per_cell_rows,
        "sticker_pitch_x_mm": sticker_pitch_x,
        "sticker_pitch_y_mm": sticker_pitch_y,
        "offset_x_mm": cfg["offset_x_mm"],
        "offset_y_mm": cfg["offset_y_mm"],
        "show_cut_guides": cfg["show_cut_guides"],
    }


def _draw_sheet_debug_grid(
    ctx: cairo.Context,
    layout: dict[str, Any],
    offset_cell: int,
    used_count: int,
) -> None:
    """Draw diagnostic overlay showing all label cell boundaries for the active sheet layout."""
    ctx.save()
    ox = layout["offset_x_mm"]
    oy = layout["offset_y_mm"]
    w = layout["cell_w_mm"]
    h = layout["cell_h_mm"]
    cr = min(1.5, w / 4.0, h / 4.0)
    used_end = offset_cell + used_count

    for r in range(layout["rows"]):
        for c in range(layout["cols"]):
            idx = r * layout["cols"] + c
            x = layout["margin_left_mm"] + c * layout["pitch_x_mm"] + ox
            y = layout["margin_top_mm"] + r * layout["pitch_y_mm"] + oy
            if offset_cell <= idx < used_end:
                ctx.set_source_rgba(0.0, 0.58, 0.85, 0.65)
                ctx.set_dash([])
                ctx.set_line_width(0.45)
            else:
                ctx.set_source_rgba(0.65, 0.65, 0.65, 0.45)
                ctx.set_dash([2.0, 2.0])
                ctx.set_line_width(0.30)
            ctx.new_path()
            ctx.arc(lp.mm(x + w - cr), lp.mm(y + cr), lp.mm(cr), -math.pi / 2, 0)
            ctx.arc(lp.mm(x + w - cr), lp.mm(y + h - cr), lp.mm(cr), 0, math.pi / 2)
            ctx.arc(lp.mm(x + cr), lp.mm(y + h - cr), lp.mm(cr), math.pi / 2, math.pi)
            ctx.arc(lp.mm(x + cr), lp.mm(y + cr), lp.mm(cr), math.pi, 3 * math.pi / 2)
            ctx.close_path()
            ctx.stroke()
    ctx.restore()


def _draw_sheet_margin_guides(
    ctx: cairo.Context,
    layout: dict[str, Any],
    diameter_mm: float,
    total_stickers: int,
    base_count: int,
    used_labels: int,
    page_num: int = 1,
    total_pages: int = 1,
) -> None:
    """Draw concise header, 50.0 mm calibration ruler, and footer inside the top/bottom page margins."""
    ctx.save()
    page_w = layout["page_w_mm"]
    page_h = layout["page_h_mm"]
    left_x = max(5.0, min(12.0, layout["margin_left_mm"] if layout["margin_left_mm"] >= 4.5 else 6.0))
    top_y = max(5.2, min(7.2, layout["margin_top_mm"] * 0.54)) if layout["margin_top_mm"] >= 8.0 else 5.5
    bot_y = page_h - 5.5

    spares = max(0, total_stickers - base_count)
    spare_txt = f" ({base_count} + {spares} spares)" if spares > 0 else ""
    page_tag = f"  •  Page {page_num}/{total_pages}" if total_pages > 1 else ""
    off_txt = ""
    if abs(layout["offset_x_mm"]) > 0.01 or abs(layout["offset_y_mm"]) > 0.01:
        off_txt = f"  •  Offset ({layout['offset_x_mm']:+.1f}, {layout['offset_y_mm']:+.1f} mm)"

    lp.set_font(ctx, "Sans", 6.2, bold=True)
    ctx.set_source_rgb(0.15, 0.15, 0.15)
    header = (
        f"Vinyl Labels Ø {diameter_mm:.1f} mm  •  {layout['template_name']} ({layout['paper_label']}){page_tag}  •  "
        f"{total_stickers} stickers{spare_txt}{off_txt}  •  Print 100%"
    )
    rx = page_w - left_x - 54.5
    max_hdr_w = lp.mm(rx - left_x - 4.0)
    ext = ctx.text_extents(header)
    if ext.width > max_hdr_w and ext.width > 0:
        lp.set_font(ctx, "Sans", max(4.5, 6.2 * (max_hdr_w / ext.width)), bold=True)
    ctx.move_to(lp.mm(left_x), lp.mm(top_y))
    ctx.show_text(header)

    # 50.0 mm calibration ruler on the right side of the top margin
    ry = max(4.8, top_y - 0.5)
    ctx.set_source_rgb(0.12, 0.12, 0.12)
    ctx.set_line_width(0.45)
    ctx.new_path()
    ctx.move_to(lp.mm(rx), lp.mm(ry))
    ctx.line_to(lp.mm(rx + 50.0), lp.mm(ry))
    ctx.stroke()

    lp.set_font(ctx, "Sans", 4.6, bold=False)
    for d in range(0, 51, 5):
        th = 1.5 if d % 10 == 0 else 0.85
        ctx.new_path()
        ctx.move_to(lp.mm(rx + d), lp.mm(ry - th))
        ctx.line_to(lp.mm(rx + d), lp.mm(ry + 0.4))
        ctx.stroke()
        if d % 10 == 0:
            lbl = f"{d}" if d < 50 else "50 mm"
            ctx.move_to(lp.mm(rx + d - 0.8), lp.mm(ry + 2.2))
            ctx.show_text(lbl)

    # Bottom footer inside bottom margin
    lp.set_font(ctx, "Sans", 5.6, bold=False)
    ctx.set_source_rgb(0.28, 0.28, 0.28)
    unused = max(0, layout["total_cells"] - used_labels)
    if layout["is_full_sheet"]:
        footer = (
            f"1:1 scale: verify 50.0 mm ruler at top right.  "
            f"Cut along the fine circle (Ø {diameter_mm:.1f} mm) or center a 9/16\" punch on the 4 crosshairs."
        )
    else:
        footer = (
            f"1:1 scale: verify 50.0 mm ruler at top right.  "
            f"Cut along the fine circle (Ø {diameter_mm:.1f} mm) or center a 9/16\" punch on the 4 crosshairs.  "
            f"{unused} unused cell(s) remain blank."
        )
    ctx.move_to(lp.mm(left_x), lp.mm(bot_y))
    ctx.show_text(footer)
    ctx.restore()


def generate_avery_labels_pdf_v2(
    specs: list[dict[str, Any]],
    output_pdf: Path,
    start_cell: int = 0,
    spares_per_album: int = 0,
    per_label: int | None = None,
    diameter_mm: float = lp.DEFAULT_DIAMETER_MM,
    bleed_mm: float = lp.DEFAULT_BLEED_MM,
    debug_grid: bool = False,
    print_config: dict[str, Any] | None = None,
) -> dict:
    """
    Generate multi-page 1:1 US Letter or A4 vinyl label PDF supporting Full-Sheet sticker paper,
    Avery 5160 (Letter), Avery L7160 (A4), and Custom sheets with start_cell reuse & X/Y printer offset.
    """
    layout = resolve_label_sheet_layout(print_config)
    max_cells_page = layout["total_cells"]
    start_cell = max(0, min(max_cells_page - 1, int(start_cell)))
    eff_per_cell = max(1, int(per_label)) if per_label is not None else layout["per_cell"]

    cells: list[list[dict[str, Any]]] = []
    overflow_spares: list[dict[str, Any]] = []
    base_count = 0

    for item in specs:
        cnt = max(1, int(item.get("count", 1)))
        base_count += cnt
        total_for_album = cnt + max(0, int(spares_per_album))
        full_cells = total_for_album // eff_per_cell
        rem = total_for_album % eff_per_cell
        for _ in range(full_cells):
            cells.append([item] * eff_per_cell)
        if rem > 0:
            if full_cells == 0 or eff_per_cell == 1:
                cells.append([item] * rem)
            else:
                overflow_spares.extend([item] * rem)

    for i in range(0, len(overflow_spares), eff_per_cell):
        cells.append(overflow_spares[i : i + eff_per_cell])

    if not cells:
        raise ValueError("Aucune chanson sélectionnée pour les étiquettes.")

    # Split cells across pages accounting for start_cell offset on page 1
    pages: list[tuple[int, list[list[dict[str, Any]]]]] = []
    first_cap = max_cells_page - start_cell
    pages.append((start_cell, cells[:first_cap]))
    rem_cells = cells[first_cap:]
    while rem_cells:
        pages.append((0, rem_cells[:max_cells_page]))
        rem_cells = rem_cells[max_cells_page:]

    output_pdf.parent.mkdir(parents=True, exist_ok=True)
    pdf_surf = cairo.PDFSurface(str(output_pdf), lp.mm(layout["page_w_mm"]), lp.mm(layout["page_h_mm"]))
    ctx = cairo.Context(pdf_surf)

    p_cols = layout["per_cell_cols"]
    p_rows = layout["per_cell_rows"]
    s_px = layout["sticker_pitch_x_mm"]
    s_py = layout["sticker_pitch_y_mm"]
    ox = layout["offset_x_mm"]
    oy = layout["offset_y_mm"]
    show_guides = layout["show_cut_guides"]
    total_pages = len(pages)

    for p_idx, (offset_cell, p_cells) in enumerate(pages):
        if p_idx > 0:
            ctx.show_page()
        ctx.set_source_rgb(1.0, 1.0, 1.0)
        ctx.paint()

        if debug_grid:
            _draw_sheet_debug_grid(ctx, layout, offset_cell, len(p_cells))

        for local_i, cell_specs in enumerate(p_cells):
            cell_idx = offset_cell + local_i
            row = cell_idx // layout["cols"]
            col = cell_idx % layout["cols"]
            lx = layout["margin_left_mm"] + col * layout["pitch_x_mm"] + ox
            ly = layout["margin_top_mm"] + row * layout["pitch_y_mm"] + oy
            cx_cell = lx + layout["cell_w_mm"] / 2.0
            cy_cell = ly + layout["cell_h_mm"] / 2.0

            n = len(cell_specs)
            if p_rows == 1:
                if n == 1:
                    coords = [(0.0, 0.0)]
                else:
                    coords = [((i - (n - 1) / 2.0) * s_px, 0.0) for i in range(n)]
            else:
                used_rows = math.ceil(n / p_cols)
                coords = []
                for idx_in_cell in range(n):
                    sr = idx_in_cell // p_cols
                    sc = idx_in_cell % p_cols
                    row_items = min(p_cols, n - sr * p_cols)
                    dx = (sc - (row_items - 1) / 2.0) * s_px if row_items > 1 else 0.0
                    dy = (sr - (used_rows - 1) / 2.0) * s_py if used_rows > 1 else 0.0
                    coords.append((dx, dy))

            for (dx, dy), sp_item in zip(coords, cell_specs):
                _draw_sticker_spec(
                    ctx,
                    sp_item,
                    cx_cell + dx,
                    cy_cell + dy,
                    diameter_mm=diameter_mm,
                    bleed_mm=bleed_mm,
                    show_cut_guides=show_guides,
                )

        page_stickers = sum(len(c) for c in p_cells)
        _draw_sheet_margin_guides(
            ctx,
            layout=layout,
            diameter_mm=diameter_mm,
            total_stickers=page_stickers,
            base_count=min(base_count, page_stickers),
            used_labels=offset_cell + len(p_cells),
            page_num=p_idx + 1,
            total_pages=total_pages,
        )

    pdf_surf.finish()
    total_stickers = sum(len(c) for c in cells)
    return {
        "output_pdf": str(output_pdf),
        "paper_size": layout["paper_size"],
        "template_id": layout["template_id"],
        "total_pages": total_pages,
        "total_stickers": total_stickers,
        "cells_used": len(cells),
        "start_cell": start_cell,
    }


def generate_sleeves_pdf_for_specs(
    specs: list[dict[str, Any]],
    output_pdf: Path,
    batch_title: str = "Mini Vinyl Sleeves",
    cache_dir: Path | None = None,
    paper_size: str = "letter",
) -> dict:
    """Generate 1:1 US Letter or A4 sleeves PDF, auto-generating back covers (or placeholder front) as needed."""
    if not specs:
        raise ValueError("Aucune chanson sélectionnée pour les pochettes.")
    cdir = cache_dir or (PRINTABLES_OUT_DIR / "auto_cache")
    cdir.mkdir(parents=True, exist_ok=True)

    batch_items: list[dict] = []
    for item in specs:
        snum = int(item["song_number"])
        artist = item["artist"]
        title = item["title"]
        album = item.get("album", "")
        front_p: Path | None = item.get("front_path")
        back_p: Path | None = item.get("back_path")
        auto_back = bool(item.get("auto_back", True))

        if front_p is None or not front_p.is_file():
            key = hashlib.md5(f"front:{snum}:{artist}:{title}".encode()).hexdigest()[:12]
            front_p = generate_placeholder_front_cover(artist, title, snum, cdir / f"front_{key}.png")

        if (back_p is None or not back_p.is_file()) and auto_back:
            fmtime = int(front_p.stat().st_mtime) if front_p.is_file() else 0
            key = hashlib.md5(f"back:{snum}:{artist}:{title}:{album}:{fmtime}".encode()).hexdigest()[:12]
            back_p = generate_auto_back_cover(front_p, artist, title, snum, cdir / f"back_{key}.png", album=album)
        elif back_p is None or not back_p.is_file():
            back_p = front_p

        batch_items.append(
            {
                "front": str(front_p),
                "back": str(back_p),
                "title": f"{artist} – {title}",
                "count": max(1, int(item.get("count", 1))),
            }
        )

    return sp.generate_batch_pdf(
        items=batch_items,
        output_pdf=str(output_pdf),
        batch_title=batch_title,
        dpi=600,
        paper_size=paper_size,
    )
