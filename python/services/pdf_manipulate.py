"""PDF manipulation services: images-to-pdf, merge, split, organize, watermark."""

from __future__ import annotations

import io
import math
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import fitz  # PyMuPDF
from PIL import Image, ImageDraw, ImageFont, ImageOps

try:
    import pillow_heif  # type: ignore

    pillow_heif.register_heif_opener()
except Exception:
    pass

from .common import (
    TaskContext,
    find_chinese_font_path,
    hex_to_rgb,
    parse_page_ranges,
    parse_split_groups,
    safe_output_path,
)

# Paper sizes in PDF points (72 pt = 1 inch = 25.4 mm)
_MM_TO_PT = 72.0 / 25.4
_PAGE_SIZES = {
    "a4": (595.28, 841.89),
    "letter": (612.0, 792.0),
}
_SVG_UNSUPPORTED_ERROR = "暂不支持将 SVG 矢量图直接嵌入 PDF，请先在图片中心转换为 PNG"


def _open_pdf(file_path: str, password: Optional[str] = None) -> fitz.Document:
    doc = fitz.open(file_path)
    if doc.needs_pass:
        if not password or not doc.authenticate(password):
            doc.close()
            raise ValueError(f"PDF requires a valid password: {Path(file_path).name}")
    return doc


def images_to_pdf(
    input_paths: List[str],
    output_dir: str,
    options: Dict,
    ctx: TaskContext,
) -> List[str]:
    if not input_paths:
        raise ValueError("No input images provided")

    for src in input_paths:
        if Path(src).suffix.lower() == ".svg":
            raise ValueError(_SVG_UNSUPPORTED_ERROR)

    page_size_opt = (options.get("pageSize") or options.get("page_size") or "a4").lower()
    orientation = (options.get("orientation") or "auto").lower()
    margin_mm = float(options.get("marginMm", options.get("margin_mm", 0)) or 0)
    margin_pt = max(0.0, margin_mm * _MM_TO_PT)

    out_stem = options.get("outputName") or Path(input_paths[0]).stem
    out_path = safe_output_path(output_dir, out_stem, ".pdf", suffix="_images" if len(input_paths) > 1 else "")

    out_doc = fitz.open()
    total = len(input_paths)
    try:
        for idx, src in enumerate(input_paths):
            ctx.check_cancelled()
            with Image.open(src) as raw_im:
                im = ImageOps.exif_transpose(raw_im)
                if im.mode in ("RGBA", "LA", "P"):
                    bg = Image.new("RGB", im.size, (255, 255, 255))
                    rgba = im.convert("RGBA")
                    bg.paste(rgba, mask=rgba.split()[-1])
                    im = bg
                elif im.mode != "RGB":
                    im = im.convert("RGB")

                img_w, img_h = im.size
                buf = io.BytesIO()
                im.save(buf, format="JPEG", quality=92, optimize=True)
                img_bytes = buf.getvalue()

            if page_size_opt == "original":
                # Convert pixel dimensions at 96 dpi (or embedded dpi if present) to points
                page_w = float(img_w)
                page_h = float(img_h)
                if page_w < 1 or page_h < 1:
                    page_w, page_h = _PAGE_SIZES["a4"]
                pw = page_w + 2 * margin_pt
                ph = page_h + 2 * margin_pt
            else:
                base_w, base_h = _PAGE_SIZES.get(page_size_opt, _PAGE_SIZES["a4"])
                if orientation == "landscape":
                    pw, ph = max(base_w, base_h), min(base_w, base_h)
                elif orientation == "portrait":
                    pw, ph = min(base_w, base_h), max(base_w, base_h)
                else:
                    # auto: match image aspect
                    if img_w > img_h:
                        pw, ph = max(base_w, base_h), min(base_w, base_h)
                    else:
                        pw, ph = min(base_w, base_h), max(base_w, base_h)

            page = out_doc.new_page(width=pw, height=ph)
            avail_w = max(1.0, pw - 2 * margin_pt)
            avail_h = max(1.0, ph - 2 * margin_pt)
            scale = min(avail_w / max(1, img_w), avail_h / max(1, img_h))
            draw_w = img_w * scale
            draw_h = img_h * scale
            x0 = (pw - draw_w) / 2.0
            y0 = (ph - draw_h) / 2.0
            rect = fitz.Rect(x0, y0, x0 + draw_w, y0 + draw_h)
            page.insert_image(rect, stream=img_bytes)
            ctx.progress(((idx + 1) / total) * 100.0, f"Added image {idx + 1}/{total}")

        out_doc.save(str(out_path), deflate=True)
    finally:
        out_doc.close()

    return [str(out_path)]


