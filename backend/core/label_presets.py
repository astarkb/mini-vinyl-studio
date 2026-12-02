#!/usr/bin/env python3
"""
Generate a 1:1 print-ready US Letter (8.5" x 11") PDF of miniature vinyl record center
stickers (default Ø 14.3 mm) precisely aligned to an Avery 5160 Address Labels sheet
(3 columns × 10 rows of 2-5/8" × 1" = 66.675 mm × 25.400 mm peelable labels).

Features:
  - Authentic custom vector vinyl center label artwork for each album (infinite resolution)
  - 0.90 mm full bleed around each 14.30 mm circle (prevents white slivers when cutting/punching)
  - Ultra-fine trim hairline at Ø 14.30 mm + 4 external crosshair alignment ticks (great for 9/16" punch)
  - Packs up to 3 stickers per Avery 5160 label cell with >4.6 mm safety clearance to every label edge
  - Keeps all unused Avery 5160 labels 100% blank and reusable (header/ruler live in top/bottom non-label margins)
"""

import argparse
import json
import math
import os
import random
import cairo

MM_TO_PT = 72.0 / 25.4

# US Letter: 8.5" x 11" = 215.900 mm x 279.400 mm
PAGE_W_MM = 215.9
PAGE_H_MM = 279.4

# Exact Avery 5160 Address Labels physical sheet geometry (mm)
# Matches Avery5160AddressLabels - Locations.doc (3 cols × 10 rows, 1" × 2-5/8")
AVERY_COLS = 3
AVERY_ROWS = 10
AVERY_LEFT_MARGIN_MM = 0.1875 * 25.4    # 4.7625 mm (3/16")
AVERY_TOP_MARGIN_MM = 0.5000 * 25.4     # 12.7000 mm (1/2")
AVERY_LABEL_W_MM = 2.6250 * 25.4        # 66.6750 mm (2-5/8")
AVERY_LABEL_H_MM = 1.0000 * 25.4        # 25.4000 mm (1")
AVERY_H_GAP_MM = 0.1250 * 25.4          # 3.1750 mm (1/8")
AVERY_V_GAP_MM = 0.0                    # 0.0000 mm
AVERY_H_PITCH_MM = AVERY_LABEL_W_MM + AVERY_H_GAP_MM  # 69.8500 mm (2-3/4")
AVERY_V_PITCH_MM = AVERY_LABEL_H_MM + AVERY_V_GAP_MM  # 25.4000 mm (1")

DEFAULT_DIAMETER_MM = 14.30
DEFAULT_BLEED_MM = 0.90
DEFAULT_PITCH_X_MM = 20.00  # Center-to-center spacing of 3 stickers inside a 66.675 mm label


def mm(val: float) -> float:
    return val * MM_TO_PT


# ---------------------------------------------------------------------------
# Typography & Vector Helpers (coordinates in mm relative to label center 0,0)
# ---------------------------------------------------------------------------

def set_font(ctx: cairo.Context, family: str, size_pt: float,
             bold: bool = False, italic: bool = False) -> None:
    slant = cairo.FONT_SLANT_ITALIC if italic else cairo.FONT_SLANT_NORMAL
    weight = cairo.FONT_WEIGHT_BOLD if bold else cairo.FONT_WEIGHT_NORMAL
    ctx.select_font_face(family, slant, weight)
    ctx.set_font_size(size_pt)


def draw_centered_text(
    ctx: cairo.Context,
    text: str,
    cx_mm: float,
    cy_mm: float,
    max_w_mm: float,
    family: str,
    size_pt: float,
    color: tuple[float, float, float],
    bold: bool = False,
    italic: bool = False,
    scale_x: float = 1.0,
    scale_y: float = 1.0,
    stroke_color: tuple[float, float, float] | None = None,
    stroke_width_pt: float = 0.0,
    alpha: float = 1.0,
) -> None:
    """Draw text centered horizontally at cx_mm and vertically centered around cy_mm."""
    ctx.save()
    set_font(ctx, family, size_pt, bold=bold, italic=italic)
    ext = ctx.text_extents(text)
    rendered_w_pt = ext.width * scale_x
    max_w_pt = mm(max_w_mm)
    fit = 1.0
    if rendered_w_pt > max_w_pt and rendered_w_pt > 0:
        fit = max_w_pt / rendered_w_pt

    ctx.translate(mm(cx_mm), mm(cy_mm))
    ctx.scale(scale_x * fit, scale_y * fit)
    tx = -(ext.x_bearing + ext.width / 2.0)
    ty = -(ext.y_bearing + ext.height / 2.0)
    ctx.move_to(tx, ty)

    if stroke_color is not None and stroke_width_pt > 0:
        ctx.text_path(text)
        ctx.set_source_rgba(*stroke_color, alpha)
        ctx.set_line_width(stroke_width_pt / max(fit, 0.2))
        ctx.set_line_join(cairo.LINE_JOIN_ROUND)
        ctx.stroke_preserve()
        ctx.set_source_rgba(*color, alpha)
        ctx.fill()
    else:
        ctx.set_source_rgba(*color, alpha)
        ctx.show_text(text)
    ctx.restore()


def draw_curved_text(
    ctx: cairo.Context,
    text: str,
    radius_mm: float,
    center_angle_deg: float,
    family: str,
    size_pt: float,
    color: tuple[float, float, float],
    bold: bool = False,
    bottom: bool = True,
    tracking_pt: float = 0.12,
    alpha: float = 1.0,
) -> None:
    """
    Draw text along a circular arc centered at (0, 0).
    If bottom=True, characters read left-to-right along the bottom perimeter (angle ~90°).
    """
    ctx.save()
    set_font(ctx, family, size_pt, bold=bold)
    ctx.set_source_rgba(*color, alpha)
    r_pt = mm(radius_mm)

    advances = []
    for ch in text:
        ext = ctx.text_extents(ch)
        adv = ext.x_advance + tracking_pt
        advances.append((ch, ext, adv))
    total_w = sum(a for _, _, a in advances) - tracking_pt
    total_angle = total_w / r_pt

    center_rad = math.radians(center_angle_deg)
    if bottom:
        # Advance counter-clockwise (decreasing angle in Cairo's y-down coords)
        cur_angle = center_rad + total_angle / 2.0
    else:
        # Advance clockwise along top (increasing angle in Cairo's y-down coords)
        cur_angle = center_rad - total_angle / 2.0

    for ch, ext, adv in advances:
        half_ang = (adv / 2.0) / r_pt
        ang = cur_angle - half_ang if bottom else cur_angle + half_ang

        ctx.save()
        x = r_pt * math.cos(ang)
        y = r_pt * math.sin(ang)
        ctx.translate(x, y)
        if bottom:
            ctx.rotate(ang - math.pi / 2.0)
        else:
            ctx.rotate(ang + math.pi / 2.0)
        ctx.move_to(-ext.x_advance / 2.0, -(ext.y_bearing + ext.height / 2.0))
        ctx.show_text(ch)
        ctx.restore()

        cur_angle = cur_angle - (adv / r_pt) if bottom else cur_angle + (adv / r_pt)

    ctx.restore()


def draw_pressing_ring_and_spindle(
    ctx: cairo.Context,
    dark_bg: bool = False,
    spindle_diameter_mm: float = 1.45,
) -> None:
    """Draw authentic subtle vinyl pressing indentation ring + Mini Brands center spindle dot."""
    ctx.save()
    # Subtle inner pressing groove indentation ring (like real 12"/7" records)
    ring_col = (1.0, 1.0, 1.0, 0.14) if dark_bg else (0.0, 0.0, 0.0, 0.10)
    ctx.set_source_rgba(*ring_col)
    ctx.set_line_width(0.22)
    ctx.new_path()
    ctx.arc(0, 0, mm(2.35), 0, 2 * math.pi)
    ctx.stroke()

    # Center spindle dot (mimics real vinyl hole on solid Mini Brands disc)
    r_dot = mm(spindle_diameter_mm / 2.0)
    if dark_bg:
        # Subtle light halo so the dark spindle dot reads crisply on black/charcoal labels
        ctx.set_source_rgba(0.85, 0.85, 0.85, 0.45)
        ctx.set_line_width(0.32)
        ctx.new_path()
        ctx.arc(0, 0, r_dot + 0.25, 0, 2 * math.pi)
        ctx.stroke()

    ctx.set_source_rgb(0.06, 0.06, 0.06)
    ctx.new_path()
    ctx.arc(0, 0, r_dot, 0, 2 * math.pi)
    ctx.fill()

    # Tiny inner rim highlight inside spindle dot
    ctx.set_source_rgba(0.35, 0.35, 0.35, 0.45)
    ctx.set_line_width(0.18)
    ctx.new_path()
    ctx.arc(0, 0, r_dot - 0.15, 0, 2 * math.pi)
    ctx.stroke()
    ctx.restore()


# ---------------------------------------------------------------------------
# 6 Authentic Custom Vinyl Center Label Renderers (all in mm around 0,0)
# ---------------------------------------------------------------------------

def draw_label_sweet_caroline(ctx: cairo.Context, r_cut: float, r_bleed: float) -> None:
    """
    Neil Diamond – Sweet Caroline (1969 UNI Records 73047)
    Authentic bright golden-yellow UNI Records center label with 1969 psychedelic
    orange/magenta/purple horizontal rainbow band & classic UNI crest at top.
    """
    # Base golden-yellow background (matches Mini Brands booklet & classic UNI yellow)
    ctx.set_source_rgb(0.965, 0.805, 0.145)  # #F6CD25
    ctx.new_path()
    ctx.arc(0, 0, mm(r_bleed), 0, 2 * math.pi)
    ctx.fill()

    # Classic 1969 UNI horizontal psychedelic rainbow band across the upper third
    band_y = -4.15
    stripes = [
        (-1.15, 0.42, (0.91, 0.32, 0.13)),  # burnt tangerine
        (-0.73, 0.42, (0.85, 0.16, 0.35)),  # psychedelic magenta
        (-0.31, 0.42, (0.37, 0.17, 0.52)),  # deep violet
        (0.11, 0.38, (0.14, 0.48, 0.68)),   # retro cyan-blue
    ]
    for dy, sh, col in stripes:
        ctx.set_source_rgb(*col)
        ctx.rectangle(mm(-r_bleed), mm(band_y + dy), mm(2 * r_bleed), mm(sh))
        ctx.fill()

    # Black framing hairlines around the UNI band
    ctx.set_source_rgb(0.08, 0.08, 0.08)
    ctx.set_line_width(0.28)
    ctx.move_to(mm(-r_bleed), mm(band_y - 1.15))
    ctx.line_to(mm(r_bleed), mm(band_y - 1.15))
    ctx.move_to(mm(-r_bleed), mm(band_y + 0.49))
    ctx.line_to(mm(r_bleed), mm(band_y + 0.49))
    ctx.stroke()

    # Iconic UNI badge centered on the rainbow band
    bw, bh = 3.8, 2.15
    ctx.save()
    ctx.set_source_rgb(0.08, 0.08, 0.08)
    ctx.rectangle(mm(-bw / 2), mm(band_y - bh / 2 - 0.30), mm(bw), mm(bh))
    ctx.fill()
    ctx.set_source_rgb(0.965, 0.805, 0.145)
    ctx.set_line_width(0.32)
    ctx.rectangle(mm(-bw / 2 + 0.18), mm(band_y - bh / 2 - 0.12), mm(bw - 0.36), mm(bh - 0.36))
    ctx.stroke()
    ctx.restore()

    draw_centered_text(
        ctx, "UNI", 0.0, band_y - 0.30, 3.2,
        "URW Gothic", 4.4, (0.97, 0.82, 0.18), bold=True, scale_x=1.08
    )

    # Catalog / Side info flanking the spindle dot
    ink = (0.08, 0.07, 0.05)
    draw_centered_text(ctx, "STEREO", -4.05, -0.55, 3.5, "IBM Plex Sans Condensed", 2.0, ink, bold=True)
    draw_centered_text(ctx, "73047", -4.05, 0.55, 3.5, "IBM Plex Sans Condensed", 2.1, ink, bold=True)

    draw_centered_text(ctx, "SIDE 1", 4.05, -0.55, 3.5, "IBM Plex Sans Condensed", 2.0, ink, bold=True)
    draw_centered_text(ctx, "33⅓ RPM", 4.05, 0.55, 3.5, "IBM Plex Sans Condensed", 1.8, ink, bold=False)

    # Artist & Song Title below spindle (sized cleanly clear of curved rim text)
    draw_centered_text(ctx, "NEIL DIAMOND", 0.0, 2.05, 9.6, "IBM Plex Sans", 3.10, ink, bold=True)
    draw_centered_text(ctx, "SWEET CAROLINE", 0.0, 3.35, 8.2, "URW Bookman", 2.48, (0.72, 0.13, 0.10), bold=True)
    draw_centered_text(ctx, "(Neil Diamond) • 3:21", 0.0, 4.42, 7.2, "IBM Plex Sans", 1.48, ink, italic=True)

    # Vintage bottom curved rim text
    draw_curved_text(
        ctx, "UNIVERSAL CITY RECORDS • A DIVISION OF MCA INC.",
        radius_mm=6.28, center_angle_deg=90.0,
        family="IBM Plex Sans Condensed", size_pt=1.22, color=ink, bold=True, bottom=True
    )

    draw_pressing_ring_and_spindle(ctx, dark_bg=False)


