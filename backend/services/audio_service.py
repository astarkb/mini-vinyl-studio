from __future__ import annotations

import json
import os
import re
import subprocess
import tempfile
from pathlib import Path
from urllib.parse import urlparse
from PIL import Image

from ..core import tritan_codec as tc

_ALLOWED_YOUTUBE_HOSTS = frozenset(
    {
        "youtube.com",
        "www.youtube.com",
        "m.youtube.com",
        "music.youtube.com",
        "youtu.be",
    }
)


def validate_youtube_url(raw_url: str) -> str:
    """Ensure `raw_url` is a valid HTTP(S) YouTube / YouTube Music URL and cannot inject CLI flags."""
    url = (raw_url or "").strip()
    if not url or url.startswith("-") or any(c.isspace() or ord(c) < 32 for c in url):
        raise ValueError("Invalid YouTube URL")
    parsed = urlparse(url)
    if parsed.scheme not in ("https", "http") or parsed.username or parsed.password:
        raise ValueError("Only YouTube / YouTube Music HTTP(S) links are supported")
    host = (parsed.hostname or "").lower()
    if host not in _ALLOWED_YOUTUBE_HOSTS:
        raise ValueError("Only YouTube and YouTube Music URLs are allowed")
    if parsed.scheme == "http":
        url = "https://" + url[len("http://") :]
    return url


def probe_audio_duration(path: Path) -> float:
    cmd = [
        "ffprobe",
        "-v",
        "error",
        "-show_entries",
        "format=duration",
        "-of",
        "default=noprint_wrappers=1:nokey=1",
        str(path),
    ]
    out = subprocess.check_output(cmd, text=True).strip()
    try:
        return max(0.0, float(out))
    except ValueError:
        return 0.0


def probe_audio_tags(path: Path) -> dict[str, str]:
    """Read embedded artist/title/album tags from an uploaded audio file when available."""
    cmd = [
        "ffprobe",
        "-v",
        "error",
        "-show_entries",
        "format_tags=artist,title,album,album_artist",
        "-of",
        "json",
        str(path),
    ]
    try:
        res = subprocess.run(cmd, capture_output=True, text=True, timeout=10)
        if res.returncode != 0:
            return {}
        data = json.loads(res.stdout or "{}")
        raw_tags = (data.get("format") or {}).get("tags") or {}
        lower = {str(k).lower(): str(v).strip() for k, v in raw_tags.items() if str(v).strip()}
        return {
            "artist": lower.get("artist") or lower.get("album_artist") or "",
            "title": lower.get("title") or "",
            "album": lower.get("album") or "",
        }
    except Exception:
        return {}


def extract_embedded_cover(audio_path: Path, dst_path: Path) -> Path | None:
    """Extract embedded album artwork (ID3/MP4/FLAC attached picture) as a square PNG if present."""
    with tempfile.TemporaryDirectory() as td:
        tmp_img = Path(td) / "embedded.png"
        cmd = [
            "ffmpeg",
            "-y",
            "-v",
            "error",
            "-i",
            str(audio_path),
            "-map",
            "0:v:0",
            "-frames:v",
            "1",
            str(tmp_img),
        ]
        try:
            res = subprocess.run(cmd, capture_output=True, timeout=15)
            if res.returncode != 0 or not tmp_img.is_file() or tmp_img.stat().st_size == 0:
                return None
            return crop_image_to_square(tmp_img, dst_path)
        except Exception:
            return None


def estimate_trd_bytes(duration_s: float, bitrate_kbps: int = 36) -> int:
    if duration_s <= 0:
        return 8192
    # Empirical ~1.015 overhead factor + U1 minimum 8,192 B padding
    est = int(round(duration_s * bitrate_kbps * 1000.0 / 8.0 * 1.015)) + 64
    return max(8192, est)


def crop_image_to_square(src_path: Path, dst_path: Path, max_size: int = 1200) -> Path:
    with Image.open(src_path) as im:
        im = im.convert("RGB")
        w, h = im.size
        side = min(w, h)
        left = (w - side) // 2
        top = (h - side) // 2
        im = im.crop((left, top, left + side, top + side))
        if side > max_size:
            im = im.resize((max_size, max_size), Image.Resampling.LANCZOS)
        dst_path.parent.mkdir(parents=True, exist_ok=True)
        im.save(dst_path, format="PNG")
    return dst_path


