#!/usr/bin/env python3
"""
Generate 1:1 print-ready US Letter (8.5" x 11") PDF sheets of miniature vinyl record sleeves
matching the authentic Mini Brands die-cut net:
  - Front cover ("face") on TOP (upright), Back cover ("dos") BELOW (rotated 180 deg)
  - Horizontal bottom fold between Front and Back
  - 10 mm (1 cm) interior glue flap ABOVE the Front cover (45 deg miter at top-left, tapered at opening)
  - 10 mm (1 cm) interior glue flap LEFT of the Front cover (45 deg miter at top-left, tapered at bottom fold)
  - Right side of Front / Back is the record opening
  - Clean artwork with cut lines & external crop marks only (no fold lines printed on artwork)

Supports both single-album sheets (`--front --back --copies`) and multi-album multi-page batches (`--batch`).
"""

import argparse
import io
import json
import math
import os
import cairo
from PIL import Image

MM_TO_PT = 72.0 / 25.4

# Supported paper sizes (mm)
PAPER_SIZES_MM: dict[str, tuple[float, float]] = {
    "letter": (215.9, 279.4),  # US Letter: 8.5" x 11"
    "a4": (210.0, 297.0),      # ISO A4: 210 mm x 297 mm
}
PAGE_W_MM = 215.9
PAGE_H_MM = 279.4

# Default folded sleeve specs (mm)
DEFAULT_W_MM = 46.75
DEFAULT_H_MM = 46.60
DEFAULT_TAB_MM = 10.00
DEFAULT_BLEED_MM = 1.00
DEFAULT_TAB_BLEED_MM = 0.80  # Artwork extension past top/left flap folds to prevent white edge crack


def mm(val: float) -> float:
    return val * MM_TO_PT


def replicate_edge_pad(img: Image.Image, pad_l: int, pad_t: int, pad_r: int, pad_b: int) -> Image.Image:
    """Pad an RGB image by replicating its outermost edge pixels (avoids cropping artwork)."""
    w, h = img.size
    out = Image.new("RGB", (w + pad_l + pad_r, h + pad_t + pad_b))
    out.paste(img, (pad_l, pad_t))

    if pad_l > 0:
        left_col = img.crop((0, 0, 1, h)).resize((pad_l, h), Image.Resampling.NEAREST)
        out.paste(left_col, (0, pad_t))
    if pad_r > 0:
        right_col = img.crop((w - 1, 0, w, h)).resize((pad_r, h), Image.Resampling.NEAREST)
        out.paste(right_col, (pad_l + w, pad_t))
    if pad_t > 0:
        top_row = out.crop((0, pad_t, out.width, pad_t + 1)).resize((out.width, pad_t), Image.Resampling.NEAREST)
        out.paste(top_row, (0, 0))
    if pad_b > 0:
        bot_row = out.crop((0, pad_t + h - 1, out.width, pad_t + h)).resize((out.width, pad_b), Image.Resampling.NEAREST)
        out.paste(bot_row, (0, pad_t + h))

    return out


def build_sleeve_artwork_surface(
    front_path: str,
    back_path: str,
    w_mm: float,
    h_mm: float,
    bleed_mm: float,
    dpi: int = 600,
) -> tuple[cairo.ImageSurface, float, float]:
    """
    Build a combined vertical (Front on top | Back rotated 180 deg below) Cairo ImageSurface
    at `dpi` resolution with `bleed_mm` edge-replicated bleed on all four outer edges.
    """
    px_per_mm = dpi / 25.4
    pw = int(round(w_mm * px_per_mm))
    ph = int(round(h_mm * px_per_mm))
    pb = int(round(bleed_mm * px_per_mm))

    front_im = Image.open(front_path).convert("RGB").resize((pw, ph), Image.Resampling.LANCZOS)
    back_im = (
        Image.open(back_path)
        .convert("RGB")
        .resize((pw, ph), Image.Resampling.LANCZOS)
        .rotate(180)
    )

    front_pad = replicate_edge_pad(front_im, pb, pb, pb, 0)
    back_pad = replicate_edge_pad(back_im, pb, 0, pb, pb)

    total_w_px = front_pad.width
    total_h_px = front_pad.height + back_pad.height
    combined = Image.new("RGB", (total_w_px, total_h_px))
    combined.paste(front_pad, (0, 0))
    combined.paste(back_pad, (0, front_pad.height))

    buf = io.BytesIO()
    combined.save(buf, format="PNG")
    buf.seek(0)
    surf = cairo.ImageSurface.create_from_png(buf)

    total_w_mm = w_mm + 2.0 * bleed_mm
    total_h_mm = 2.0 * h_mm + 2.0 * bleed_mm
    return surf, total_w_mm, total_h_mm