def draw_label_delicious(ctx: cairo.Context, r_cut: float, r_bleed: float) -> None:
    """
    Nick Jonas – Delicious (Album: Spaceman, Island Records, 2021)
    Sleek deep cosmic charcoal-slate label (matching Mini Brands booklet) with icy-cyan
    accent ring, stylized 'Spa☽eman' moon logo, and Island palm emblem.
    """
    # Deep cosmic slate radial gradient
    pat = cairo.RadialGradient(0, 0, mm(0.8), 0, 0, mm(r_bleed))
    pat.add_color_stop_rgb(0.0, 0.165, 0.215, 0.265)  # subtle slate glow
    pat.add_color_stop_rgb(0.75, 0.105, 0.135, 0.170)
    pat.add_color_stop_rgb(1.0, 0.080, 0.105, 0.135)
    ctx.set_source(pat)
    ctx.new_path()
    ctx.arc(0, 0, mm(r_bleed), 0, 2 * math.pi)
    ctx.fill()

    cyan = (0.49, 0.78, 0.85)
    white = (0.96, 0.97, 0.98)
    orange = (0.94, 0.39, 0.19)

    # Subtle outer icy-cyan orbital ring
    ctx.set_source_rgba(*cyan, 0.55)
    ctx.set_line_width(0.32)
    ctx.new_path()
    ctx.arc(0, 0, mm(6.55), 0, 2 * math.pi)
    ctx.stroke()

    # Stylized "Spa☽eman" logo at top (replacing 'c' with crescent moon!)
    y_logo = -3.75
    ctx.save()
    set_font(ctx, "Space Grotesk", 3.9, bold=True)
    left_txt = "Spa"
    right_txt = "eman"
    ext_l = ctx.text_extents(left_txt)
    ext_r = ctx.text_extents(right_txt)
    moon_w_pt = 2.65
    gap_pt = 0.25
    total_w = ext_l.x_advance + gap_pt + moon_w_pt + gap_pt + ext_r.x_advance
    x0 = -total_w / 2.0
    baseline_y = mm(y_logo) - (ext_l.y_bearing + ext_l.height / 2.0)

    ctx.set_source_rgb(*white)
    ctx.move_to(x0, baseline_y)
    ctx.show_text(left_txt)

    # Draw crisp crescent moon '☽' where 'c' goes (facing left like the cover!)
    mcx = x0 + ext_l.x_advance + gap_pt + moon_w_pt * 0.45
    mcy = mm(y_logo) + 0.12
    mr = 1.30
    ctx.save()
    ctx.set_source_rgb(*cyan)
    ctx.new_path()
    ctx.arc(mcx, mcy, mr, -math.pi * 0.62, math.pi * 0.62)
    ctx.arc_negative(mcx - 0.55, mcy, mr * 0.88, math.pi * 0.52, -math.pi * 0.52)
    ctx.close_path()
    ctx.fill()
    ctx.restore()

    ctx.set_source_rgb(*white)
    ctx.move_to(x0 + ext_l.x_advance + gap_pt + moon_w_pt + gap_pt, baseline_y)
    ctx.show_text(right_txt)
    ctx.restore()

    # Artist subtitle with signature orange dot tightly aligned right after "NICK JONAS"
    ctx.save()
    set_font(ctx, "Space Grotesk", 2.35, bold=True)
    nj_txt = "NICK JONAS"
    ext_nj = ctx.text_extents(nj_txt)
    dot_r_pt = mm(0.20)
    dot_gap_pt = mm(0.24)
    tot_nj_w = ext_nj.width + dot_gap_pt + 2 * dot_r_pt
    nx0 = -tot_nj_w / 2.0 - ext_nj.x_bearing
    n_base_y = mm(-2.05) - (ext_nj.y_bearing + ext_nj.height / 2.0)
    ctx.set_source_rgb(*cyan)
    ctx.move_to(nx0, n_base_y)
    ctx.show_text(nj_txt)
    ctx.set_source_rgb(*orange)
    ctx.new_path()
    ctx.arc(nx0 + ext_nj.x_bearing + ext_nj.width + dot_gap_pt + dot_r_pt, n_base_y - dot_r_pt, dot_r_pt, 0, 2 * math.pi)
    ctx.fill()
    ctx.restore()

    # Side A & Island Records emblem flanking spindle
    draw_centered_text(ctx, "SIDE A", -4.10, -0.50, 3.5, "IBM Plex Sans Condensed", 1.9, white, bold=True)
    draw_centered_text(ctx, "33⅓ RPM", -4.10, 0.55, 3.5, "IBM Plex Sans Condensed", 1.65, cyan, bold=False)

    # Minimalist Island Records white badge + tiny palm silhouette on right
    ix, iy = 4.15, -0.15
    ctx.save()
    ctx.set_source_rgb(*white)
    ctx.new_path()
    ctx.arc(mm(ix), mm(iy), mm(0.95), 0, 2 * math.pi)
    ctx.fill()
    # Tiny dark palm trunk + fronds inside white sun circle
    ctx.set_source_rgb(0.11, 0.14, 0.17)
    ctx.set_line_width(0.32)
    ctx.new_path()
    ctx.move_to(mm(ix + 0.05), mm(iy + 0.78))
    ctx.curve_to(mm(ix - 0.15), mm(iy + 0.25), mm(ix - 0.10), mm(iy - 0.10), mm(ix + 0.05), mm(iy - 0.35))
    ctx.stroke()
    ctx.set_line_width(0.24)
    ctx.new_path()
    for ang_deg in (-155, -125, -45, -15, 20):
        a = math.radians(ang_deg)
        ctx.move_to(mm(ix + 0.05), mm(iy - 0.32))
        ctx.line_to(mm(ix + 0.05 + 0.58 * math.cos(a)), mm(iy - 0.32 + 0.48 * math.sin(a)))
    ctx.stroke()
    ctx.restore()
    draw_centered_text(ctx, "ISLAND", ix, iy + 1.38, 3.2, "IBM Plex Sans Condensed", 1.45, white, bold=True)

    # Featured Song Title below spindle
    draw_centered_text(ctx, "DELICIOUS", 0.0, 2.40, 9.6, "Space Grotesk", 3.5, white, bold=True)
    draw_centered_text(ctx, "TRACK 5  •  SPACEMAN LP", 0.0, 3.85, 8.2, "IBM Plex Sans", 1.55, cyan, bold=False)

    # Bottom curved rim text
    draw_curved_text(
        ctx, "© 2021 ISLAND RECORDS • A DIVISION OF UMG RECORDINGS, INC.",
        radius_mm=6.05, center_angle_deg=90.0,
        family="IBM Plex Sans Condensed", size_pt=1.22, color=(0.75, 0.84, 0.88), bold=False, bottom=True
    )

    draw_pressing_ring_and_spindle(ctx, dark_bg=True)


def draw_label_not_like_us(ctx: cairo.Context, r_cut: float, r_bleed: float) -> None:
    """
    Kendrick Lamar – Not Like Us (pgLang / Interscope Records, 2024)
    Bold vivid crimson-red center label (matching Mini Brands booklet) with iconic map-pin
    marker, sharp white & matte-black typography.
    """
    # Vivid crimson red fill
    ctx.set_source_rgb(0.845, 0.115, 0.115)  # #D71D1D
    ctx.new_path()
    ctx.arc(0, 0, mm(r_bleed), 0, 2 * math.pi)
    ctx.fill()

    white = (0.98, 0.98, 0.98)
    black = (0.07, 0.07, 0.07)

    # Crisp black inner frame ring
    ctx.set_source_rgb(*black)
    ctx.set_line_width(0.55)
    ctx.new_path()
    ctx.arc(0, 0, mm(6.50), 0, 2 * math.pi)
    ctx.stroke()

    # Iconic map-pin marker icon at top (white teardrop with black silhouette dot)
    px, py = 0.0, -4.55
    pr = 0.88
    ctx.save()
    ctx.set_source_rgb(*white)
    ctx.new_path()
    ctx.arc(mm(px), mm(py - 0.18), mm(pr), math.radians(-215), math.radians(35))
    ctx.line_to(mm(px), mm(py + 1.18))
    ctx.close_path()
    ctx.fill()
    # Black dot inside pin
    ctx.set_source_rgb(*black)
    ctx.new_path()
    ctx.arc(mm(px), mm(py - 0.18), mm(0.42), 0, 2 * math.pi)
    ctx.fill()
    ctx.restore()

    # Artist above center
    draw_centered_text(ctx, "KENDRICK LAMAR", 0.0, -2.25, 10.4, "IBM Plex Sans", 2.95, white, bold=True)

    # Flanking metadata
    draw_centered_text(ctx, "SIDE A", -4.15, 0.0, 3.4, "IBM Plex Sans Condensed", 2.05, black, bold=True)
    draw_centered_text(ctx, "45 RPM", 4.15, 0.0, 3.4, "IBM Plex Sans Condensed", 2.05, black, bold=True)

    # Bold track title below center
    draw_centered_text(ctx, "NOT LIKE US", 0.0, 2.25, 10.0, "IBM Plex Sans", 3.65, white, bold=True)

    # Crisp black divider line
    ctx.set_source_rgb(*black)
    ctx.set_line_width(0.45)
    ctx.new_path()
    ctx.move_to(mm(-3.0), mm(3.38))
    ctx.line_to(mm(3.0), mm(3.38))
    ctx.stroke()

    # Label credit
    draw_centered_text(ctx, "pgLang  •  INTERSCOPE", 0.0, 4.22, 8.2, "IBM Plex Sans Condensed", 1.85, black, bold=True)

    # Bottom curved rim text
    draw_curved_text(
        ctx, "© 2024 KENDRICK LAMAR • PROD. BY MUSTARD • INTERSCOPE RECORDS",
        radius_mm=5.92, center_angle_deg=90.0,
        family="IBM Plex Sans Condensed", size_pt=1.18, color=white, bold=False, bottom=True
    )

    draw_pressing_ring_and_spindle(ctx, dark_bg=True)