def pdf_merge(
    input_paths: List[str],
    output_dir: str,
    options: Dict,
    ctx: TaskContext,
) -> List[str]:
    file_configs = options.get("fileConfigs") or options.get("file_configs")
    add_bookmarks = bool(options.get("addBookmarks", options.get("add_bookmarks", True)))
    password = options.get("password") or None

    items: List[Dict] = []
    if file_configs and isinstance(file_configs, list):
        for cfg in file_configs:
            if isinstance(cfg, dict) and cfg.get("path"):
                items.append({
                    "path": cfg["path"],
                    "pageRange": cfg.get("pageRange") or cfg.get("page_range"),
                    "password": cfg.get("password") or password,
                })
    else:
        for p in input_paths:
            items.append({"path": p, "pageRange": None, "password": password})

    if not items:
        raise ValueError("No input PDF files provided for merge")

    out_stem = options.get("outputName") or f"{Path(items[0]['path']).stem}_merged"
    out_path = safe_output_path(output_dir, out_stem, ".pdf")

    merged = fitz.open()
    toc: List[list] = []
    total = len(items)
    try:
        for idx, item in enumerate(items):
            ctx.check_cancelled()
            src_path = item["path"]
            src_doc = _open_pdf(src_path, item.get("password"))
            try:
                page_indices = parse_page_ranges(item.get("pageRange"), len(src_doc))
                start_page_1 = len(merged) + 1
                for p_idx in page_indices:
                    merged.insert_pdf(src_doc, from_page=p_idx, to_page=p_idx)
                if add_bookmarks and page_indices:
                    toc.append([1, Path(src_path).stem, start_page_1])
            finally:
                src_doc.close()
            ctx.progress(((idx + 1) / total) * 100.0, f"Merged {Path(src_path).name} ({idx + 1}/{total})")

        if add_bookmarks and toc:
            merged.set_toc(toc)
        merged.save(str(out_path), deflate=True)
    finally:
        merged.close()

    return [str(out_path)]


def pdf_split(
    input_paths: List[str],
    output_dir: str,
    options: Dict,
    ctx: TaskContext,
) -> List[str]:
    if not input_paths:
        raise ValueError("No input PDF file provided for split")

    mode = (options.get("mode") or "single").lower()
    password = options.get("password") or None
    outputs: List[str] = []

    for f_idx, src in enumerate(input_paths):
        ctx.check_cancelled()
        stem = Path(src).stem
        src_doc = _open_pdf(src, password)
        try:
            total_pages = len(src_doc)
            if total_pages == 0:
                continue

            groups: List[Tuple[str, List[int]]] = []
            if mode == "single":
                for p in range(total_pages):
                    groups.append((f"_p{p + 1}", [p]))
            elif mode == "every-n":
                n = int(options.get("n") or options.get("everyN") or 1)
                if n < 1:
                    raise ValueError("Split interval 'n' must be >= 1")
                part = 1
                for start in range(0, total_pages, n):
                    end = min(total_pages, start + n)
                    groups.append((f"_part{part}_p{start + 1}-{end}", list(range(start, end))))
                    part += 1
            elif mode == "ranges":
                ranges_str = options.get("ranges") or options.get("pageRanges") or ""
                parsed = parse_split_groups(ranges_str, total_pages)
                for g_idx, indices in enumerate(parsed):
                    label = f"_part{g_idx + 1}"
                    groups.append((label, indices))
            else:
                raise ValueError(f"Unsupported split mode: {mode}")

            base_pct = (f_idx / len(input_paths)) * 100.0
            span = 100.0 / len(input_paths)
            for g_idx, (suffix, indices) in enumerate(groups):
                ctx.check_cancelled()
                out_doc = fitz.open()
                try:
                    for p_idx in indices:
                        out_doc.insert_pdf(src_doc, from_page=p_idx, to_page=p_idx)
                    out_path = safe_output_path(output_dir, stem, ".pdf", suffix=suffix)
                    out_doc.save(str(out_path), deflate=True)
                    outputs.append(str(out_path))
                finally:
                    out_doc.close()
                ctx.progress(
                    base_pct + span * ((g_idx + 1) / max(1, len(groups))),
                    f"Created split {g_idx + 1}/{len(groups)}",
                )
        finally:
            src_doc.close()

    return outputs