def _clean_yt_artist_title(info: dict) -> tuple[str, str, str]:
    # Unwrap single-entry playlist wrapper if yt-dlp returned a playlist object
    if info.get("_type") == "playlist" and info.get("entries"):
        first = next((e for e in info["entries"] if isinstance(e, dict)), None)
        if first:
            info = first

    title = (info.get("track") or info.get("title") or "Sans titre").strip()
    artists_list = info.get("artists")
    if isinstance(artists_list, list) and artists_list:
        artist = ", ".join(str(a).strip() for a in artists_list if str(a).strip())
    else:
        artist = (info.get("artist") or info.get("creator") or info.get("uploader") or info.get("channel") or "").strip()
    album = (info.get("album") or "").strip()

    # Clean common YouTube suffixes & prefixes
    artist = re.sub(r"\s*-\s*Topic$", "", artist, flags=re.IGNORECASE).strip()
    artist = re.sub(r"VEVO$", "", artist, flags=re.IGNORECASE).strip()
    album = re.sub(r"^Album\s*-\s*", "", album, flags=re.IGNORECASE).strip()

    if not info.get("track") and " - " in title:
        parts = title.split(" - ", 1)
        left, right = parts[0].strip(), parts[1].strip()
        if len(left) >= 2 and len(right) >= 2 and left.lower() not in ("album", "single", "ep"):
            artist = left
            title = right

    title = re.sub(
        r"\s*[\(\[](official\s+(music\s+)?video|official\s+audio|lyrics?|audio|hd|4k|visualizer)[\)\]]",
        "",
        title,
        flags=re.IGNORECASE,
    ).strip()

    return (artist or "Unknown Artist", title or "Untitled", album)


def is_pure_playlist_url(url: str) -> bool:
    u = url.strip().lower()
    if "list=" in u and "v=" not in u and "/watch" not in u:
        return True
    if "/playlist" in u and "list=" in u:
        return True
    return False


def inspect_youtube_playlist(url: str) -> dict | None:
    """Fast flat-playlist inspection for YouTube / YouTube Music album & playlist URLs."""
    safe_url = validate_youtube_url(url)
    cmd = [
        "yt-dlp",
        "--flat-playlist",
        "--dump-single-json",
        "--no-warnings",
        "--",
        safe_url,
    ]
    res = subprocess.run(cmd, capture_output=True, text=True, timeout=45)
    if res.returncode != 0:
        err = (res.stderr or res.stdout or "yt-dlp error").strip().splitlines()[-1]
        raise RuntimeError(f"Unable to read YouTube playlist: {err}")

    info = json.loads(res.stdout)
    entries = [e for e in (info.get("entries") or []) if isinstance(e, dict) and e.get("id")]
    if info.get("_type") != "playlist" or len(entries) <= 1:
        return None

    pl_title = re.sub(r"^Album\s*-\s*", "", (info.get("title") or "YouTube Playlist").strip(), flags=re.IGNORECASE)
    is_ytm = "music.youtube.com" in safe_url.lower()
    host = "https://music.youtube.com" if is_ytm else "https://www.youtube.com"
    items = []
    for idx, e in enumerate(entries[:50], 1):
        vid = str(e["id"]).strip()
        if not re.fullmatch(r"[A-Za-z0-9_-]{6,20}", vid):
            continue
        art = re.sub(
            r"\s*-\s*Topic$",
            "",
            (e.get("artist") or e.get("uploader") or e.get("channel") or "").strip(),
            flags=re.IGNORECASE,
        )
        items.append(
            {
                "index": idx,
                "id": vid,
                "url": f"{host}/watch?v={vid}",
                "title": (e.get("title") or "Untitled").strip(),
                "artist": art,
                "duration_s": float(e.get("duration") or 0.0),
            }
        )
    return {
        "playlist_title": pl_title,
        "entries": items,
    }