def draw_label_lola_young_messy(ctx: cairo.Context, r_cut: float, r_bleed: float) -> None:
    """
    Lola Young – Messy (This Wasn't Meant For You Anyway, 2024)
    Warm cream/off-white vinyl center label (matching Mini Brands booklet on red vinyl)
    with bold tall condensed vivid-red serif typography matching her cover art.
    """
    # Warm off-white cream paper background
    ctx.set_source_rgb(0.980, 0.962, 0.935)  # #FAF5EE
    ctx.new_path()
    ctx.arc(0, 0, mm(r_bleed), 0, 2 * math.pi)
    ctx.fill()

    red = (0.875, 0.115, 0.095)   # vivid Lola Young cover red
    ink = (0.11, 0.10, 0.10)

    # Double vivid red outer vinyl border rings
    ctx.set_source_rgb(*red)
    ctx.set_line_width(0.62)
    ctx.new_path()
    ctx.arc(0, 0, mm(6.60), 0, 2 * math.pi)
    ctx.stroke()

    ctx.set_line_width(0.22)
    ctx.new_path()
    ctx.arc(0, 0, mm(6.22), 0, 2 * math.pi)
    ctx.stroke()

    # Tall condensed red serif "lola young" at top (matches cover art!)
    draw_centered_text(
        ctx, "lola young", 0.0, -3.20, 9.6,
        "Noto Serif Display", 4.5, red, bold=True, scale_x=0.76, scale_y=1.18
    )

    # Side / Speed flanking spindle
    draw_centered_text(ctx, "SIDE A", -4.15, 0.0, 3.2, "IBM Plex Sans Condensed", 1.95, ink, bold=True)
    draw_centered_text(ctx, "33⅓ RPM", 4.15, 0.0, 3.2, "IBM Plex Sans Condensed", 1.85, ink, bold=True)

    # Tall condensed red serif "messy" below spindle
    draw_centered_text(
        ctx, "messy", 0.0, 2.15, 8.2,
        "Noto Serif Display", 4.6, red, bold=True, scale_x=0.78, scale_y=1.14
    )

    # Album subtitle (compact & well clear of curved rim text)
    draw_centered_text(
        ctx, "this wasn’t meant for you anyway", 0.0, 3.75, 7.6,
        "IBM Plex Sans", 1.38, ink, bold=True
    )

    # Bottom curved rim text
    draw_curved_text(
        ctx, "© 2024 DAY ONE ENTERTAINMENT • ISLAND RECORDS",
        radius_mm=5.65, center_angle_deg=90.0,
        family="IBM Plex Sans Condensed", size_pt=1.15, color=ink, bold=False, bottom=True
    )

    draw_pressing_ring_and_spindle(ctx, dark_bg=False)


def draw_label_angine_vol1(ctx: cairo.Context, r_cut: float, r_bleed: float) -> None:
    """
    Angine de Poitrine – Vol. 1 (2024)
    Pure crisp white vinyl label ringed with hand-styled black polka dots, metallic
    golden-ochre pyramid emblem, black-and-gold double-outlined typography & framed 'VOL. 1' box.
    """
    white = (0.99, 0.99, 0.99)
    black = (0.06, 0.06, 0.06)
    gold = (0.855, 0.655, 0.115)  # #DAA71D ochre gold

    # Crisp white base
    ctx.set_source_rgb(*white)
    ctx.new_path()
    ctx.arc(0, 0, mm(r_bleed), 0, 2 * math.pi)
    ctx.fill()

    # Organic hand-drawn black polka dots around the outer perimeter (r in [5.85, 8.05] mm)
    rng = random.Random(101)
    ctx.set_source_rgb(*black)
    num_outer = 28
    for i in range(num_outer):
        ang = (2 * math.pi * i / num_outer) + rng.uniform(-0.06, 0.06)
        rad = 6.38 + (0.48 if i % 2 == 0 else -0.22) + rng.uniform(-0.14, 0.14)
        dot_rx = rng.uniform(0.30, 0.44)
        dot_ry = rng.uniform(0.26, 0.40)
        rot = rng.uniform(0, math.pi)
        ctx.save()
        ctx.translate(mm(rad * math.cos(ang)), mm(rad * math.sin(ang)))
        ctx.rotate(rot)
        ctx.scale(mm(dot_rx), mm(dot_ry))
        ctx.new_path()
        ctx.arc(0, 0, 1.0, 0, 2 * math.pi)
        ctx.fill()
        ctx.restore()

    # Extra outer-bleed dots so polka dots wrap continuously past the cut line
    for i in range(20):
        ang = (2 * math.pi * i / 20.0) + 0.15 + rng.uniform(-0.05, 0.05)
        rad = 7.55 + rng.uniform(-0.18, 0.35)
        dot_r = rng.uniform(0.30, 0.42)
        ctx.new_path()
        ctx.arc(mm(rad * math.cos(ang)), mm(rad * math.sin(ang)), mm(dot_r), 0, 2 * math.pi)
        ctx.fill()

    # Clean white central disc bounded by double black-and-gold ring (generous breathing room)
    ctx.set_source_rgb(*white)
    ctx.new_path()
    ctx.arc(0, 0, mm(5.58), 0, 2 * math.pi)
    ctx.fill()

    ctx.set_source_rgb(*black)
    ctx.set_line_width(0.58)
    ctx.new_path()
    ctx.arc(0, 0, mm(5.58), 0, 2 * math.pi)
    ctx.stroke()

    ctx.set_source_rgb(*gold)
    ctx.set_line_width(0.34)
    ctx.new_path()
    ctx.arc(0, 0, mm(5.32), 0, 2 * math.pi)
    ctx.stroke()

    # Golden triangle emblem above artist name (matches front cover masks!)
    tx, ty = 0.0, -3.90
    ctx.save()
    ctx.new_path()
    ctx.move_to(mm(tx), mm(ty - 0.70))
    ctx.line_to(mm(tx + 0.76), mm(ty + 0.54))
    ctx.line_to(mm(tx - 0.76), mm(ty + 0.54))
    ctx.close_path()
    ctx.set_source_rgb(*gold)
    ctx.fill_preserve()
    ctx.set_source_rgb(*black)
    ctx.set_line_width(0.30)
    ctx.stroke()
    ctx.restore()

    # Band name with black fill & crisp gold outline (matches cover logo!)
    draw_centered_text(
        ctx, "ANGINE DE POITRINE", 0.0, -2.18, 8.6,
        "IBM Plex Sans Condensed", 2.75, black, bold=True,
        stroke_color=gold, stroke_width_pt=0.42
    )

    # French vinyl speed/side flanking spindle
    draw_centered_text(ctx, "FACE A", -3.45, 0.0, 2.8, "IBM Plex Sans Condensed", 1.85, black, bold=True)
    draw_centered_text(ctx, "33⅓", 3.45, 0.0, 2.8, "IBM Plex Sans Condensed", 1.90, black, bold=True)

    # Iconic framed "[ VOL. 1 ]" box below spindle (echoes back.png!)
    bx, by, bw, bh = 0.0, 2.20, 4.3, 1.72
    ctx.save()
    ctx.set_source_rgb(*white)
    ctx.rectangle(mm(bx - bw / 2), mm(by - bh / 2), mm(bw), mm(bh))
    ctx.fill()
    ctx.set_source_rgb(*black)
    ctx.set_line_width(0.55)
    ctx.rectangle(mm(bx - bw / 2), mm(by - bh / 2), mm(bw), mm(bh))
    ctx.stroke()
    ctx.set_source_rgb(*gold)
    ctx.set_line_width(0.30)
    ctx.rectangle(mm(bx - bw / 2 + 0.22), mm(by - bh / 2 + 0.22), mm(bw - 0.44), mm(bh - 0.44))
    ctx.stroke()
    ctx.restore()

    draw_centered_text(
        ctx, "VOL. 1", bx, by + 0.02, 3.7,
        "IBM Plex Sans Condensed", 3.30, black, bold=True,
        stroke_color=gold, stroke_width_pt=0.25
    )

    # Tiny tracklist cleanly nested inside the inner gold ring
    draw_centered_text(
        ctx, "SHERPA • TOHOGD • TAMEBSZ", 0.0, 3.85, 6.2,
        "IBM Plex Sans Condensed", 1.32, black, bold=True
    )

    draw_pressing_ring_and_spindle(ctx, dark_bg=False)


def draw_label_angine_vol2(ctx: cairo.Context, r_cut: float, r_bleed: float) -> None:
    """
    Angine de Poitrine – Vol. II (2026)
    Deep matte-black starry sky dotted with golden specks, iconic golden-amber two-tone
    pyramid centered behind the spindle, bold white 'ANGINE DE POITRINE' & 'VOL. II'.
    """
    black = (0.045, 0.045, 0.045)
    white = (0.97, 0.97, 0.97)
    gold_lt = (0.955, 0.710, 0.175)  # #F4B52D warm golden pyramid light face
    gold_dk = (0.765, 0.515, 0.105)  # #C3831B shaded pyramid right face

    # Deep matte black fill
    ctx.set_source_rgb(*black)
    ctx.new_path()
    ctx.arc(0, 0, mm(r_bleed), 0, 2 * math.pi)
    ctx.fill()

    # Tiny scattered golden stars across the night sky (clear of all text zones)
    rng = random.Random(2026)
    ctx.set_source_rgb(*gold_lt)
    for _ in range(80):
        ang = rng.uniform(0, 2 * math.pi)
        rad = math.sqrt(rng.uniform(0.10, 1.0)) * r_bleed
        sx = rad * math.cos(ang)
        sy = rad * math.sin(ang)
        # Keep stars clear of top title, side labels, VOL. II, tracklist, and bottom rim arc
        if abs(sy + 3.55) < 0.90 and abs(sx) < 5.3:
            continue
        if abs(sy) < 0.75 and 2.8 < abs(sx) < 5.8:
            continue
        if 2.1 < sy < 4.8 and abs(sx) < 4.5:
            continue
        if sy > 4.6 and rad > 5.2 and rad < 6.4:
            continue
        sr = rng.uniform(0.06, 0.135)
        ctx.new_path()
        ctx.arc(mm(sx), mm(sy), mm(sr), 0, 2 * math.pi)
        ctx.fill()

    # Iconic golden-amber two-tone pyramid centered behind the spindle dot
    apex = (0.0, -2.05)
    bl = (-2.90, 1.70)
    br = (2.90, 1.70)
    mid_base = (0.25, 1.70)

    # Left bright face
    ctx.set_source_rgb(*gold_lt)
    ctx.new_path()
    ctx.move_to(mm(apex[0]), mm(apex[1]))
    ctx.line_to(mm(bl[0]), mm(bl[1]))
    ctx.line_to(mm(mid_base[0]), mm(mid_base[1]))
    ctx.close_path()
    ctx.fill()

    # Right shaded face (stippled darker gold feel)
    ctx.set_source_rgb(*gold_dk)
    ctx.new_path()
    ctx.move_to(mm(apex[0]), mm(apex[1]))
    ctx.line_to(mm(mid_base[0]), mm(mid_base[1]))
    ctx.line_to(mm(br[0]), mm(br[1]))
    ctx.close_path()
    ctx.fill()

    # Crisp dark dots stippling on the right pyramid face (homage to cover art!)
    ctx.set_source_rgba(0.05, 0.05, 0.05, 0.45)
    for _ in range(28):
        u = rng.random()
        v = rng.random()
        if u + v > 1.0:
            u, v = 1.0 - u, 1.0 - v
        px = apex[0] + u * (mid_base[0] - apex[0]) + v * (br[0] - apex[0])
        py = apex[1] + u * (mid_base[1] - apex[1]) + v * (br[1] - apex[1])
        ctx.new_path()
        ctx.arc(mm(px), mm(py), mm(0.075), 0, 2 * math.pi)
        ctx.fill()

    # Thin outer golden ring
    ctx.set_source_rgba(*gold_lt, 0.65)
    ctx.set_line_width(0.28)
    ctx.new_path()
    ctx.arc(0, 0, mm(6.55), 0, 2 * math.pi)
    ctx.stroke()

    # Bold crisp white band title at top
    draw_centered_text(
        ctx, "ANGINE DE POITRINE", 0.0, -3.55, 10.2,
        "IBM Plex Sans Condensed", 3.00, white, bold=True
    )

    # Flanking side/speed labels in crisp white
    draw_centered_text(ctx, "FACE A", -4.45, 0.0, 3.0, "IBM Plex Sans Condensed", 1.85, white, bold=True)
    draw_centered_text(ctx, "33⅓", 4.45, 0.0, 3.0, "IBM Plex Sans Condensed", 1.90, white, bold=True)

    # Bold crisp white "VOL. II" below pyramid
    draw_centered_text(
        ctx, "VOL. II", 0.0, 2.88, 7.2,
        "IBM Plex Sans Condensed", 3.80, white, bold=True
    )

    # Tracklist in warm gold (cleanly inside rim text arc)
    draw_centered_text(
        ctx, "FABIENK • MATA ZYKLEK • SARNIEZZ", 0.0, 4.22, 7.2,
        "IBM Plex Sans Condensed", 1.32, gold_lt, bold=True
    )

    # Bottom curved rim text
    draw_curved_text(
        ctx, "SPECTACLES BONZAÏ • MMXXVI",
        radius_mm=5.92, center_angle_deg=90.0,
        family="IBM Plex Sans Condensed", size_pt=1.20, color=(0.82, 0.82, 0.82), bold=False, bottom=True
    )

    draw_pressing_ring_and_spindle(ctx, dark_bg=True)


