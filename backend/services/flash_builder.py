from __future__ import annotations

import hashlib
import json
import struct
from pathlib import Path
from sqlalchemy.orm import Session

from ..config import BUILDS_DIR, find_factory_rom_path, resolve_data_path, safe_rel_path
from ..core import tritan_codec as tc
from ..models import Build, CustomSong, Project
from .audio_service import encode_to_tritan_and_preview, estimate_trd_bytes
from .factory_catalog import (
    FACTORY_OVERRIDE_SONGS,
    FACTORY_VERSION_LABELS_FR,
    get_factory_override_info,
    get_factory_rom_stats,
    load_song_csv,
    parse_project_factory_overrides,
)

CHIP_8MB_BYTES = 8 * 1024 * 1024
CHIP_16MB_BYTES = 16 * 1024 * 1024
HEADER_16MB_T00_OFFSET = 0x800  # Room for 253 tracks (Song #1..#251)
HEADER_8MB_FAST_T00_OFFSET = 0x20C  # Exact make_patch7 offset (room for 60 songs / 62 tracks)


def _align_up(val: int, align: int = 16) -> int:
    return ((val + align - 1) // align) * align


def trim_tritan_tail_frames(raw_track: bytes, max_bytes: int) -> bytes:
    """Drop the minimum number of trailing frames so a Tritan track fits in max_bytes with clean FF FF FF EOF."""
    if len(raw_track) <= max_bytes:
        return raw_track + b"\xff" * (max_bytes - len(raw_track))
    max_coeffs = 576 if (raw_track[0] & 3) != 0 else 504
    max_pairs = max_coeffs // 2
    tb = "".join(f"{x:08b}" for x in raw_track[3:])
    br = tc._BitReader(tb)
    starts = []
    while br.pos + 24 <= br.n and tb[br.pos : br.pos + 24] != "1" * 24:
        starts.append(br.pos)
        bv9 = br.read(9)
        _g = br.read(8)
        ext = br.read(1)
        sfc = br.read(9 if ext else 4)
        wsf = br.read(1)
        if wsf:
            bt = br.read(2)
            mx = br.read(1)
            t0 = br.read(5)
            t1 = br.read(5)
            t2h = 0
            br.read(9)
            r0_c = 8 if (bt == 2 and not mx) else 7
            r1_c = 255
        else:
            bt = mx = 0
            t0 = br.read(5)
            t1 = br.read(5)
            t2h = br.read(5)
            r0_c = br.read(4)
            r1_c = br.read(3)
        _sf_scale = br.read(1)
        c1t = br.read(1)
        br.pos += tc._mpeg2_lsf_sf_bits(sfc, bt, mx)
        r0_p, r1_p = tc._region_pair_bounds(wsf, bt, mx, r0_c, r1_c, tc._SFB_LONG_U1)
        for p in range(min(bv9, max_pairs)):
            tc._dec_pair(br, t0 if p < r0_p else (t1 if p < r1_p else t2h))
        if bv9 < max_pairs:
            h4 = br.read(4)
            idx = 2 * bv9
            for _ in range(h4 * 8):
                if idx >= max_coeffs:
                    break
                tc._dec_quad(br, c1t, max_coeffs - idx)
                idx += 4

    for drop in range(1, len(starts)):
        cut_bits = tb[: starts[-drop]]
        pad = (8 - (len(cut_bits) % 8)) % 8
        bs = cut_bits + "1" * pad + "1" * 24
        trimmed = raw_track[:3] + bytes(int(bs[i : i + 8], 2) for i in range(0, len(bs), 8))
        if len(trimmed) <= max_bytes:
            _, info = tc.decode_tritan_to_mp3(trimmed)
            if info["eof_clean"] and info["frames"] == len(starts) - drop:
                return trimmed + b"\xff" * (max_bytes - len(trimmed))
    raise ValueError("Impossible d'ajuster la piste dans l'emplacement cible")


def compute_memory_summary(project: Project) -> dict:
    """Real-time flash capacity calculation for 8 MB or 16 MB chips."""
    chip_bytes = CHIP_16MB_BYTES if project.chip_size_mb == 16 else CHIP_8MB_BYTES
    rom_stats = get_factory_rom_stats()
    active_overrides = parse_project_factory_overrides(
        getattr(project, "factory_overrides_json", "{}"),
        legacy_nlu_flag=bool(project.use_uncensored_not_like_us),
    )

    num_custom = len(project.custom_songs)
    total_tracks = 47 + num_custom  # T00..T46 + custom
    max_nfc_songs = 251  # Song #1..#251 (1-byte NFC ID 0x01..0xFB, 253 tracks total)

    # Factory tracks base size
    tracks = rom_stats.get("tracks", {})
    factory_end = rom_stats.get("factory_end", 0x4E5C27)

    # Delta if any factory song (#02, #18, #20, #21) is replaced by an override
    all_fit_in_place = True
    override_delta = 0
    for snum, variant in active_overrides.items():
        ov_info = get_factory_override_info(snum, variant)
        if not ov_info.get("available"):
            continue
        ti = snum + 1
        orig_sz = tracks[ti]["size_bytes"] if ti in tracks else ov_info.get("stock_slot_bytes", 120000)
        new_sz = ov_info.get("size_bytes", 0)
        if new_sz > orig_sz:
            all_fit_in_place = False
        if project.chip_size_mb == 16 or new_sz > orig_sz:
            override_delta += new_sz - orig_sz

    if project.chip_size_mb == 16:
        header_end = HEADER_16MB_T00_OFFSET
        orig_t00_off = tracks[0]["offset"] if 0 in tracks else 0x194
        factory_bytes_used = header_end + (factory_end - orig_t00_off) + override_delta
    else:
        needed_table_end = 0x14 + (total_tracks + 1) * 8
        if needed_table_end <= HEADER_8MB_FAST_T00_OFFSET and all_fit_in_place:
            # Fast delta layout keeps factory_end exact!
            factory_bytes_used = factory_end
        else:
            header_end = max(HEADER_8MB_FAST_T00_OFFSET, _align_up(needed_table_end, 16))
            orig_t00_off = tracks[0]["offset"] if 0 in tracks else 0x194
            # Sum exact size deltas across all overridden tracks when repacking
            repack_delta = 0
            for snum, variant in active_overrides.items():
                ov_info = get_factory_override_info(snum, variant)
                if not ov_info.get("available"):
                    continue
                ti = snum + 1
                orig_sz = tracks[ti]["size_bytes"] if ti in tracks else ov_info.get("stock_slot_bytes", 120000)
                repack_delta += ov_info.get("size_bytes", 0) - orig_sz
            factory_bytes_used = header_end + (factory_end - orig_t00_off) + repack_delta

    custom_bytes = 0
    has_estimates = False
    for cs in project.custom_songs:
        if cs.trd_size_bytes and not cs.encode_dirty:
            custom_bytes += cs.trd_size_bytes
        else:
            has_estimates = True
            dur = max(1.0, (cs.trim_end_s or 20.0) - (cs.trim_start_s or 0.0))
            custom_bytes += estimate_trd_bytes(dur, cs.bitrate_kbps or 36)

    used_bytes = factory_bytes_used + custom_bytes
    free_bytes = chip_bytes - used_bytes
    percent_used = round((used_bytes / chip_bytes) * 100.0, 2)
    est_remaining_sec_36k = max(0, int(free_bytes / (36 * 1000 / 8 * 1.015)))

    return {
        "chip_size_mb": project.chip_size_mb,
        "chip_bytes": chip_bytes,
        "factory_bytes": factory_bytes_used,
        "custom_bytes": custom_bytes,
        "used_bytes": used_bytes,
        "free_bytes": free_bytes,
        "percent_used": min(100.0, percent_used),
        "raw_percent_used": percent_used,
        "over_capacity": free_bytes < 0 or (45 + num_custom) > max_nfc_songs,
        "has_estimates": has_estimates,
        "total_songs": 45 + num_custom,
        "custom_song_count": num_custom,
        "est_remaining_seconds_36k": est_remaining_sec_36k,
        "factory_rom_available": rom_stats["available"],
    }


def _ensure_all_custom_songs_encoded(db: Session, project: Project) -> None:
    for cs in project.custom_songs:
        trd_p = resolve_data_path(cs.trd_path)
        if not cs.encode_dirty and trd_p and trd_p.is_file():
            continue
        src_p = resolve_data_path(cs.source_path)
        if not src_p or not src_p.is_file():
            raise RuntimeError(f"Fichier source manquant pour « {cs.title} »")
        song_dir = src_p.parent
        trd_out = song_dir / "track.trd"
        prev_out = song_dir / "preview_tritan.mp3"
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
        cs.trd_path = safe_rel_path(trd_out)
        cs.preview_mp3_path = safe_rel_path(prev_out)
        cs.trd_size_bytes = res["trd_size_bytes"]
        cs.encoded_duration_s = res["duration_s"]
        cs.encode_stats_json = json.dumps(res["stats"])
        cs.encode_dirty = False
    db.commit()


def generate_nfc_content(song_number: int) -> str:
    """Generate a ready-to-emulate Flipper Zero NTAG213 .nfc file for any song ID (1..251)."""
    if not (1 <= song_number <= 251):
        raise ValueError("Numéro de chanson NFC invalide (1..251)")
    # Standard factory-compatible NTAG213 UID/header used in song_list.csv (04F5BBC2 B82A4189 5A480000)
    # Page 0: 04 F5 BB C2, Page 1: B8 2A 41 89, Page 2: 5A 48 00 00, Page 7: 00 00 00 XX
    song_hex = f"{song_number:02X}"
    lines = [
        "Filetype: Flipper NFC device",
        "Version: 4",
        "Device type: NTAG/Ultralight",
        "UID: 04 F5 BB B8 2A 41 89",
        "ATQA: 00 44",
        "SAK: 00",
        "Data format version: 2",
        "NTAG/Ultralight type: NTAG213",
        "Signature: 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00",
        "Mifare version: 00 04 04 02 01 00 0F 03",
        "Counter 0: 0",
        "Tearing 0: 00",
        "Counter 1: 0",
        "Tearing 1: 00",
        "Counter 2: 0",
        "Tearing 2: 00",
        "Pages total: 45",
        "Pages read: 45",
        "Page 0: 04 F5 BB C2",
        "Page 1: B8 2A 41 89",
        "Page 2: 5A 48 00 00",
        "Page 3: E1 10 12 00",
        "Page 4: 01 03 A0 0C",
        "Page 5: 34 03 00 FE",
        "Page 6: 00 00 00 00",
        f"Page 7: 00 00 00 {song_hex}",
    ]
    for p in range(8, 40):
        lines.append(f"Page {p}: 00 00 00 00")
    lines += [
        "Page 40: 00 00 00 BD",
        "Page 41: 04 00 00 FF",
        "Page 42: 00 05 00 00",
        "Page 43: 00 00 00 00",
        "Page 44: 00 00 00 00",
        "Failed authentication attempts: 0",
    ]
    return "\n".join(lines) + "\n"


def build_project_rom(
    db: Session,
    project: Project,
    baseline_type: str | None = None,
    baseline_build_id: int | None = None,
) -> Build:
    """Build full 8 MB or 16 MB SPI flash image + verified U2PT delta patch."""
    rom_path = find_factory_rom_path()
    if rom_path is None:
        raise RuntimeError(
            "Dump SPI d'origine (u2_dump_original.bin) introuvable. Placez-le dans DATA_DIR/factory/."
        )

    _ensure_all_custom_songs_encoded(db, project)

    orig = rom_path.read_bytes()
    orig_cnt = struct.unpack_from("<H", orig, 0x12)[0]
    if orig_cnt != 47:
        raise RuntimeError(f"Table d'origine inattendue : {orig_cnt} pistes (47 attendues)")
    orig_entries = [list(struct.unpack_from("<2I", orig, 0x14 + i * 8)) for i in range(orig_cnt + 1)]
    orig_tracks = [orig[orig_entries[i][1] : orig_entries[i + 1][1]] for i in range(orig_cnt)]

    # Optional factory song version overrides (#02, #18, #20, #21)
    active_overrides = parse_project_factory_overrides(
        getattr(project, "factory_overrides_json", "{}"),
        legacy_nlu_flag=bool(project.use_uncensored_not_like_us),
    )
    override_blobs: dict[int, tuple[int, str, bytes]] = {}  # track_index -> (song_number, variant, trd_bytes)
    for snum, variant in sorted(active_overrides.items()):
        ov_info = get_factory_override_info(snum, variant)
        if not ov_info.get("available") or not ov_info.get("trd_path"):
            meta = FACTORY_OVERRIDE_SONGS.get(snum, {})
            vlabel = FACTORY_VERSION_LABELS_FR.get(variant, variant)
            raise RuntimeError(
                f"La version « {vlabel} » de {meta.get('title', f'#{snum}')} (#{snum:02d}) n'a pas encore été configurée par l'administrateur."
            )
        override_blobs[snum + 1] = (snum, variant, Path(ov_info["trd_path"]).read_bytes())

    # Load custom tracks
    custom_blobs: list[tuple[CustomSong, bytes]] = []
    for cs in project.custom_songs:
        trd_p = resolve_data_path(cs.trd_path)
        if not trd_p or not trd_p.is_file():
            raise RuntimeError(f"Piste encodée introuvable pour « {cs.title} »")
        custom_blobs.append((cs, trd_p.read_bytes()))

    total_tracks = orig_cnt + len(custom_blobs)
    if total_tracks > 253:
        raise RuntimeError("Limite matérielle NFC dépassée : maximum 251 chansons au total.")

    chip_size_mb = 16 if project.chip_size_mb == 16 else 8
    chip_bytes = CHIP_16MB_BYTES if chip_size_mb == 16 else CHIP_8MB_BYTES

    # Determine baseline image for U2PT delta patch
    if not baseline_type:
        if chip_size_mb == 16:
            baseline_type = "previous_build" if project.last_flashed_build_id else "blank_chip"
        else:
            baseline_type = "previous_build" if project.last_flashed_build_id else "factory_8mb"

    baseline_bytes: bytes
    used_baseline_build_id: int | None = None
    if baseline_type == "previous_build":
        bid = baseline_build_id or project.last_flashed_build_id
        prev_b = db.get(Build, bid) if bid else None
        if prev_b and prev_b.project_id != project.id:
            prev_b = None
        prev_p = resolve_data_path(prev_b.rom_path) if prev_b else None
        if prev_b and prev_p and prev_p.is_file() and prev_b.chip_size_mb == chip_size_mb:
            baseline_bytes = prev_p.read_bytes()
            used_baseline_build_id = prev_b.id
        else:
            baseline_type = "blank_chip" if chip_size_mb == 16 else "factory_8mb"
            baseline_bytes = (b"\xff" * chip_bytes) if chip_size_mb == 16 else orig
    elif baseline_type == "factory_8mb" and chip_size_mb == 8:
        baseline_bytes = orig
    else:
        baseline_type = "blank_chip"
        baseline_bytes = b"\xff" * chip_bytes

    # Assemble target SPI image (preserve untouched tail sectors from baseline so Flipper doesn't erase unused flash!)
    img = bytearray(baseline_bytes) if len(baseline_bytes) == chip_bytes else bytearray(b"\xff" * chip_bytes)
    img[0:0x14] = orig[0:0x14]

    needed_table_end = 0x14 + (total_tracks + 1) * 8
    overrides_fit_in_place = all(
        ti >= 3 and len(blob) <= len(orig_tracks[ti])
        for ti, (_snum, _var, blob) in override_blobs.items()
    )
    use_fast_8mb_layout = (
        chip_size_mb == 8
        and needed_table_end <= HEADER_8MB_FAST_T00_OFFSET
        and overrides_fit_in_place
    )

    entries: list[list[int]] = []
    if use_fast_8mb_layout:
        # Preserve factory T03..T46 at exact stock offsets for minimal Flipper sector erases!
        t00_off = HEADER_8MB_FAST_T00_OFFSET
        t01_off = t00_off + len(orig_tracks[0])
        t02_off = t01_off + len(orig_tracks[1])
        t03_off = orig_entries[3][1]
        t02_fit = trim_tritan_tail_frames(orig_tracks[2], t03_off - t02_off)

        img[0x14:t00_off] = b"\xff" * (t00_off - 0x14)
        img[t00_off:t01_off] = orig_tracks[0]
        img[t01_off:t02_off] = orig_tracks[1]
        img[t02_off:t03_off] = t02_fit
        factory_end = orig_entries[orig_cnt][1]
        img[t03_off:factory_end] = orig[t03_off:factory_end]

        entries = [[2, t00_off], [2, t01_off], [2, t02_off]] + [list(e) for e in orig_entries[3:orig_cnt]]

        for ti, (_snum, _var, blob) in override_blobs.items():
            slot_start = orig_entries[ti][1]
            slot_end = orig_entries[ti + 1][1]
            padded = blob + b"\xff" * (slot_end - slot_start - len(blob))
            img[slot_start:slot_end] = padded

        cur = factory_end
        for _cs, blob in custom_blobs:
            if cur + len(blob) > chip_bytes:
                raise RuntimeError("Mémoire flash 8 Mo insuffisante pour toutes les pistes.")
            entries.append([2, cur])
            img[cur : cur + len(blob)] = blob
            cur += len(blob)
        entries.append([2, cur])
        layout_mode = "8mb_fast_delta"
    else:
        # Contiguous layout (always used for 16 MB with 0x800 headroom, or 8 MB > 60 songs / oversized override)
        t00_off = HEADER_16MB_T00_OFFSET if chip_size_mb == 16 else max(HEADER_8MB_FAST_T00_OFFSET, _align_up(needed_table_end, 16))
        img[0x14:t00_off] = b"\xff" * (t00_off - 0x14)
        all_tracks = list(orig_tracks)
        for ti, (_snum, _var, blob) in override_blobs.items():
            all_tracks[ti] = blob
        for _cs, blob in custom_blobs:
            all_tracks.append(blob)

        cur = t00_off
        for blob in all_tracks:
            if cur + len(blob) > chip_bytes:
                raise RuntimeError(f"Mémoire flash {chip_size_mb} Mo insuffisante pour toutes les pistes.")
            entries.append([2, cur])
            img[cur : cur + len(blob)] = blob
            cur += len(blob)
        entries.append([2, cur])
        layout_mode = "16mb_headroom_0x800" if chip_size_mb == 16 else "8mb_repacked"

    table_end = 0x14 + len(entries) * 8
    if table_end > entries[0][1]:
        raise RuntimeError(f"Débordement de la table des pistes (0x{table_end:X} > 0x{entries[0][1]:X})")

    struct.pack_into("<H", img, 0x12, total_tracks)
    for idx, (ttype, off) in enumerate(entries):
        struct.pack_into("<2I", img, 0x14 + idx * 8, ttype, off)

    used_bytes = entries[-1][1]

    # Verify table monotonicity + full bit-exact decode on every modified/custom Subband track!
    for i in range(len(entries) - 1):
        if entries[i][1] >= entries[i + 1][1]:
            raise RuntimeError(f"Table des pistes non monotone à l'index {i}")
    verify_indices = set(range(orig_cnt, total_tracks))
    if use_fast_8mb_layout:
        verify_indices.add(2)  # T02 trimmed by 1 frame
    for ti in override_blobs:
        verify_indices.add(ti)
    for ti in sorted(verify_indices):
        raw = bytes(img[entries[ti][1] : entries[ti + 1][1]])
        _, info = tc.decode_tritan_to_mp3(raw)
        if not info["eof_clean"]:
            raise RuntimeError(f"Vérification audio échouée sur la piste T{ti:02d}")

    # Generate minimal 4 KB sector delta patch (U2PT) against baseline_bytes
    changed_sectors: list[int] = []
    scan_limit = min(chip_bytes, _align_up(used_bytes, 4096))
    for saddr in range(0, scan_limit, 4096):
        if img[saddr : saddr + 4096] != baseline_bytes[saddr : saddr + 4096]:
            changed_sectors.append(saddr)

    patch_buf = bytearray()
    patch_buf.extend(b"U2PT")
    patch_buf.extend(struct.pack("<I", len(changed_sectors)))
    for saddr in changed_sectors:
        patch_buf.extend(struct.pack("<I", saddr))
        patch_buf.extend(img[saddr : saddr + 4096])

    # Simulate applying patch to baseline_bytes and assert 100% match across the scanned range!
    sim = bytearray(baseline_bytes)
    magic, nsec = struct.unpack_from("<4sI", patch_buf, 0)
    if magic != b"U2PT" or nsec != len(changed_sectors):
        raise RuntimeError("Erreur interne génération U2PT")
    poff = 8
    for _ in range(nsec):
        saddr = struct.unpack_from("<I", patch_buf, poff)[0]
        sim[saddr : saddr + 4096] = patch_buf[poff + 4 : poff + 4 + 4096]
        poff += 4 + 4096
    if bytes(sim[:scan_limit]) != bytes(img[:scan_limit]):
        raise RuntimeError("Échec de vérification du patch U2PT simulé")

    # Persist build record & files
    rom_md5 = hashlib.md5(img).hexdigest()
    patch_md5 = hashlib.md5(patch_buf).hexdigest()

    # Build manifest with NFC IDs for every custom song
    catalog = {s["number"]: s for s in load_song_csv()}
    track_manifest = []
    for ti in range(2, total_tracks):
        snum = ti - 1
        off = entries[ti][1]
        sz = entries[ti + 1][1] - off
        if snum <= 45:
            meta = catalog[snum]
            ov_var = active_overrides.get(snum)
            ov_suffix = f" ({FACTORY_VERSION_LABELS_FR.get(ov_var, ov_var)})" if ov_var else ""
            track_manifest.append(
                {
                    "song_number": snum,
                    "hex": f"{snum:02X}",
                    "artist": meta["artist"],
                    "title": meta["title"] + ov_suffix,
                    "is_custom": False,
                    "override_variant": ov_var,
                    "offset": off,
                    "size_bytes": sz,
                }
            )
        else:
            cs = custom_blobs[snum - 46][0]
            track_manifest.append(
                {
                    "song_number": snum,
                    "hex": f"{snum:02X}",
                    "artist": cs.artist,
                    "title": cs.title,
                    "is_custom": True,
                    "duration_s": cs.encoded_duration_s,
                    "offset": off,
                    "size_bytes": sz,
                }
            )

    build = Build(
        project_id=project.id,
        chip_size_mb=chip_size_mb,
        baseline_type=baseline_type,
        baseline_build_id=used_baseline_build_id,
        rom_path="",
        patch_path="",
        rom_size_bytes=len(img),
        used_bytes=used_bytes,
        patch_sectors=len(changed_sectors),
        patch_size_bytes=len(patch_buf),
        track_count=total_tracks,
        rom_md5=rom_md5,
        patch_md5=patch_md5,
        manifest_json=json.dumps(
            {
                "layout_mode": layout_mode,
                "not_like_us_uncensored": active_overrides.get(18) == "uncensored",
                "factory_overrides": {str(k): v for k, v in active_overrides.items()},
                "tracks": track_manifest,
            },
            ensure_ascii=False,
        ),
    )
    db.add(build)
    db.flush()

    bdir = BUILDS_DIR / f"build_{build.id}"
    bdir.mkdir(parents=True, exist_ok=True)
    rom_file = bdir / f"vinyl_{chip_size_mb}MB.bin"
    patch_file = bdir / "u2_patch.bin"
    rom_file.write_bytes(img)
    patch_file.write_bytes(patch_buf)

    build.rom_path = safe_rel_path(rom_file)
    build.patch_path = safe_rel_path(patch_file)
    db.commit()
    db.refresh(build)
    return build