def draw_single_sleeve(
    ctx: cairo.Context,
    art_surf: cairo.ImageSurface,
    art_w_mm: float,
    art_h_mm: float,
    x_mm: float,
    y_mm: float,
    w_mm: float,
    h_mm: float,
    tab_mm: float,
    bleed_mm: float,
    tab_bleed_mm: float,
) -> None:
    """
    Draw one unfolded Mini Brands sleeve net with origin (x_mm, y_mm) at top-left of the Front panel.
    """
    ctx.save()
    ctx.translate(mm(x_mm), mm(y_mm))

    W = w_mm
    H = h_mm
    T = tab_mm
    B = bleed_mm
    TB = min(tab_bleed_mm, tab_mm)
    end_ch = min(4.0, T * 0.45)

    # 1. Paint artwork clipped cleanly to main panels + outer cut bleeds + subtle 0.8 mm fold-bleed onto flaps
    ctx.save()
    ctx.new_path()
    ctx.move_to(mm(0), mm(0))
    right_dx = end_ch * (TB / T)
    ctx.line_to(mm(TB), mm(-TB))
    ctx.line_to(mm(W - right_dx), mm(-TB))
    ctx.line_to(mm(W), mm(0))
    ctx.line_to(mm(W + B), mm(0))
    ctx.line_to(mm(W + B), mm(2 * H + B))
    ctx.line_to(mm(-B), mm(2 * H + B))
    ctx.line_to(mm(-B), mm(H))
    ctx.line_to(mm(0), mm(H))
    bot_dy = end_ch * (TB / T)
    ctx.line_to(mm(-TB), mm(H - bot_dy))
    ctx.line_to(mm(-TB), mm(TB))
    ctx.close_path()
    ctx.clip()

    ctx.save()
    ctx.translate(mm(-B), mm(-B))
    sx = mm(art_w_mm) / art_surf.get_width()
    sy = mm(art_h_mm) / art_surf.get_height()
    ctx.scale(sx, sy)
    ctx.set_source_surface(art_surf, 0, 0)
    ctx.get_source().set_filter(cairo.FILTER_BEST)
    ctx.paint()
    ctx.restore()

    ctx.restore()  # remove artwork clip

    # 2. Crisp solid CUT outlines around the two 10 mm white glue flaps
    ctx.save()
    ctx.set_source_rgb(0.12, 0.12, 0.12)
    ctx.set_line_width(0.40)
    ctx.set_line_join(cairo.LINE_JOIN_MITER)
    ctx.set_dash([])

    ctx.move_to(mm(0), mm(0))
    ctx.line_to(mm(T), mm(-T))
    ctx.line_to(mm(W - end_ch), mm(-T))
    ctx.line_to(mm(W), mm(0))
    ctx.stroke()

    ctx.move_to(mm(0), mm(0))
    ctx.line_to(mm(-T), mm(T))
    ctx.line_to(mm(-T), mm(H - end_ch))
    ctx.line_to(mm(0), mm(H))
    ctx.stroke()

    # Subtle light-gray "COLLER" label centered in each white glue flap (hidden inside when assembled)
    ctx.select_font_face("Sans", cairo.FONT_SLANT_NORMAL, cairo.FONT_WEIGHT_NORMAL)
    ctx.set_font_size(5.2)
    ctx.set_source_rgb(0.68, 0.68, 0.68)

    txt = "COLLER (rabat intérieur)"
    ext = ctx.text_extents(txt)
    ctx.move_to(mm((T + (W - end_ch)) / 2.0) - ext.width / 2.0, mm(-T / 2.0) + ext.height / 2.0)
    ctx.show_text(txt)

    ctx.save()
    ctx.translate(mm(-T / 2.0), mm((T + (H - end_ch)) / 2.0))
    ctx.rotate(-math.pi / 2.0)
    ctx.move_to(-ext.width / 2.0, ext.height / 2.0)
    ctx.show_text(txt)
    ctx.restore()
    ctx.restore()

    # 3. Ultra-fine continuous trim hairline on the artwork cut edges
    ctx.save()
    ctx.set_line_width(0.22)
    ctx.set_dash([])
    ctx.set_source_rgba(0.65, 0.65, 0.65, 0.45)
    ctx.move_to(mm(W), mm(0))
    ctx.line_to(mm(W), mm(2 * H))
    ctx.line_to(mm(0), mm(2 * H))
    ctx.line_to(mm(0), mm(H))
    ctx.stroke()
    ctx.restore()

    # 4. Crisp external BLACK CROP MARKS (for steel ruler + craft knife / trimmer)
    ctx.save()
    ctx.set_source_rgb(0.08, 0.08, 0.08)
    ctx.set_line_width(0.40)
    ctx.set_dash([])
    gap = B + 0.25
    mlen = 2.5

    # Right edge (x = W) top & bottom crop marks
    ctx.move_to(mm(W + gap), mm(0))
    ctx.line_to(mm(W + gap + mlen), mm(0))

    ctx.move_to(mm(W + gap), mm(2 * H))
    ctx.line_to(mm(W + gap + mlen), mm(2 * H))
    ctx.move_to(mm(W), mm(2 * H + gap))
    ctx.line_to(mm(W), mm(2 * H + gap + mlen))

    # Bottom-left of Back (x = 0, y = 2H) crop marks
    ctx.move_to(mm(-gap), mm(2 * H))
    ctx.line_to(mm(-gap - mlen), mm(2 * H))
    ctx.move_to(mm(0), mm(2 * H + gap))
    ctx.line_to(mm(0), mm(2 * H + gap + mlen))

    ctx.stroke()
    ctx.restore()

    ctx.restore()  # undo sleeve transform