def draw_label_birds_of_a_feather(ctx: cairo.Context, r_cut: float, r_bleed: float) -> None:
    """
    Billie Eilish – Birds of a Feather (Album: HIT ME HARD AND SOFT, Darkroom / Interscope, 2024)
    Deep abyssal underwater ocean-blue gradient with subtle sunlit surface glow, minimalist
    white open-door emblem from the cover, crisp white & ice-cyan typography.
    """
    # Deep underwater ocean-blue vertical gradient (sunlit top -> abyssal midnight blue bottom)
    pat = cairo.LinearGradient(0, mm(-r_bleed), 0, mm(r_bleed))
    pat.add_color_stop_rgb(0.0, 0.135, 0.405, 0.755)   # sunlit underwater cobalt
    pat.add_color_stop_rgb(0.45, 0.065, 0.215, 0.495)  # deep ocean blue
    pat.add_color_stop_rgb(1.0, 0.025, 0.080, 0.210)   # abyssal navy
    ctx.set_source(pat)
    ctx.new_path()
    ctx.arc(0, 0, mm(r_bleed), 0, 2 * math.pi)
    ctx.fill()

    white = (0.965, 0.980, 1.0)
    ice = (0.580, 0.815, 0.980)

    # Soft underwater halo glow behind the top open doorway
    glow = cairo.RadialGradient(0, mm(-4.65), mm(0.2), 0, mm(-4.65), mm(3.2))
    glow.add_color_stop_rgba(0.0, 0.72, 0.89, 1.0, 0.35)
    glow.add_color_stop_rgba(1.0, 0.14, 0.42, 0.78, 0.0)
    ctx.set_source(glow)
    ctx.new_path()
    ctx.arc(0, mm(-4.65), mm(3.2), 0, 2 * math.pi)
    ctx.fill()

    # Subtle outer ice-blue orbital ring
    ctx.set_source_rgba(*ice, 0.55)
    ctx.set_line_width(0.32)
    ctx.new_path()
    ctx.arc(0, 0, mm(6.55), 0, 2 * math.pi)
    ctx.stroke()

    # Minimalist white open-door emblem at top (homage to HIT ME HARD AND SOFT cover!)
    dx, dy = 0.0, -4.65
    dw, dh = 1.95, 1.05
    ctx.save()
    # Bright open doorway trapezoid (perspective view looking up from underwater)
    ctx.set_source_rgba(0.95, 0.98, 1.0, 0.92)
    ctx.new_path()
    ctx.move_to(mm(dx - dw / 2), mm(dy - dh / 2))
    ctx.line_to(mm(dx + dw / 2), mm(dy - dh / 2))
    ctx.line_to(mm(dx + dw * 0.42), mm(dy + dh / 2))
    ctx.line_to(mm(dx - dw * 0.42), mm(dy + dh / 2))
    ctx.close_path()
    ctx.fill()
    # Slightly ajar door panel silhouette inside right side
    ctx.set_source_rgb(0.055, 0.185, 0.435)
    ctx.new_path()
    ctx.move_to(mm(dx + 0.12), mm(dy - dh / 2 + 0.08))
    ctx.line_to(mm(dx + dw / 2 - 0.10), mm(dy - dh / 2 + 0.08))
    ctx.line_to(mm(dx + dw * 0.42 - 0.10), mm(dy + dh / 2 - 0.08))
    ctx.line_to(mm(dx + 0.25), mm(dy + dh / 2 - 0.08))
    ctx.close_path()
    ctx.fill()
    ctx.restore()

    # Artist above center
    draw_centered_text(
        ctx, "BILLIE EILISH", 0.0, -2.25, 10.0,
        "IBM Plex Sans", 3.15, white, bold=True
    )

    # Flanking metadata
    draw_centered_text(ctx, "SIDE A", -4.15, 0.0, 3.3, "IBM Plex Sans Condensed", 1.95, ice, bold=True)
    draw_centered_text(ctx, "33⅓ RPM", 4.15, 0.0, 3.3, "IBM Plex Sans Condensed", 1.85, ice, bold=True)

    # Featured song title below center (generous clearance from curved rim text)
    draw_centered_text(
        ctx, "BIRDS OF A FEATHER", 0.0, 2.15, 9.2,
        "IBM Plex Sans Condensed", 2.90, white, bold=True
    )

    # Album subtitle
    draw_centered_text(
        ctx, "HIT ME HARD AND SOFT", 0.0, 3.45, 8.2,
        "IBM Plex Sans", 1.62, ice, bold=True
    )

    # Label credit
    draw_centered_text(
        ctx, "DARKROOM  •  INTERSCOPE", 0.0, 4.45, 7.2,
        "IBM Plex Sans Condensed", 1.42, white, bold=False, alpha=0.88
    )

    # Bottom curved rim text
    draw_curved_text(
        ctx, "© 2024 DARKROOM / INTERSCOPE RECORDS • ALL RIGHTS RESERVED",
        radius_mm=6.00, center_angle_deg=90.0,
        family="IBM Plex Sans Condensed", size_pt=1.18, color=ice, bold=False, bottom=True
    )

    draw_pressing_ring_and_spindle(ctx, dark_bg=True)


# ---------------------------------------------------------------------------
# Shared Vector Label Primitives for the 40 Remaining Original Songs
# (All text >= 2.0 pt, no subtitles, no song numbers/IDs, high contrast)
# ---------------------------------------------------------------------------

def _fill_disc_bg(ctx: cairo.Context, r_bleed: float, bg: tuple[float, float, float],
                  rim: tuple[float, float, float] | None = None) -> None:
    if rim is not None:
        pat = cairo.RadialGradient(0, 0, mm(1.0), 0, 0, mm(r_bleed))
        pat.add_color_stop_rgb(0.0, *bg)
        pat.add_color_stop_rgb(0.78, *bg)
        pat.add_color_stop_rgb(1.0, *rim)
        ctx.set_source(pat)
    else:
        ctx.set_source_rgb(*bg)
    ctx.new_path()
    ctx.arc(0, 0, mm(r_bleed), 0, 2 * math.pi)
    ctx.fill()


def _draw_outer_ring(ctx: cairo.Context, r_mm: float, color: tuple[float, float, float],
                     width_pt: float = 0.55, alpha: float = 0.90) -> None:
    ctx.save()
    ctx.set_source_rgba(*color, alpha)
    ctx.set_line_width(width_pt)
    ctx.new_path()
    ctx.arc(0, 0, mm(r_mm), 0, 2 * math.pi)
    ctx.stroke()
    ctx.restore()


def _draw_record_badge(ctx: cairo.Context, text: str, cy_mm: float,
                       box_col: tuple[float, float, float],
                       txt_col: tuple[float, float, float],
                       w_mm: float = 5.4, h_mm: float = 1.65, size_pt: float = 2.6,
                       family: str = "IBM Plex Sans") -> None:
    ctx.save()
    ctx.set_source_rgb(*box_col)
    ctx.rectangle(mm(-w_mm / 2.0), mm(cy_mm - h_mm / 2.0), mm(w_mm), mm(h_mm))
    ctx.fill()
    ctx.restore()
    draw_centered_text(ctx, text, 0.0, cy_mm, w_mm - 0.5, family, size_pt, txt_col, bold=True)


def _draw_band_label(
    ctx: cairo.Context,
    r_bleed: float,
    bg: tuple[float, float, float],
    band_col: tuple[float, float, float],
    ink: tuple[float, float, float],
    accent: tuple[float, float, float],
    badge: str,
    badge_txt: tuple[float, float, float],
    artist: str,
    title: str,
    dark_bg: bool,
    band_y: float = -3.45,
    band_h: float = 1.85,
    title_family: str = "IBM Plex Sans",
    rim: tuple[float, float, float] | None = None,
) -> None:
    _fill_disc_bg(ctx, r_bleed, bg, rim=rim)
    ctx.set_source_rgb(*band_col)
    ctx.rectangle(mm(-r_bleed), mm(band_y - band_h / 2.0), mm(2 * r_bleed), mm(band_h))
    ctx.fill()
    _draw_outer_ring(ctx, 6.45, accent, width_pt=0.45, alpha=0.85)
    if badge:
        draw_centered_text(ctx, badge, 0.0, band_y, 7.6, "IBM Plex Sans", 2.85, badge_txt, bold=True)
    draw_centered_text(ctx, artist, 0.0, 2.25, 9.6, "IBM Plex Sans", 2.80, ink, bold=True)
    draw_centered_text(ctx, title, 0.0, 4.05, 8.6, title_family, 2.45, accent, bold=True)
    draw_pressing_ring_and_spindle(ctx, dark_bg=dark_bg)


def _draw_split_label(
    ctx: cairo.Context,
    r_bleed: float,
    top_col: tuple[float, float, float],
    bot_col: tuple[float, float, float],
    top_txt: tuple[float, float, float],
    bot_txt: tuple[float, float, float],
    accent: tuple[float, float, float],
    badge: str,
    artist: str,
    title: str,
    dark_bg: bool,
    split_y: float = -0.35,
    title_family: str = "IBM Plex Sans",
) -> None:
    _fill_disc_bg(ctx, r_bleed, bot_col)
    ctx.save()
    ctx.set_source_rgb(*top_col)
    ctx.rectangle(mm(-r_bleed), mm(-r_bleed), mm(2 * r_bleed), mm(r_bleed + split_y))
    ctx.fill()
    ctx.restore()
    ctx.set_source_rgb(*accent)
    ctx.set_line_width(0.45)
    ctx.move_to(mm(-r_bleed), mm(split_y))
    ctx.line_to(mm(r_bleed), mm(split_y))
    ctx.stroke()
    _draw_outer_ring(ctx, 6.45, accent, width_pt=0.40, alpha=0.75)
    if badge:
        draw_centered_text(ctx, badge, 0.0, -3.55, 7.4, "IBM Plex Sans", 2.95, top_txt, bold=True)
    draw_centered_text(ctx, artist, 0.0, 2.25, 9.6, "IBM Plex Sans", 2.75, bot_txt, bold=True)
    draw_centered_text(ctx, title, 0.0, 4.05, 8.6, title_family, 2.40, accent, bold=True)
    draw_pressing_ring_and_spindle(ctx, dark_bg=dark_bg)


def _draw_crest_label(
    ctx: cairo.Context,
    r_bleed: float,
    bg: tuple[float, float, float],
    ink: tuple[float, float, float],
    accent: tuple[float, float, float],
    badge: str,
    badge_box: tuple[float, float, float],
    badge_txt: tuple[float, float, float],
    artist: str,
    title: str,
    dark_bg: bool,
    title_family: str = "URW Bookman",
    rim: tuple[float, float, float] | None = None,
) -> None:
    _fill_disc_bg(ctx, r_bleed, bg, rim=rim)
    _draw_outer_ring(ctx, 6.42, accent, width_pt=0.65, alpha=0.92)
    _draw_outer_ring(ctx, 5.95, ink, width_pt=0.25, alpha=0.45)
    _draw_record_badge(ctx, badge, -3.55, badge_box, badge_txt, w_mm=5.6, h_mm=1.65, size_pt=2.55)
    draw_centered_text(ctx, artist, 0.0, 2.25, 9.4, "IBM Plex Sans", 2.75, ink, bold=True)
    draw_centered_text(ctx, title, 0.0, 4.02, 8.4, title_family, 2.40, accent, bold=True)
    draw_pressing_ring_and_spindle(ctx, dark_bg=dark_bg)