def pdf_organize(
    input_paths: List[str],
    output_dir: str,
    options: Dict,
    ctx: TaskContext,
) -> List[str]:
    if not input_paths:
        raise ValueError("No input PDF file provided for organize")
    src = input_paths[0]
    pages_spec = options.get("pages")
    password = options.get("password") or None
    if not isinstance(pages_spec, list) or not pages_spec:
        raise ValueError("options.pages must be a non-empty list of {pageNumber, rotation}")

    src_doc = _open_pdf(src, password)
    out_doc = fitz.open()
    out_path = safe_output_path(output_dir, Path(src).stem, ".pdf", suffix="_organized")
    try:
        total_src = len(src_doc)
        total = len(pages_spec)
        for i, entry in enumerate(pages_spec):
            ctx.check_cancelled()
            page_num = int(entry.get("pageNumber") or entry.get("page_number") or 0)
            rotation = int(entry.get("rotation") or 0) % 360
            if page_num < 1 or page_num > total_src:
                raise ValueError(f"Page number {page_num} out of range (1-{total_src})")
            p_idx = page_num - 1
            out_doc.insert_pdf(src_doc, from_page=p_idx, to_page=p_idx)
            new_page = out_doc[-1]
            if rotation:
                new_page.set_rotation((new_page.rotation + rotation) % 360)
            ctx.progress(((i + 1) / total) * 100.0, f"Organized page {i + 1}/{total}")

        out_doc.save(str(out_path), deflate=True)
    finally:
        out_doc.close()
        src_doc.close()

    return [str(out_path)]


def _alpha_composite_clipped(dst: Image.Image, src: Image.Image, x: int, y: int) -> None:
    """Alpha-composite src onto dst at (x, y), cropping src if partially out-of-bounds.

    Avoids Pillow's paste(..., mask=...) onto transparent canvases, which mixes RGB
    with black and squares alpha values.
    """
    dst_w, dst_h = dst.size
    src_w, src_h = src.size
    dx0 = max(0, x)
    dy0 = max(0, y)
    dx1 = min(dst_w, x + src_w)
    dy1 = min(dst_h, y + src_h)
    if dx1 <= dx0 or dy1 <= dy0:
        return
    sx0 = dx0 - x
    sy0 = dy0 - y
    sx1 = sx0 + (dx1 - dx0)
    sy1 = sy0 + (dy1 - dy0)
    if sx0 == 0 and sy0 == 0 and sx1 == src_w and sy1 == src_h:
        cropped = src
    else:
        cropped = src.crop((sx0, sy0, sx1, sy1))
    dst.alpha_composite(cropped, (dx0, dy0))


def _render_text_watermark_rgba(
    text: str,
    font_size: int,
    color_rgb: Tuple[int, int, int],
    opacity: float,
    angle: float,
) -> Image.Image:
    """Render text (including Chinese characters) to a rotated transparent RGBA image via Pillow."""
    scale = 2  # Supersample for crisp anti-aliased text
    px_size = max(12, int(font_size * scale))
    font_path = find_chinese_font_path()
    try:
        if font_path:
            font = ImageFont.truetype(font_path, px_size)
        else:
            font = ImageFont.load_default()
    except Exception:
        font = ImageFont.load_default()

    dummy = Image.new("RGBA", (10, 10), (0, 0, 0, 0))
    draw = ImageDraw.Draw(dummy)
    bbox = draw.textbbox((0, 0), text, font=font)
    tw = max(1, bbox[2] - bbox[0])
    th = max(1, bbox[3] - bbox[1])
    pad = int(px_size * 0.4)
    # Initialize transparent canvas with text RGB so resampling edges never darken toward black
    canvas = Image.new("RGBA", (tw + pad * 2, th + pad * 2), (*color_rgb, 0))
    draw = ImageDraw.Draw(canvas)
    alpha = max(0, min(255, int(round(opacity * 255))))
    draw.text((pad - bbox[0], pad - bbox[1]), text, font=font, fill=(*color_rgb, alpha))

    if abs(angle) > 0.01:
        # CSS rotate(deg) is clockwise; Pillow Image.rotate(deg) is counter-clockwise
        canvas = canvas.rotate(
            -angle,
            expand=True,
            resample=Image.BILINEAR,
            fillcolor=(*color_rgb, 0),
        )
    return canvas