def draw_header_and_footer(
    ctx: cairo.Context,
    title: str,
    w_mm: float,
    h_mm: float,
    tab_mm: float,
    copies_on_page: int,
    footer_y_mm: float,
    page_num: int = 1,
    total_pages: int = 1,
    page_w_mm: float = PAGE_W_MM,
    paper_label: str = "US Letter",
) -> None:
    """Draw concise header, cut legend, 50.0 mm calibration ruler, and assembly guide."""
    ctx.save()
    ctx.select_font_face("Sans", cairo.FONT_SLANT_NORMAL, cairo.FONT_WEIGHT_BOLD)
    ctx.set_font_size(6.8)
    ctx.set_source_rgb(0.15, 0.15, 0.15)

    header_y = 10.5
    left_x = 10.0 if page_w_mm < 213.0 else 12.0
    leg_x = page_w_mm - 30.9
    page_tag = f"  •  Page {page_num}/{total_pages}" if total_pages > 1 else ""
    header_text = (
        f"{title}{page_tag}  •  {paper_label}  •  Pliée : {w_mm:.2f} × {h_mm:.2f} mm "
        f"(rabats {tab_mm:.0f} mm)  •  {copies_on_page} copies  •  Imprimer à 100 %"
    )
    max_header_w_pt = mm(leg_x - left_x - 5.0)
    font_sz = 6.8
    ctx.set_font_size(font_sz)
    ext = ctx.text_extents(header_text)
    if ext.width > max_header_w_pt:
        font_sz = max(4.8, font_sz * (max_header_w_pt / ext.width))
        ctx.set_font_size(font_sz)
    ctx.move_to(mm(left_x), mm(header_y))
    ctx.show_text(header_text)

    # Top-right compact legend (cut line only)
    ctx.set_line_width(0.50)
    ctx.set_source_rgb(0.1, 0.1, 0.1)
    ctx.set_dash([])
    ctx.move_to(mm(leg_x), mm(header_y - 0.9))
    ctx.line_to(mm(leg_x + 5.5), mm(header_y - 0.9))
    ctx.stroke()

    ctx.select_font_face("Sans", cairo.FONT_SLANT_NORMAL, cairo.FONT_WEIGHT_NORMAL)
    ctx.set_font_size(6.5)
    ctx.move_to(mm(leg_x + 6.5), mm(header_y))
    ctx.show_text("Coupe")

    # Calibration ruler + assembly instructions right below the printed sleeves
    ruler_x = left_x
    ruler_y = footer_y_mm
    ruler_len = 50.0

    ctx.set_source_rgb(0.1, 0.1, 0.1)
    ctx.set_line_width(0.50)
    ctx.move_to(mm(ruler_x), mm(ruler_y))
    ctx.line_to(mm(ruler_x + ruler_len), mm(ruler_y))
    ctx.stroke()

    ctx.set_font_size(5.8)
    for d in range(0, 51, 5):
        tx = ruler_x + d
        th = 1.8 if d % 10 == 0 else 1.0
        ctx.move_to(mm(tx), mm(ruler_y - th))
        ctx.line_to(mm(tx), mm(ruler_y + 0.5))
        ctx.stroke()
        if d % 10 == 0:
            label = f"{d}" if d < 50 else "50 mm"
            ctx.move_to(mm(tx - 0.8), mm(ruler_y + 2.5))
            ctx.show_text(label)

    ctx.set_font_size(6.0)
    ctx.set_source_rgb(0.25, 0.25, 0.25)
    tx_info = ruler_x + ruler_len + 10.0
    ctx.move_to(mm(tx_info), mm(ruler_y - 0.8))
    ctx.show_text("Échelle 1:1 : cette règle doit mesurer exactement 50,0 mm.")
    ctx.move_to(mm(tx_info), mm(ruler_y + 2.4))
    ctx.show_text(
        "Montage : 1) Découpez  2) Pliez les 2 rabats derrière la face  3) Pliez le dos vers l'arrière et collez-le sur les rabats."
    )

    ctx.restore()