# --- 40 Bespoke Mini Brands Vinyl Center Label Renderers ---

def draw_label_squabble_up(ctx: cairo.Context, r_cut: float, r_bleed: float) -> None:
    _fill_disc_bg(ctx, r_bleed, (0.94, 0.94, 0.93), rim=(0.82, 0.82, 0.80))
    _draw_outer_ring(ctx, 6.45, (0.08, 0.08, 0.09), width_pt=0.75)
    _draw_outer_ring(ctx, 5.90, (0.08, 0.08, 0.09), width_pt=0.25, alpha=0.6)
    _draw_record_badge(ctx, "GNX", -3.60, (0.08, 0.08, 0.09), (0.96, 0.96, 0.95), w_mm=4.4, h_mm=1.75, size_pt=3.2)
    draw_centered_text(ctx, "KENDRICK LAMAR", 0.0, 2.25, 9.4, "IBM Plex Sans", 2.65, (0.08, 0.08, 0.09), bold=True)
    draw_centered_text(ctx, "SQUABBLE UP", 0.0, 4.05, 8.4, "IBM Plex Sans", 2.45, (0.08, 0.08, 0.09), bold=True)
    draw_pressing_ring_and_spindle(ctx, dark_bg=False)


def draw_label_low_down(ctx: cairo.Context, r_cut: float, r_bleed: float) -> None:
    _draw_band_label(
        ctx, r_bleed, bg=(0.14, 0.11, 0.28), rim=(0.07, 0.06, 0.16),
        band_col=(0.94, 0.76, 0.16), ink=(0.96, 0.96, 0.98), accent=(0.94, 0.76, 0.16),
        badge="MY TURN", badge_txt=(0.08, 0.07, 0.12),
        artist="LIL BABY", title="LOW DOWN", dark_bg=True,
    )


def draw_label_every_breath_you_take(ctx: cairo.Context, r_cut: float, r_bleed: float) -> None:
    _draw_band_label(
        ctx, r_bleed, bg=(0.09, 0.09, 0.10), rim=(0.05, 0.05, 0.06),
        band_col=(0.88, 0.58, 0.14), ink=(0.96, 0.95, 0.92), accent=(0.94, 0.72, 0.22),
        badge="STING", badge_txt=(0.06, 0.06, 0.06),
        artist="STING", title="EVERY BREATH YOU TAKE", dark_bg=True,
    )


def draw_label_message_in_a_bottle(ctx: cairo.Context, r_cut: float, r_bleed: float) -> None:
    _draw_crest_label(
        ctx, r_bleed, bg=(0.10, 0.10, 0.11), rim=(0.06, 0.06, 0.07),
        ink=(0.96, 0.95, 0.92), accent=(0.94, 0.74, 0.18),
        badge="A&M", badge_box=(0.94, 0.74, 0.18), badge_txt=(0.08, 0.08, 0.08),
        artist="STING", title="MESSAGE IN A BOTTLE", dark_bg=True, title_family="IBM Plex Sans",
    )


def draw_label_dance_dance(ctx: cairo.Context, r_cut: float, r_bleed: float) -> None:
    _draw_split_label(
        ctx, r_bleed, top_col=(0.66, 0.10, 0.12), bot_col=(0.95, 0.92, 0.85),
        top_txt=(0.97, 0.93, 0.84), bot_txt=(0.10, 0.08, 0.08), accent=(0.66, 0.10, 0.12),
        badge="ISLAND", artist="FALL OUT BOY", title="DANCE, DANCE", dark_bg=False,
        title_family="URW Bookman",
    )


def draw_label_thunder(ctx: cairo.Context, r_cut: float, r_bleed: float) -> None:
    _fill_disc_bg(ctx, r_bleed, (0.06, 0.06, 0.08))
    # Vertical rainbow prism beam behind spindle
    beam_cols = [
        (0.92, 0.22, 0.22), (0.95, 0.58, 0.16), (0.95, 0.88, 0.22),
        (0.24, 0.78, 0.42), (0.22, 0.62, 0.94), (0.58, 0.28, 0.86),
    ]
    bw = 0.55
    start_x = -len(beam_cols) * bw / 2.0
    for i, col in enumerate(beam_cols):
        ctx.set_source_rgba(*col, 0.88)
        ctx.rectangle(mm(start_x + i * bw), mm(-r_bleed), mm(bw), mm(2 * r_bleed))
        ctx.fill()
    # Dark horizontal plate for crisp text readability
    ctx.set_source_rgba(0.05, 0.05, 0.07, 0.90)
    ctx.rectangle(mm(-r_bleed), mm(1.25), mm(2 * r_bleed), mm(4.10))
    ctx.fill()
    draw_centered_text(ctx, "EVOLVE", 0.0, -3.65, 6.2, "Space Grotesk", 3.0, (0.98, 0.98, 0.99), bold=True, stroke_color=(0.04, 0.04, 0.06), stroke_width_pt=0.6)
    draw_centered_text(ctx, "IMAGINE DRAGONS", 0.0, 2.25, 9.4, "IBM Plex Sans", 2.50, (0.92, 0.94, 0.96), bold=True)
    draw_centered_text(ctx, "THUNDER", 0.0, 4.05, 8.2, "Space Grotesk", 2.90, (0.98, 0.86, 0.26), bold=True)
    draw_pressing_ring_and_spindle(ctx, dark_bg=True)


def draw_label_youngblood(ctx: cairo.Context, r_cut: float, r_bleed: float) -> None:
    # Iconic black & white horizontal stripes seen in Mini Brands booklet
    _fill_disc_bg(ctx, r_bleed, (0.97, 0.97, 0.97))
    stripe_h = 1.45
    y = -r_bleed
    idx = 0
    while y < r_bleed:
        if idx % 2 == 0:
            ctx.set_source_rgb(0.07, 0.07, 0.08)
            ctx.rectangle(mm(-r_bleed), mm(y), mm(2 * r_bleed), mm(stripe_h))
            ctx.fill()
        y += stripe_h
        idx += 1
    _draw_record_badge(ctx, "5SOS", -3.55, (0.92, 0.14, 0.36), (0.98, 0.98, 0.99), w_mm=4.6, h_mm=1.65, size_pt=2.9)
    ctx.set_source_rgba(0.98, 0.98, 0.98, 0.94)
    ctx.rectangle(mm(-5.2), mm(1.30), mm(10.4), mm(3.75))
    ctx.fill()
    draw_centered_text(ctx, "5 SECONDS OF SUMMER", 0.0, 2.25, 9.6, "IBM Plex Sans", 2.30, (0.08, 0.08, 0.09), bold=True)
    draw_centered_text(ctx, "YOUNGBLOOD", 0.0, 3.95, 8.6, "IBM Plex Sans", 2.75, (0.86, 0.12, 0.34), bold=True)
    draw_pressing_ring_and_spindle(ctx, dark_bg=False)


def draw_label_sugar_were_goin_down(ctx: cairo.Context, r_cut: float, r_bleed: float) -> None:
    _draw_crest_label(
        ctx, r_bleed, bg=(0.94, 0.90, 0.82), rim=(0.85, 0.78, 0.66),
        ink=(0.12, 0.08, 0.07), accent=(0.62, 0.11, 0.13),
        badge="ISLAND", badge_box=(0.62, 0.11, 0.13), badge_txt=(0.96, 0.93, 0.86),
        artist="FALL OUT BOY", title="SUGAR, WE'RE GOIN DOWN", dark_bg=False,
    )


def draw_label_brick_house(ctx: cairo.Context, r_cut: float, r_bleed: float) -> None:
    _draw_band_label(
        ctx, r_bleed, bg=(0.18, 0.25, 0.56), rim=(0.10, 0.14, 0.38),
        band_col=(0.82, 0.86, 0.94), ink=(0.97, 0.97, 0.99), accent=(0.66, 0.80, 0.98),
        badge="MOTOWN", badge_txt=(0.10, 0.14, 0.38),
        artist="COMMODORES", title="BRICK HOUSE", dark_bg=True,
    )


def draw_label_imagination(ctx: cairo.Context, r_cut: float, r_bleed: float) -> None:
    _draw_band_label(
        ctx, r_bleed, bg=(0.10, 0.11, 0.14), rim=(0.06, 0.07, 0.09),
        band_col=(0.24, 0.58, 0.84), ink=(0.96, 0.97, 0.98), accent=(0.48, 0.78, 0.96),
        badge="ISLAND", badge_txt=(0.98, 0.98, 0.99),
        artist="SHAWN MENDES", title="IMAGINATION", dark_bg=True,
    )


def draw_label_abc(ctx: cairo.Context, r_cut: float, r_bleed: float) -> None:
    _fill_disc_bg(ctx, r_bleed, (0.11, 0.26, 0.64), rim=(0.07, 0.16, 0.44))
    _draw_outer_ring(ctx, 6.45, (0.96, 0.96, 0.98), width_pt=0.50, alpha=0.85)
    # Colorful ABC blocks at top
    blocks = [("A", (0.88, 0.20, 0.22), -1.75), ("B", (0.96, 0.78, 0.14), 0.0), ("C", (0.20, 0.68, 0.88), 1.75)]
    for ch, col, bx in blocks:
        ctx.set_source_rgb(*col)
        ctx.rectangle(mm(bx - 0.78), mm(-4.50), mm(1.56), mm(1.75))
        ctx.fill()
        draw_centered_text(ctx, ch, bx, -3.62, 1.3, "IBM Plex Sans", 2.9, (0.98, 0.98, 0.98), bold=True)
    draw_centered_text(ctx, "THE JACKSON 5", 0.0, 2.25, 9.4, "IBM Plex Sans", 2.75, (0.97, 0.97, 0.99), bold=True)
    draw_centered_text(ctx, "ABC", 0.0, 4.05, 7.8, "IBM Plex Sans", 3.10, (0.97, 0.82, 0.20), bold=True)
    draw_pressing_ring_and_spindle(ctx, dark_bg=True)


def draw_label_sucker(ctx: cairo.Context, r_cut: float, r_bleed: float) -> None:
    _draw_split_label(
        ctx, r_bleed, top_col=(0.48, 0.74, 0.88), bot_col=(0.96, 0.93, 0.88),
        top_txt=(0.08, 0.14, 0.22), bot_txt=(0.12, 0.10, 0.10), accent=(0.84, 0.34, 0.24),
        badge="REPUBLIC", artist="JONAS BROTHERS", title="SUCKER", dark_bg=False,
    )


def draw_label_good_vibrations(ctx: cairo.Context, r_cut: float, r_bleed: float) -> None:
    _draw_crest_label(
        ctx, r_bleed, bg=(0.95, 0.93, 0.80), rim=(0.86, 0.84, 0.66),
        ink=(0.14, 0.24, 0.14), accent=(0.20, 0.44, 0.22),
        badge="BROTHER", badge_box=(0.20, 0.44, 0.22), badge_txt=(0.96, 0.95, 0.85),
        artist="THE BEACH BOYS", title="GOOD VIBRATIONS", dark_bg=False,
    )


def draw_label_roar(ctx: cairo.Context, r_cut: float, r_bleed: float) -> None:
    _draw_crest_label(
        ctx, r_bleed, bg=(0.98, 0.93, 0.89), rim=(0.94, 0.80, 0.72),
        ink=(0.18, 0.10, 0.14), accent=(0.86, 0.36, 0.44),
        badge="CAPITOL", badge_box=(0.86, 0.36, 0.44), badge_txt=(0.99, 0.97, 0.96),
        artist="KATY PERRY", title="ROAR", dark_bg=False, title_family="Space Grotesk",
    )