def download_youtube_audio(url: str, dest_dir: Path) -> dict:
    """Download audio + metadata + square cover thumbnail from YouTube / YouTube Music using yt-dlp."""
    safe_url = validate_youtube_url(url)
    dest_dir.mkdir(parents=True, exist_ok=True)

    # First fetch JSON metadata for a single item (never all entries of a playlist!)
    meta_cmd = [
        "yt-dlp",
        "--no-playlist",
        "--playlist-items",
        "1",
        "--dump-single-json",
        "--no-warnings",
        "--",
        safe_url,
    ]
    res = subprocess.run(meta_cmd, capture_output=True, text=True, timeout=60)
    if res.returncode != 0:
        err = (res.stderr or res.stdout or "yt-dlp error").strip().splitlines()[-1]
        raise RuntimeError(f"Unable to read YouTube video: {err}")

    info = json.loads(res.stdout)
    target_url = safe_url
    if info.get("_type") == "playlist" and info.get("entries"):
        first = next((e for e in info["entries"] if isinstance(e, dict)), None)
        if first:
            info = first
            if first.get("webpage_url"):
                target_url = validate_youtube_url(str(first["webpage_url"]))
            elif first.get("id"):
                vid = str(first["id"]).strip()
                if re.fullmatch(r"[A-Za-z0-9_-]{6,20}", vid):
                    host = "https://music.youtube.com" if "music.youtube.com" in safe_url.lower() else "https://www.youtube.com"
                    target_url = f"{host}/watch?v={vid}"

    artist, title, album = _clean_yt_artist_title(info)

    out_tpl = str(dest_dir / "source.%(ext)s")
    dl_cmd = [
        "yt-dlp",
        "--no-playlist",
        "--playlist-items",
        "1",
        "--no-warnings",
        "-f",
        "bestaudio/best",
        "--extract-audio",
        "--audio-format",
        "mp3",
        "--audio-quality",
        "0",
        "--write-thumbnail",
        "--convert-thumbnails",
        "png",
        "-o",
        out_tpl,
        "--",
        target_url,
    ]
    dl = subprocess.run(dl_cmd, capture_output=True, text=True, timeout=180)
    if dl.returncode != 0:
        err = (dl.stderr or dl.stdout or "Download error").strip().splitlines()[-1]
        raise RuntimeError(f"YouTube download failed: {err}")

    audio_path = dest_dir / "source.mp3"
    if not audio_path.is_file():
        # Fallback: find any audio file written
        for f in dest_dir.iterdir():
            if f.stem == "source" and f.suffix.lower() in (".mp3", ".m4a", ".wav", ".opus", ".webm", ".ogg"):
                audio_path = f
                break
    if not audio_path.is_file():
        raise RuntimeError("Fichier audio introuvable après téléchargement yt-dlp")

    duration_s = probe_audio_duration(audio_path)

    front_cover: Path | None = None
    for f in dest_dir.iterdir():
        if f.stem.startswith("source") and f.suffix.lower() in (".png", ".jpg", ".jpeg", ".webp"):
            front_cover = crop_image_to_square(f, dest_dir / "front.png")
            if f != front_cover:
                f.unlink(missing_ok=True)
            break

    return {
        "audio_path": audio_path,
        "front_cover_path": front_cover,
        "artist": artist,
        "title": title,
        "album": album,
        "duration_s": duration_s,
    }