def generate_batch_pdf(
    items: list[dict],
    output_pdf: str,
    batch_title: str = "Pochettes vinyles miniatures",
    w_mm: float = DEFAULT_W_MM,
    h_mm: float = DEFAULT_H_MM,
    tab_mm: float = DEFAULT_TAB_MM,
    bleed_mm: float = DEFAULT_BLEED_MM,
    tab_bleed_mm: float = DEFAULT_TAB_BLEED_MM,
    dpi: int = 600,
    max_per_page: int = 6,
    paper_size: str = "letter",
) -> dict:
    """
    Generate a multi-page US Letter or A4 1:1 PDF from a list of album items:
      items = [{"front": ..., "back": ..., "title": ..., "count": int}, ...]
    Packs up to `max_per_page` (default 6 = 3 cols x 2 rows) per page.
    Any page with <= 3 sleeves puts them in a single top row so the bottom half of the cardstock stays reusable.
    """
    ps_key = "a4" if str(paper_size).lower() == "a4" else "letter"
    page_w_mm, page_h_mm = PAPER_SIZES_MM[ps_key]
    paper_label = "A4" if ps_key == "a4" else "US Letter"

    # Build artwork surface cache (one per unique (front, back) pair)
    art_cache: dict[tuple[str, str], tuple[cairo.ImageSurface, float, float]] = {}
    flat_slots: list[dict] = []
    for item in items:
        key = (item["front"], item["back"])
        if key not in art_cache:
            art_cache[key] = build_sleeve_artwork_surface(
                item["front"], item["back"], w_mm, h_mm, bleed_mm, dpi=dpi
            )
        for _ in range(int(item.get("count", 1))):
            flat_slots.append({"key": key, "title": item.get("title", "")})

    pages_slots = [
        flat_slots[i : i + max_per_page]
        for i in range(0, len(flat_slots), max_per_page)
    ]
    total_pages = len(pages_slots)

    unit_w = tab_mm + w_mm + bleed_mm
    unit_h = tab_mm + 2.0 * h_mm + bleed_mm

    os.makedirs(os.path.dirname(os.path.abspath(output_pdf)), exist_ok=True)
    pdf_surf = cairo.PDFSurface(output_pdf, mm(page_w_mm), mm(page_h_mm))
    ctx = cairo.Context(pdf_surf)

    for page_idx, slots in enumerate(pages_slots):
        if page_idx > 0:
            ctx.show_page()

        # White page background
        ctx.set_source_rgb(1.0, 1.0, 1.0)
        ctx.paint()

        n = len(slots)
        cols = min(n, 3)
        rows = math.ceil(n / cols)

        if cols == 2:
            col_gap = 20.0 if ps_key == "a4" else 22.0
        elif cols == 3:
            col_gap = 10.0
        else:
            col_gap = 0.0

        total_grid_w = cols * unit_w + (cols - 1) * col_gap
        margin_x = (page_w_mm - total_grid_w) / 2.0
        assert margin_x >= 7.0, f"Horizontal margin too tight: {margin_x:.2f} mm"

        row_gap = 14.0
        if rows == 1:
            top_margin_to_tab = 18.0
        else:
            # Leave ~17 mm top (header at 10.5 mm) and generous bottom margin for 50 mm ruler
            top_margin_to_tab = 18.0

        max_bottom_mm = 0.0
        for idx, slot in enumerate(slots):
            r = idx // cols
            c = idx % cols
            x_front = margin_x + tab_mm + c * (unit_w + col_gap)
            y_front = top_margin_to_tab + tab_mm + r * (unit_h + row_gap)
            art_surf, art_w_mm, art_h_mm = art_cache[slot["key"]]
            draw_single_sleeve(
                ctx=ctx,
                art_surf=art_surf,
                art_w_mm=art_w_mm,
                art_h_mm=art_h_mm,
                x_mm=x_front,
                y_mm=y_front,
                w_mm=w_mm,
                h_mm=h_mm,
                tab_mm=tab_mm,
                bleed_mm=bleed_mm,
                tab_bleed_mm=tab_bleed_mm,
            )
            max_bottom_mm = max(max_bottom_mm, y_front + 2.0 * h_mm + bleed_mm)

        # Unique titles on this page for the header
        page_titles = list(dict.fromkeys(s["title"] for s in slots if s["title"]))
        header_label = " / ".join(page_titles) if len(page_titles) <= 3 else batch_title

        footer_y_mm = min(max_bottom_mm + 11.0, page_h_mm - 11.5)
        draw_header_and_footer(
            ctx,
            header_label,
            w_mm,
            h_mm,
            tab_mm,
            n,
            footer_y_mm,
            page_num=page_idx + 1,
            total_pages=total_pages,
            page_w_mm=page_w_mm,
            paper_label=paper_label,
        )

    pdf_surf.finish()
    return {
        "output_pdf": output_pdf,
        "paper_size": ps_key,
        "total_copies": len(flat_slots),
        "total_pages": total_pages,
        "per_page": [len(p) for p in pages_slots],
        "folded_w_mm": w_mm,
        "folded_h_mm": h_mm,
        "tab_mm": tab_mm,
    }