def draw_label_man_i_feel_like_a_woman(ctx: cairo.Context, r_cut: float, r_bleed: float) -> None:
    _draw_band_label(
        ctx, r_bleed, bg=(0.97, 0.97, 0.97), rim=(0.88, 0.88, 0.90),
        band_col=(0.78, 0.10, 0.16), ink=(0.08, 0.08, 0.09), accent=(0.78, 0.10, 0.16),
        badge="MERCURY", badge_txt=(0.98, 0.98, 0.98),
        artist="SHANIA TWAIN", title="MAN! I FEEL LIKE A WOMAN!", dark_bg=False,
    )


def draw_label_last_friday_night(ctx: cairo.Context, r_cut: float, r_bleed: float) -> None:
    _draw_split_label(
        ctx, r_bleed, top_col=(0.44, 0.72, 0.94), bot_col=(0.97, 0.78, 0.86),
        top_txt=(0.99, 0.99, 0.99), bot_txt=(0.14, 0.08, 0.14), accent=(0.84, 0.16, 0.50),
        badge="CAPITOL", artist="KATY PERRY", title="LAST FRIDAY NIGHT", dark_bg=False,
    )


def draw_label_wild_thing(ctx: cairo.Context, r_cut: float, r_bleed: float) -> None:
    _draw_band_label(
        ctx, r_bleed, bg=(0.88, 0.74, 0.24), rim=(0.72, 0.56, 0.14),
        band_col=(0.14, 0.14, 0.10), ink=(0.10, 0.09, 0.06), accent=(0.24, 0.24, 0.14),
        badge="FONTANA", badge_txt=(0.92, 0.78, 0.26),
        artist="THE TROGGS", title="WILD THING", dark_bg=False,
    )


def draw_label_woah(ctx: cairo.Context, r_cut: float, r_bleed: float) -> None:
    _draw_crest_label(
        ctx, r_bleed, bg=(0.96, 0.80, 0.18), rim=(0.86, 0.66, 0.10),
        ink=(0.09, 0.14, 0.28), accent=(0.12, 0.22, 0.48),
        badge="MY TURN", badge_box=(0.12, 0.22, 0.48), badge_txt=(0.97, 0.84, 0.24),
        artist="LIL BABY", title="WOAH", dark_bg=False, title_family="IBM Plex Sans",
    )


def draw_label_sweet_home_alabama(ctx: cairo.Context, r_cut: float, r_bleed: float) -> None:
    _draw_crest_label(
        ctx, r_bleed, bg=(0.96, 0.93, 0.84), rim=(0.88, 0.80, 0.58),
        ink=(0.12, 0.12, 0.18), accent=(0.74, 0.48, 0.12),
        badge="MCA", badge_box=(0.12, 0.14, 0.28), badge_txt=(0.97, 0.92, 0.72),
        artist="LYNYRD SKYNYRD", title="SWEET HOME ALABAMA", dark_bg=False,
    )


def draw_label_walkin_on_the_sun(ctx: cairo.Context, r_cut: float, r_bleed: float) -> None:
    _draw_band_label(
        ctx, r_bleed, bg=(0.08, 0.07, 0.10), rim=(0.04, 0.04, 0.06),
        band_col=(0.30, 0.86, 0.24), ink=(0.96, 0.97, 0.96), accent=(0.92, 0.24, 0.68),
        badge="INTERSCOPE", badge_txt=(0.06, 0.08, 0.05),
        artist="SMASH MOUTH", title="WALKIN' ON THE SUN", dark_bg=True,
    )


def draw_label_a_little_too_much(ctx: cairo.Context, r_cut: float, r_bleed: float) -> None:
    _draw_band_label(
        ctx, r_bleed, bg=(0.12, 0.30, 0.66), rim=(0.08, 0.18, 0.46),
        band_col=(0.96, 0.97, 0.99), ink=(0.97, 0.98, 0.99), accent=(0.66, 0.84, 0.99),
        badge="ISLAND", badge_txt=(0.10, 0.24, 0.56),
        artist="SHAWN MENDES", title="A LITTLE TOO MUCH", dark_bg=True,
    )


def draw_label_cant_imagine(ctx: cairo.Context, r_cut: float, r_bleed: float) -> None:
    _draw_split_label(
        ctx, r_bleed, top_col=(0.95, 0.96, 0.97), bot_col=(0.16, 0.26, 0.36),
        top_txt=(0.16, 0.26, 0.36), bot_txt=(0.96, 0.97, 0.98), accent=(0.56, 0.76, 0.88),
        badge="WONDER", artist="SHAWN MENDES", title="CAN'T IMAGINE", dark_bg=True,
    )


def draw_label_california_dreamin(ctx: cairo.Context, r_cut: float, r_bleed: float) -> None:
    _draw_split_label(
        ctx, r_bleed, top_col=(0.95, 0.78, 0.18), bot_col=(0.09, 0.09, 0.09),
        top_txt=(0.09, 0.08, 0.06), bot_txt=(0.96, 0.94, 0.88), accent=(0.86, 0.22, 0.16),
        badge="DUNHILL", artist="THE MAMAS & THE PAPAS", title="CALIFORNIA DREAMIN'", dark_bg=True,
    )


def draw_label_renegades(ctx: cairo.Context, r_cut: float, r_bleed: float) -> None:
    _draw_band_label(
        ctx, r_bleed, bg=(0.08, 0.08, 0.09), rim=(0.05, 0.05, 0.06),
        band_col=(0.86, 0.62, 0.18), ink=(0.96, 0.96, 0.96), accent=(0.94, 0.72, 0.24),
        badge="VHS", badge_txt=(0.08, 0.07, 0.05),
        artist="X AMBASSADORS", title="RENEGADES", dark_bg=True,
    )


def draw_label_shake_your_groove_thing(ctx: cairo.Context, r_cut: float, r_bleed: float) -> None:
    _draw_band_label(
        ctx, r_bleed, bg=(0.82, 0.10, 0.14), rim=(0.64, 0.06, 0.10),
        band_col=(0.08, 0.08, 0.09), ink=(0.98, 0.98, 0.98), accent=(0.96, 0.88, 0.70),
        badge="POLYDOR", badge_txt=(0.98, 0.98, 0.98),
        artist="PEACHES & HERB", title="SHAKE YOUR GROOVE THING", dark_bg=True,
    )


def draw_label_all_star(ctx: cairo.Context, r_cut: float, r_bleed: float) -> None:
    _draw_band_label(
        ctx, r_bleed, bg=(0.24, 0.14, 0.48), rim=(0.14, 0.08, 0.30),
        band_col=(0.22, 0.82, 0.88), ink=(0.97, 0.98, 0.99), accent=(0.56, 0.94, 0.38),
        badge="INTERSCOPE", badge_txt=(0.12, 0.08, 0.24),
        artist="SMASH MOUTH", title="ALL STAR", dark_bg=True,
    )


def draw_label_born_to_be_wild(ctx: cairo.Context, r_cut: float, r_bleed: float) -> None:
    _draw_split_label(
        ctx, r_bleed, top_col=(0.96, 0.96, 0.95), bot_col=(0.08, 0.08, 0.09),
        top_txt=(0.08, 0.08, 0.09), bot_txt=(0.96, 0.96, 0.95), accent=(0.86, 0.66, 0.18),
        badge="DUNHILL", artist="STEPPENWOLF", title="BORN TO BE WILD", dark_bg=True,
    )


def draw_label_beautiful_things(ctx: cairo.Context, r_cut: float, r_bleed: float) -> None:
    _draw_split_label(
        ctx, r_bleed, top_col=(0.90, 0.90, 0.92), bot_col=(0.12, 0.12, 0.14),
        top_txt=(0.10, 0.10, 0.12), bot_txt=(0.96, 0.96, 0.97), accent=(0.74, 0.76, 0.80),
        badge="WARNER", artist="BENSON BOONE", title="BEAUTIFUL THINGS", dark_bg=True,
    )


def draw_label_ordinary(ctx: cairo.Context, r_cut: float, r_bleed: float) -> None:
    _draw_split_label(
        ctx, r_bleed, top_col=(0.80, 0.10, 0.14), bot_col=(0.09, 0.09, 0.10),
        top_txt=(0.98, 0.98, 0.98), bot_txt=(0.96, 0.96, 0.96), accent=(0.94, 0.86, 0.68),
        badge="ATLANTIC", artist="ALEX WARREN", title="ORDINARY", dark_bg=True,
    )


def draw_label_here_it_goes_again(ctx: cairo.Context, r_cut: float, r_bleed: float) -> None:
    _draw_crest_label(
        ctx, r_bleed, bg=(0.92, 0.84, 0.64), rim=(0.74, 0.62, 0.38),
        ink=(0.16, 0.14, 0.08), accent=(0.64, 0.34, 0.12),
        badge="CAPITOL", badge_box=(0.24, 0.22, 0.12), badge_txt=(0.96, 0.88, 0.68),
        artist="OK GO", title="HERE IT GOES AGAIN", dark_bg=False,
    )


def draw_label_apt(ctx: cairo.Context, r_cut: float, r_bleed: float) -> None:
    # Iconic hot-pink & jet-black APT. label matching scan5-1.png
    _fill_disc_bg(ctx, r_bleed, (0.93, 0.36, 0.56), rim=(0.84, 0.24, 0.46))
    _draw_outer_ring(ctx, 6.45, (0.07, 0.07, 0.08), width_pt=0.65)
    _draw_record_badge(ctx, "ATLANTIC", -3.65, (0.07, 0.07, 0.08), (0.96, 0.56, 0.72), w_mm=5.4, h_mm=1.60, size_pt=2.5)
    draw_centered_text(ctx, "ROSÉ & BRUNO MARS", 0.0, 2.20, 9.4, "IBM Plex Sans", 2.45, (0.07, 0.07, 0.08), bold=True)
    draw_centered_text(ctx, "APT.", 0.0, 4.05, 7.6, "Space Grotesk", 3.35, (0.07, 0.07, 0.08), bold=True)
    draw_pressing_ring_and_spindle(ctx, dark_bg=False)


def draw_label_good_luck_babe(ctx: cairo.Context, r_cut: float, r_bleed: float) -> None:
    _draw_crest_label(
        ctx, r_bleed, bg=(0.96, 0.92, 0.84), rim=(0.86, 0.78, 0.64),
        ink=(0.12, 0.07, 0.07), accent=(0.74, 0.10, 0.14),
        badge="ISLAND", badge_box=(0.74, 0.10, 0.14), badge_txt=(0.97, 0.94, 0.86),
        artist="CHAPPELL ROAN", title="GOOD LUCK, BABE!", dark_bg=False,
    )


def draw_label_pink_pony_club(ctx: cairo.Context, r_cut: float, r_bleed: float) -> None:
    _draw_crest_label(
        ctx, r_bleed, bg=(0.95, 0.76, 0.82), rim=(0.86, 0.54, 0.66),
        ink=(0.12, 0.06, 0.10), accent=(0.74, 0.14, 0.40),
        badge="ISLAND", badge_box=(0.14, 0.08, 0.12), badge_txt=(0.96, 0.82, 0.88),
        artist="CHAPPELL ROAN", title="PINK PONY CLUB", dark_bg=False,
    )


def draw_label_down(ctx: cairo.Context, r_cut: float, r_bleed: float) -> None:
    _draw_crest_label(
        ctx, r_bleed, bg=(0.06, 0.06, 0.07), rim=(0.04, 0.04, 0.05),
        ink=(0.95, 0.84, 0.44), accent=(0.86, 0.70, 0.28),
        badge="REPUBLIC", badge_box=(0.86, 0.70, 0.28), badge_txt=(0.06, 0.06, 0.07),
        artist="MARIAN HILL", title="DOWN", dark_bg=True, title_family="Space Grotesk",
    )