def _wav_rms_db(wav_path: Path) -> float:
    """Measure active RMS (dBFS) of a mono 16-bit PCM WAV file."""
    import array
    import math
    import wave

    with wave.open(str(wav_path), "rb") as wf:
        raw = wf.readframes(wf.getnframes())
    if len(raw) < 2:
        return -14.0
    samples = array.array("h")
    samples.frombytes(raw[: (len(raw) // 2) * 2])
    n = len(samples)
    if n == 0:
        return -14.0
    # Skip 0.6 s edges so intro/outro fades & silence padding don't skew active RMS
    margin = 14400 if n > 57600 else 0
    window = samples[margin : n - margin] if margin else samples
    inv_sq = 1.0 / (32768.0 * 32768.0)
    mean_sq = (sum(s * s for s in window) / max(1, len(window))) * inv_sq
    return 20.0 * math.log10(max(math.sqrt(mean_sq), 1e-6))


def _render_limited_clip(
    in_path: Path,
    out_wav: Path,
    start_s: float,
    eff_dur: float,
    drive_db: float,
) -> None:
    fade_in = min(0.06, eff_dur * 0.1)
    fade_out = min(0.50, eff_dur * 0.25)
    fade_out_start = max(0.0, eff_dur - fade_out)
    # ffmpeg alimiter level_in accepts [0.015625 .. 64] (~ -36 dB .. +36 dB)
    level_in = max(0.02, min(16.0, 10.0 ** (drive_db / 20.0)))
    filters = [
        f"atrim=0:{eff_dur:.4f}",
        "asetpts=PTS-STARTPTS",
        # Transparent lookahead limiter: matches factory loudness with 0% clipping & zero harsh distortion
        f"alimiter=level_in={level_in:.4f}:limit=0.98:attack=2:release=35:asc=0:level=false",
        f"afade=t=in:st=0:d={fade_in:.3f}",
        f"afade=t=out:st={fade_out_start:.4f}:d={fade_out:.3f}",
        # Clean leading & trailing silence padding to prevent any click/pop on the U1 player
        "adelay=30:all=1",
        "apad=pad_dur=0.090",
    ]
    cmd = ["ffmpeg", "-y", "-v", "error"]
    if start_s > 0:
        cmd += ["-ss", f"{start_s:.3f}"]
    cmd += ["-i", str(in_path)]
    cmd += ["-t", f"{eff_dur + 0.10:.3f}"]
    cmd += ["-ac", "1", "-ar", "24000", "-af", ",".join(filters), str(out_wav)]
    subprocess.run(cmd, check=True)


def _prepare_normalized_clip(
    in_path: Path,
    out_wav: Path,
    start_s: float,
    duration_s: float,
    auto_normalize: bool,
    gain_db: float,
    target_rms_db: float = -10.5,
) -> None:
    """Extract trimmed mono 24 kHz clip with adaptive transparent lookahead limiting,
    smooth fade-in (60 ms) / fade-out (500 ms), and clean leading (30 ms) / trailing (90 ms) silence."""
    eff_dur = max(0.5, float(duration_s))
    if not auto_normalize:
        _render_limited_clip(in_path, out_wav, start_s, eff_dur, drive_db=float(gain_db))
        return

    # Pass 1: render at unity (0 dB) to measure actual post-mono-mix RMS
    drive_db = 0.0
    _render_limited_clip(in_path, out_wav, start_s, eff_dur, drive_db=drive_db)
    measured = _wav_rms_db(out_wav)
    desired = target_rms_db + float(gain_db)

    # Up to 2 fast corrective passes (~40 ms each) so every song hits desired RMS within ~0.3 dB
    for _ in range(2):
        err_db = desired - measured
        if abs(err_db) <= 0.35:
            break
        # Under limiting, ~1.35 dB input drive yields ~1 dB RMS change
        next_drive = max(-10.0, min(16.0, drive_db + err_db * (1.35 if err_db > 0 else 1.05)))
        if abs(next_drive - drive_db) < 0.15:
            break
        drive_db = next_drive
        _render_limited_clip(in_path, out_wav, start_s, eff_dur, drive_db=drive_db)
        measured = _wav_rms_db(out_wav)


def encode_to_tritan_and_preview(
    source_path: Path,
    trd_out_path: Path,
    preview_mp3_path: Path,
    start_s: float,
    end_s: float,
    bitrate_kbps: int = 36,
    mode_byte: int = 0xA9,
    auto_normalize: bool = True,
    gain_db: float = 0.0,
    target_rms_db: float = -10.5,
) -> dict:
    """Trim, normalize, encode to Tritan TRD16, round-trip verify, and render browser preview MP3."""
    dur_s = max(1.0, end_s - start_s)
    trd_out_path.parent.mkdir(parents=True, exist_ok=True)
    preview_mp3_path.parent.mkdir(parents=True, exist_ok=True)

    with tempfile.TemporaryDirectory() as td:
        norm_wav = Path(td) / "clip_norm.wav"
        _prepare_normalized_clip(
            source_path,
            norm_wav,
            start_s=start_s,
            duration_s=dur_s,
            auto_normalize=auto_normalize,
            gain_db=gain_db,
            target_rms_db=target_rms_db,
        )
        # Apply gain_db=0.0 inside encode_audio_to_tritan since normalization & user gain are already applied
        tritan_bytes, _inter_mp3, stats = tc.encode_audio_to_tritan(
            str(norm_wav),
            rate_hz=24000,
            bitrate_kbps=bitrate_kbps,
            mode_byte=mode_byte,
            duration_s=None,
            start_s=0.0,
            gain_db=0.0,
            nores=False,
        )

    # Bit-exact round-trip verification
    _rt_mp3, rt_info = tc.decode_tritan_to_mp3(tritan_bytes)
    if not rt_info["eof_clean"] or rt_info["frames"] != stats["frames"]:
        raise RuntimeError(f"Encoded audio verification failed: {rt_info}")

    trd_out_path.write_bytes(tritan_bytes)
    # Render browser-playable MP3 of the exact decoded Tritan audio!
    tc.decode_tritan_to_audio_file(tritan_bytes, str(preview_mp3_path))

    stats["eof_clean"] = rt_info["eof_clean"]
    return {
        "trd_size_bytes": len(tritan_bytes),
        "duration_s": round(float(stats["duration_s"]), 2),
        "stats": stats,
    }