def main():
    parser = argparse.ArgumentParser(description="Generate 1:1 US Letter PDF of mini vinyl sleeves.")
    parser.add_argument("--front", help="Path to front cover image (single-album mode)")
    parser.add_argument("--back", help="Path to back cover image (single-album mode)")
    parser.add_argument("--title", default="Pochettes vinyles", help="Header title")
    parser.add_argument("--copies", type=int, default=2, help="Number of copies (single-album mode)")
    parser.add_argument("--batch", help="Path to JSON batch file: [{front, back, title, count}, ...]")
    parser.add_argument("--out", required=True, help="Output PDF path")
    parser.add_argument("--width", type=float, default=DEFAULT_W_MM, help="Folded width in mm")
    parser.add_argument("--height", type=float, default=DEFAULT_H_MM, help="Folded height in mm")
    parser.add_argument("--tab", type=float, default=DEFAULT_TAB_MM, help="Glue flap width/height in mm")
    parser.add_argument("--bleed", type=float, default=DEFAULT_BLEED_MM, help="Outer bleed in mm")
    parser.add_argument("--dpi", type=int, default=600, help="Embedded artwork DPI")
    args = parser.parse_args()

    if args.batch:
        with open(args.batch, "r", encoding="utf-8") as f:
            items = json.load(f)
    else:
        if not args.front or not args.back:
            parser.error("Provide either --batch or both --front and --back.")
        items = [{"front": args.front, "back": args.back, "title": args.title, "count": args.copies}]

    info = generate_batch_pdf(
        items=items,
        output_pdf=args.out,
        batch_title=args.title,
        w_mm=args.width,
        h_mm=args.height,
        tab_mm=args.tab,
        bleed_mm=args.bleed,
        dpi=args.dpi,
    )
    for k, v in info.items():
        print(f"{k}: {v}")


if __name__ == "__main__":
    main()