def draw_label_englishman_in_new_york(ctx: cairo.Context, r_cut: float, r_bleed: float) -> None:
    _draw_crest_label(
        ctx, r_bleed, bg=(0.96, 0.96, 0.95), rim=(0.88, 0.88, 0.86),
        ink=(0.09, 0.09, 0.10), accent=(0.24, 0.24, 0.26),
        badge="A&M", badge_box=(0.09, 0.09, 0.10), badge_txt=(0.96, 0.96, 0.95),
        artist="STING", title="ENGLISHMAN IN NEW YORK", dark_bg=False,
    )


def draw_label_if_i_ever_lose_my_faith(ctx: cairo.Context, r_cut: float, r_bleed: float) -> None:
    _draw_band_label(
        ctx, r_bleed, bg=(0.86, 0.78, 0.30), rim=(0.70, 0.60, 0.18),
        band_col=(0.14, 0.16, 0.10), ink=(0.10, 0.10, 0.06), accent=(0.20, 0.22, 0.12),
        badge="A&M", badge_txt=(0.94, 0.84, 0.34),
        artist="STING", title="IF I EVER LOSE MY FAITH", dark_bg=False,
    )


def draw_label_centuries(ctx: cairo.Context, r_cut: float, r_bleed: float) -> None:
    _draw_split_label(
        ctx, r_bleed, top_col=(0.08, 0.08, 0.10), bot_col=(0.78, 0.12, 0.16),
        top_txt=(0.97, 0.97, 0.98), bot_txt=(0.98, 0.98, 0.98), accent=(0.96, 0.96, 0.98),
        badge="ISLAND", artist="FALL OUT BOY", title="CENTURIES", dark_bg=True,
    )


def draw_label_my_songs_know(ctx: cairo.Context, r_cut: float, r_bleed: float) -> None:
    _draw_band_label(
        ctx, r_bleed, bg=(0.68, 0.08, 0.24), rim=(0.46, 0.05, 0.16),
        band_col=(0.08, 0.08, 0.09), ink=(0.98, 0.97, 0.98), accent=(0.98, 0.84, 0.88),
        badge="ISLAND", badge_txt=(0.98, 0.98, 0.98),
        artist="FALL OUT BOY", title="MY SONGS KNOW WHAT YOU DID", dark_bg=True,
    )


def draw_label_rock_and_roll_all_nite(ctx: cairo.Context, r_cut: float, r_bleed: float) -> None:
    # Classic Casablanca desert-tan & sky-blue horizon label
    _draw_split_label(
        ctx, r_bleed, top_col=(0.56, 0.74, 0.86), bot_col=(0.88, 0.78, 0.58),
        top_txt=(0.08, 0.08, 0.10), bot_txt=(0.08, 0.08, 0.09), accent=(0.14, 0.14, 0.16),
        badge="CASABLANCA", artist="KISS", title="ROCK AND ROLL ALL NITE", dark_bg=False,
    )


def draw_label_super_freak(ctx: cairo.Context, r_cut: float, r_bleed: float) -> None:
    # Classic Gordy / Motown deep purple & golden-yellow wedge label
    _draw_band_label(
        ctx, r_bleed, bg=(0.30, 0.12, 0.44), rim=(0.18, 0.07, 0.28),
        band_col=(0.95, 0.78, 0.18), ink=(0.98, 0.97, 0.95), accent=(0.95, 0.78, 0.18),
        badge="GORDY", badge_txt=(0.18, 0.07, 0.26),
        artist="RICK JAMES", title="SUPER FREAK", dark_bg=True,
    )


# Registry mapping album asset slug / title keywords -> (renderer_fn, is_dark_edge)
LABEL_REGISTRY = {
    "sweet_caroline": (draw_label_sweet_caroline, False),
    "delicious": (draw_label_delicious, True),
    "not_like_us": (draw_label_not_like_us, True),
    "lola_young_messy": (draw_label_lola_young_messy, False),
    "angine_vol1": (draw_label_angine_vol1, False),
    "angine_vol2": (draw_label_angine_vol2, True),
    "birds_of_a_feather": (draw_label_birds_of_a_feather, True),
    "squabble_up": (draw_label_squabble_up, False),
    "low_down": (draw_label_low_down, True),
    "every_breath_you_take": (draw_label_every_breath_you_take, True),
    "message_in_a_bottle": (draw_label_message_in_a_bottle, True),
    "dance_dance": (draw_label_dance_dance, False),
    "thunder": (draw_label_thunder, True),
    "youngblood": (draw_label_youngblood, False),
    "sugar_were_goin_down": (draw_label_sugar_were_goin_down, False),
    "brick_house": (draw_label_brick_house, True),
    "imagination": (draw_label_imagination, True),
    "abc": (draw_label_abc, True),
    "sucker": (draw_label_sucker, False),
    "good_vibrations": (draw_label_good_vibrations, False),
    "roar": (draw_label_roar, False),
    "man_i_feel_like_a_woman": (draw_label_man_i_feel_like_a_woman, False),
    "last_friday_night": (draw_label_last_friday_night, False),
    "wild_thing": (draw_label_wild_thing, False),
    "woah": (draw_label_woah, False),
    "sweet_home_alabama": (draw_label_sweet_home_alabama, False),
    "walkin_on_the_sun": (draw_label_walkin_on_the_sun, True),
    "a_little_too_much": (draw_label_a_little_too_much, True),
    "cant_imagine": (draw_label_cant_imagine, True),
    "california_dreamin": (draw_label_california_dreamin, True),
    "renegades": (draw_label_renegades, True),
    "shake_your_groove_thing": (draw_label_shake_your_groove_thing, True),
    "all_star": (draw_label_all_star, True),
    "born_to_be_wild": (draw_label_born_to_be_wild, True),
    "beautiful_things": (draw_label_beautiful_things, True),
    "ordinary": (draw_label_ordinary, True),
    "here_it_goes_again": (draw_label_here_it_goes_again, False),
    "apt": (draw_label_apt, False),
    "good_luck_babe": (draw_label_good_luck_babe, False),
    "pink_pony_club": (draw_label_pink_pony_club, False),
    "down": (draw_label_down, True),
    "englishman_in_new_york": (draw_label_englishman_in_new_york, False),
    "if_i_ever_lose_my_faith": (draw_label_if_i_ever_lose_my_faith, False),
    "centuries": (draw_label_centuries, True),
    "my_songs_know": (draw_label_my_songs_know, True),
    "rock_and_roll_all_nite": (draw_label_rock_and_roll_all_nite, False),
    "super_freak": (draw_label_super_freak, True),
}


def resolve_album_slug(item: dict) -> str:
    """Resolve an entry from batch JSON to one of the registered vinyl label designs."""
    for path_key in ("slug", "front", "back"):
        p = item.get(path_key, "")
        for slug in LABEL_REGISTRY:
            if slug in p:
                return slug
    title = item.get("title", "").lower()
    if "caroline" in title:
        return "sweet_caroline"
    if "delicious" in title or "spaceman" in title:
        return "delicious"
    if "not like us" in title:
        return "not_like_us"
    if "messy" in title or "lola" in title:
        return "lola_young_messy"
    if "vol. 1" in title or "vol 1" in title:
        return "angine_vol1"
    if "vol. ii" in title or "vol ii" in title or "vol. 2" in title:
        return "angine_vol2"
    if "bird" in title or "feather" in title or "billie" in title:
        return "birds_of_a_feather"
    raise ValueError(f"Unknown album for vinyl label: {item}")


# ---------------------------------------------------------------------------
# Sticker Drawing (with bleed, fine Ø 14.3 mm cut circle, external ticks)
# ---------------------------------------------------------------------------

def draw_single_sticker(
    ctx: cairo.Context,
    slug: str,
    cx_mm: float,
    cy_mm: float,
    diameter_mm: float = DEFAULT_DIAMETER_MM,
    bleed_mm: float = DEFAULT_BLEED_MM,
) -> None:
    """Draw one circular vinyl center sticker at (cx_mm, cy_mm) with bleed and cut guides."""
    renderer, is_dark_edge = LABEL_REGISTRY[slug]
    r_cut = diameter_mm / 2.0
    r_bleed = r_cut + bleed_mm

    ctx.save()
    ctx.translate(mm(cx_mm), mm(cy_mm))

    # Scale artwork proportionally if diameter != 14.3 mm
    art_scale = diameter_mm / 14.30
    ctx.save()
    ctx.arc(0, 0, mm(r_bleed), 0, 2 * math.pi)
    ctx.clip()
    ctx.scale(art_scale, art_scale)
    renderer(ctx, 14.30 / 2.0, (r_bleed / art_scale))
    ctx.restore()

    # Subtle continuous cut hairline right at exact Ø = diameter_mm
    ctx.save()
    if is_dark_edge:
        ctx.set_source_rgba(0.82, 0.82, 0.82, 0.55)
    else:
        ctx.set_source_rgba(0.32, 0.32, 0.32, 0.50)
    ctx.set_line_width(0.24)
    ctx.new_path()
    ctx.arc(0, 0, mm(r_cut), 0, 2 * math.pi)
    ctx.stroke()
    ctx.restore()

    # 4 crisp external black crosshair alignment ticks (N/S/E/W) outside bleed
    ctx.save()
    ctx.set_source_rgb(0.10, 0.10, 0.10)
    ctx.set_line_width(0.35)
    t0 = r_bleed + 0.30
    t1 = r_bleed + 1.25
    ctx.new_path()
    for ang in (0.0, math.pi / 2.0, math.pi, 3.0 * math.pi / 2.0):
        c, s = math.cos(ang), math.sin(ang)
        ctx.move_to(mm(t0 * c), mm(t0 * s))
        ctx.line_to(mm(t1 * c), mm(t1 * s))
    ctx.stroke()
    ctx.restore()

    ctx.restore()


# ---------------------------------------------------------------------------
# Avery 5160 Sheet Layout & Non-Label Margin Header / Ruler
# ---------------------------------------------------------------------------

def avery_cell_rect(row: int, col: int) -> tuple[float, float, float, float]:
    """Return (x_mm, y_mm, w_mm, h_mm) of Avery 5160 label cell at (row, col) 0-indexed."""
    x = AVERY_LEFT_MARGIN_MM + col * AVERY_H_PITCH_MM
    y = AVERY_TOP_MARGIN_MM + row * AVERY_V_PITCH_MM
    return x, y, AVERY_LABEL_W_MM, AVERY_LABEL_H_MM


def draw_debug_avery_grid(ctx: cairo.Context, used_cells: int) -> None:
    """Optional diagnostic overlay showing all 30 Avery 5160 die-cut label boundaries."""
    ctx.save()
    for r in range(AVERY_ROWS):
        for c in range(AVERY_COLS):
            idx = r * AVERY_COLS + c
            x, y, w, h = avery_cell_rect(r, c)
            if idx < used_cells:
                ctx.set_source_rgba(0.0, 0.58, 0.85, 0.65)
                ctx.set_dash([])
                ctx.set_line_width(0.45)
            else:
                ctx.set_source_rgba(0.65, 0.65, 0.65, 0.45)
                ctx.set_dash([2.0, 2.0])
                ctx.set_line_width(0.30)
            # Rounded corners (Avery 5160 has ~1.5 mm corner radius)
            cr = 1.5
            ctx.new_path()
            ctx.arc(mm(x + w - cr), mm(y + cr), mm(cr), -math.pi / 2, 0)
            ctx.arc(mm(x + w - cr), mm(y + h - cr), mm(cr), 0, math.pi / 2)
            ctx.arc(mm(x + cr), mm(y + h - cr), mm(cr), math.pi / 2, math.pi)
            ctx.arc(mm(x + cr), mm(y + cr), mm(cr), math.pi, 3 * math.pi / 2)
            ctx.close_path()
            ctx.stroke()
    ctx.restore()