def _build_page_watermark_png(
    page_w_pt: float,
    page_h_pt: float,
    options: Dict,
) -> bytes:
    """Compose a full-page transparent RGBA overlay PNG for either text or image watermark."""
    wm_type = (options.get("watermarkType") or options.get("watermark_type") or "text").lower()
    opacity = float(options.get("opacity", 0.3))
    opacity = max(0.01, min(1.0, opacity))
    angle = float(options.get("angle", -30))
    layout = (options.get("layout") or "tile").lower()

    # Work at 2 px/pt (144 DPI) for crisp Chinese text without huge files
    render_scale = 2.0
    cw = max(100, int(round(page_w_pt * render_scale)))
    ch = max(100, int(round(page_h_pt * render_scale)))

    if wm_type == "image":
        image_path = options.get("imagePath") or options.get("image_path")
        if not image_path:
            raise ValueError(f"Watermark image not found: {image_path}")
        if Path(image_path).suffix.lower() == ".svg":
            raise ValueError(_SVG_UNSUPPORTED_ERROR)
        if not Path(image_path).is_file():
            raise ValueError(f"Watermark image not found: {image_path}")

        with Image.open(image_path) as raw_img:
            stamp = ImageOps.exif_transpose(raw_img).convert("RGBA")

        raw_scale = options.get("scale")
        img_scale = 0.35 if raw_scale is None else float(raw_scale)
        max_w = max(24, int(cw * 0.9))
        max_h = max(24, int(ch * 0.9))
        target_w = max(24, int(cw * max(0.01, img_scale)))
        ratio = target_w / max(1, stamp.width)
        target_h = max(1, int(round(stamp.height * ratio)))
        if target_w > max_w or target_h > max_h:
            clamp_ratio = min(max_w / max(1, target_w), max_h / max(1, target_h))
            target_w = max(1, int(round(target_w * clamp_ratio)))
            target_h = max(1, int(round(target_h * clamp_ratio)))

        stamp = stamp.resize((target_w, target_h), Image.LANCZOS)
        # Apply opacity to alpha channel
        r, g, b, a = stamp.split()
        a = a.point(lambda p: int(round(p * opacity)))
        stamp = Image.merge("RGBA", (r, g, b, a))
        if abs(angle) > 0.01:
            # CSS rotate(deg) is clockwise; Pillow Image.rotate(deg) is counter-clockwise
            stamp = stamp.rotate(-angle, expand=True, resample=Image.BILINEAR)
    else:
        text = str(options.get("text") or "WATERMARK").strip()
        if not text:
            raise ValueError("Watermark text cannot be empty")
        font_size = int(options.get("fontSize") or options.get("font_size") or 36)
        color_rgb = hex_to_rgb(options.get("color"), default=(128, 128, 128))
        scale_factor = float(options.get("scale", 1.0) or 1.0)
        stamp = _render_text_watermark_rgba(text, font_size, color_rgb, opacity, angle)
        if abs(scale_factor - 1.0) > 0.01:
            nw = max(10, int(stamp.width * scale_factor))
            nh = max(10, int(stamp.height * scale_factor))
            stamp = stamp.resize((nw, nh), Image.LANCZOS)

    overlay = Image.new("RGBA", (cw, ch), (0, 0, 0, 0))
    sw, sh = stamp.size

    if layout == "center":
        x = (cw - sw) // 2
        y = (ch - sh) // 2
        _alpha_composite_clipped(overlay, stamp, x, y)
    else:
        # Tile across page with comfortable spacing
        step_x = max(sw + int(80 * render_scale * 0.5), int(sw * 1.35))
        step_y = max(sh + int(80 * render_scale * 0.5), int(sh * 1.35))
        row_idx = 0
        y = -sh // 4
        while y < ch:
            x_offset = (step_x // 2) if (row_idx % 2 == 1) else 0
            x = -sw // 4 + x_offset
            while x < cw:
                _alpha_composite_clipped(overlay, stamp, x, y)
                x += step_x
            y += step_y
            row_idx += 1

    buf = io.BytesIO()
    overlay.save(buf, format="PNG")
    return buf.getvalue()


def pdf_watermark(
    input_paths: List[str],
    output_dir: str,
    options: Dict,
    ctx: TaskContext,
) -> List[str]:
    if not input_paths:
        raise ValueError("No input PDF file provided for watermark")

    password = options.get("password") or None
    outputs: List[str] = []
    # Cache rendered overlay PNG by rounded page size to avoid redundant rendering
    overlay_cache: Dict[Tuple[int, int], bytes] = {}

    for f_idx, src in enumerate(input_paths):
        ctx.check_cancelled()
        out_path = safe_output_path(output_dir, Path(src).stem, ".pdf", suffix="_watermarked")
        doc = _open_pdf(src, password)
        base_pct = (f_idx / len(input_paths)) * 100.0
        span = 100.0 / len(input_paths)
        try:
            total_pages = len(doc)
            for p_idx in range(total_pages):
                ctx.check_cancelled()
                page = doc[p_idx]
                rect = page.rect
                key = (int(round(rect.width)), int(round(rect.height)))
                png_bytes = overlay_cache.get(key)
                if png_bytes is None:
                    png_bytes = _build_page_watermark_png(rect.width, rect.height, options)
                    overlay_cache[key] = png_bytes
                page.insert_image(rect, stream=png_bytes, overlay=True)
                ctx.progress(
                    base_pct + span * ((p_idx + 1) / max(1, total_pages)),
                    f"Watermarking page {p_idx + 1}/{total_pages}",
                )
            doc.save(str(out_path), deflate=True)
            outputs.append(str(out_path))
        finally:
            doc.close()

    return outputs