def draw_margin_guides(
    ctx: cairo.Context,
    diameter_mm: float,
    total_stickers: int,
    base_count: int,
    used_labels: int,
) -> None:
    """
    Draw concise header, 50.0 mm calibration ruler, and instructions STRICTLY inside the
    top (0..12.7 mm) and bottom (266.7..279.4 mm) non-label waste margins of the Avery 5160 sheet,
    leaving all unused Avery 5160 labels 100% blank and reusable!
    """
    ctx.save()
    spares = total_stickers - base_count
    spare_txt = f" ({base_count} + {spares} secours)" if spares > 0 else ""

    # Top non-label strip (y centered around 6.5 mm — well clear of y = 12.7 mm Row 1 edge)
    set_font(ctx, "IBM Plex Sans", 6.4, bold=True)
    ctx.set_source_rgb(0.15, 0.15, 0.15)
    header = (
        f"Collants vinyles Ø {diameter_mm:.1f} mm  •  Gabarit Avery 5160 (3×10)  •  "
        f"{total_stickers} collants{spare_txt} sur {used_labels} étiquettes  •  Imprimer à 100 %"
    )
    ctx.move_to(mm(AVERY_LEFT_MARGIN_MM), mm(6.8))
    ctx.show_text(header)

    # Compact 50.0 mm calibration ruler on the right side of the top non-label margin
    rx = PAGE_W_MM - AVERY_LEFT_MARGIN_MM - 54.5
    ry = 6.3
    ctx.set_source_rgb(0.12, 0.12, 0.12)
    ctx.set_line_width(0.45)
    ctx.new_path()
    ctx.move_to(mm(rx), mm(ry))
    ctx.line_to(mm(rx + 50.0), mm(ry))
    ctx.stroke()

    set_font(ctx, "IBM Plex Sans", 4.8, bold=False)
    for d in range(0, 51, 5):
        th = 1.6 if d % 10 == 0 else 0.9
        ctx.new_path()
        ctx.move_to(mm(rx + d), mm(ry - th))
        ctx.line_to(mm(rx + d), mm(ry + 0.4))
        ctx.stroke()
        if d % 10 == 0:
            lbl = f"{d}" if d < 50 else "50 mm"
            ctx.move_to(mm(rx + d - 0.8), mm(ry + 2.3))
            ctx.show_text(lbl)

    # Bottom non-label strip (y = 273.5 mm — strictly below y = 266.7 mm Row 10 edge)
    set_font(ctx, "IBM Plex Sans", 5.8, bold=False)
    ctx.set_source_rgb(0.28, 0.28, 0.28)
    unused = AVERY_ROWS * AVERY_COLS - used_labels
    footer = (
        f"Échelle 1:1 : vérifier la règle 50,0 mm en haut à droite.  "
        f"Découper sur le fin cercle gris (Ø {diameter_mm:.1f} mm) ou centrer un emporte-pièce 9/16\" sur les 4 repères noirs.  "
        f"Les {unused} autres étiquettes Avery 5160 restent vierges."
    )
    ctx.move_to(mm(AVERY_LEFT_MARGIN_MM), mm(273.8))
    ctx.show_text(footer)
    ctx.restore()


def pack_stickers_into_avery_cells(
    items: list[dict],
    spares_per_album: int = 1,
    per_label: int = 3,
) -> tuple[list[list[str]], int, int]:
    """
    Pack stickers neatly into Avery 5160 cells (up to `per_label` = 3 stickers per cell).
    Strategy:
      - First give each album its main full Avery cell(s) grouped by album (so each label
        contains matching stickers, super clean and easy to cut!).
      - Any leftover singles (e.g., +1 spare for 3-copy albums) pack cleanly into a final
        shared spare Avery cell so we minimize total Avery labels used.
    Returns (cells, base_count, total_count).
    """
    cells: list[list[str]] = []
    overflow_spares: list[str] = []
    base_count = 0

    for item in items:
        slug = resolve_album_slug(item)
        cnt = int(item.get("count", 1))
        base_count += cnt
        total_for_album = cnt + spares_per_album

        # Fill full cells of `per_label` for this album
        full_cells = total_for_album // per_label
        rem = total_for_album % per_label
        for _ in range(full_cells):
            cells.append([slug] * per_label)
        if rem > 0:
            # If the album had 0 full cells (e.g. total < per_label), give it its own cell;
            # otherwise collect the small remainder into the shared spare cell(s).
            if full_cells == 0:
                cells.append([slug] * rem)
            else:
                overflow_spares.extend([slug] * rem)

    # Pack overflow spares into trailing cells
    for i in range(0, len(overflow_spares), per_label):
        cells.append(overflow_spares[i : i + per_label])

    total_count = sum(len(c) for c in cells)
    return cells, base_count, total_count


def generate_avery_labels_pdf(
    items: list[dict],
    output_pdf: str,
    diameter_mm: float = DEFAULT_DIAMETER_MM,
    bleed_mm: float = DEFAULT_BLEED_MM,
    spares_per_album: int = 1,
    per_label: int = 3,
    debug_grid: bool = False,
) -> dict:
    cells, base_count, total_count = pack_stickers_into_avery_cells(
        items, spares_per_album=spares_per_album, per_label=per_label
    )
    max_cells = AVERY_ROWS * AVERY_COLS
    if len(cells) > max_cells:
        raise ValueError(f"Need {len(cells)} Avery 5160 labels, but a sheet only holds {max_cells}.")

    os.makedirs(os.path.dirname(os.path.abspath(output_pdf)), exist_ok=True)
    pdf_surf = cairo.PDFSurface(output_pdf, mm(PAGE_W_MM), mm(PAGE_H_MM))
    ctx = cairo.Context(pdf_surf)

    # Clean white page background
    ctx.set_source_rgb(1.0, 1.0, 1.0)
    ctx.paint()

    if debug_grid:
        draw_debug_avery_grid(ctx, len(cells))

    for cell_idx, slugs in enumerate(cells):
        row = cell_idx // AVERY_COLS
        col = cell_idx % AVERY_COLS
        lx, ly, lw, lh = avery_cell_rect(row, col)
        cx_cell = lx + lw / 2.0
        cy_cell = ly + lh / 2.0

        n = len(slugs)
        if n == 1:
            offsets = [0.0]
        elif n == 2:
            offsets = [-DEFAULT_PITCH_X_MM / 2.0, DEFAULT_PITCH_X_MM / 2.0]
        else:
            offsets = [(i - (n - 1) / 2.0) * DEFAULT_PITCH_X_MM for i in range(n)]

        for dx, slug in zip(offsets, slugs):
            draw_single_sticker(
                ctx, slug, cx_cell + dx, cy_cell,
                diameter_mm=diameter_mm, bleed_mm=bleed_mm
            )

    draw_margin_guides(ctx, diameter_mm, total_count, base_count, len(cells))
    pdf_surf.finish()

    return {
        "output_pdf": output_pdf,
        "diameter_mm": diameter_mm,
        "bleed_mm": bleed_mm,
        "base_discs": base_count,
        "total_stickers": total_count,
        "avery_labels_used": len(cells),
        "avery_labels_remaining": max_cells - len(cells),
        "cells": cells,
    }


def render_closeup_sheet(output_png: str, diameter_mm: float = DEFAULT_DIAMETER_MM) -> None:
    """Render a crisp 4x2 high-resolution visual showcase of all 7 vinyl center labels."""
    cols, rows = 4, 2
    cell_px = 520
    pad_px = 40
    w_px = cols * cell_px + 2 * pad_px
    h_px = rows * cell_px + 2 * pad_px + 50

    surf = cairo.ImageSurface(cairo.FORMAT_ARGB32, w_px, h_px)
    ctx = cairo.Context(surf)
    ctx.set_source_rgb(0.95, 0.95, 0.95)
    ctx.paint()

    labels = [
        ("sweet_caroline", "Neil Diamond – Sweet Caroline"),
        ("delicious", "Nick Jonas – Delicious (Spaceman)"),
        ("not_like_us", "Kendrick Lamar – Not Like Us"),
        ("lola_young_messy", "Lola Young – Messy"),
        ("angine_vol1", "Angine de Poitrine – Vol. 1"),
        ("angine_vol2", "Angine de Poitrine – Vol. II"),
        ("birds_of_a_feather", "Billie Eilish – Birds of a Feather"),
    ]

    # Scale so Ø 14.3 mm renders at ~360 px diameter on preview
    px_per_mm = 360.0 / diameter_mm
    scale_pt_to_px = px_per_mm / MM_TO_PT

    for idx, (slug, caption) in enumerate(labels):
        r = idx // cols
        c = idx % cols
        cx = pad_px + c * cell_px + cell_px / 2.0
        cy = pad_px + r * cell_px + cell_px / 2.0 - 10

        # Draw simulated dark vinyl disc behind the center label so it looks realistic!
        ctx.save()
        if slug == "lola_young_messy":
            ctx.set_source_rgb(0.84, 0.09, 0.09)  # red vinyl (Mini Brands authentic!)
        else:
            ctx.set_source_rgb(0.11, 0.11, 0.12)  # classic black vinyl
        ctx.arc(cx, cy, 235, 0, 2 * math.pi)
        ctx.fill()
        # Subtle vinyl grooves
        ctx.set_source_rgba(1.0, 1.0, 1.0, 0.08)
        ctx.set_line_width(1.2)
        for gr in range(192, 232, 6):
            ctx.arc(cx, cy, gr, 0, 2 * math.pi)
            ctx.stroke()
        ctx.restore()

        # Render exact vector label clipped to Ø 14.3 mm cut edge
        ctx.save()
        ctx.translate(cx, cy)
        ctx.scale(scale_pt_to_px, scale_pt_to_px)
        r_cut = diameter_mm / 2.0
        ctx.arc(0, 0, mm(r_cut), 0, 2 * math.pi)
        ctx.clip()
        renderer, _ = LABEL_REGISTRY[slug]
        renderer(ctx, r_cut, r_cut + DEFAULT_BLEED_MM)
        ctx.restore()

        # Caption under each disc
        ctx.save()
        set_font(ctx, "IBM Plex Sans", 22, bold=True)
        ctx.set_source_rgb(0.12, 0.12, 0.12)
        ext = ctx.text_extents(caption)
        ctx.move_to(cx - ext.width / 2.0, cy + 266)
        ctx.show_text(caption)
        ctx.restore()

    os.makedirs(os.path.dirname(os.path.abspath(output_png)), exist_ok=True)
    surf.write_to_png(output_png)


def main():
    parser = argparse.ArgumentParser(
        description="Generate 1:1 Avery 5160 PDF of miniature vinyl center stickers (Ø 14.3 mm)."
    )
    parser.add_argument("--batch", required=True, help="Path to sleeves batch JSON (e.g. sleeves/lot_14.json)")
    parser.add_argument("--out", required=True, help="Output PDF path")
    parser.add_argument("--diameter", type=float, default=DEFAULT_DIAMETER_MM, help="Sticker cut diameter in mm")
    parser.add_argument("--bleed", type=float, default=DEFAULT_BLEED_MM, help="Outer bleed in mm")
    parser.add_argument("--spares", type=int, default=1, help="Extra spare stickers per album")
    parser.add_argument("--per-label", type=int, default=3, choices=[1, 2, 3], help="Max stickers per Avery 5160 label")
    parser.add_argument("--debug-grid", action="store_true", help="Draw Avery 5160 cell outlines for verification")
    parser.add_argument("--closeup-png", help="Optional path to save a zoomed 3x2 preview PNG of the 6 label designs")
    args = parser.parse_args()

    with open(args.batch, "r", encoding="utf-8") as f:
        items = json.load(f)

    info = generate_avery_labels_pdf(
        items=items,
        output_pdf=args.out,
        diameter_mm=args.diameter,
        bleed_mm=args.bleed,
        spares_per_album=args.spares,
        per_label=args.per_label,
        debug_grid=args.debug_grid,
    )
    if args.closeup_png:
        render_closeup_sheet(args.closeup_png, diameter_mm=args.diameter)

    for k, v in info.items():
        print(f"{k}: {v}")


if __name__ == "__main__":
    main()
