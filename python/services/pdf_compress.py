"""PDF compression service (lossless / balanced / extreme)."""

from __future__ import annotations

import io
import os
import shutil
from pathlib import Path
from typing import Dict, List, Set

import fitz  # PyMuPDF
import pikepdf
from PIL import Image

from .common import TaskContext, safe_output_path

_LEVEL_PRESETS = {
    "lossless": None,
    "balanced": {"target_dpi": 150, "jpeg_quality": 75, "min_bytes": 8 * 1024},
    "extreme": {"target_dpi": 100, "jpeg_quality": 52, "min_bytes": 4 * 1024},
}
_ENCRYPTED_PDF_ERROR = "文件已加密，请先使用「PDF 解密」移除密码后再压缩"


def _assert_pdf_not_encrypted(src: str) -> None:
    """Reject both password-locked and permission-locked PDFs before compression."""
    try:
        with pikepdf.open(src) as pdf:
            if pdf.is_encrypted:
                raise ValueError(_ENCRYPTED_PDF_ERROR)
    except pikepdf.PasswordError as exc:
        raise ValueError(_ENCRYPTED_PDF_ERROR) from exc


def _compress_lossless(src: str, dest: Path, password: str | None) -> None:
    _assert_pdf_not_encrypted(src)
    with pikepdf.open(src) as pdf:
        pdf.remove_unreferenced_resources()
        pdf.save(
            str(dest),
            compress_streams=True,
            object_stream_mode=pikepdf.ObjectStreamMode.generate,
            recompress_flate=True,
        )


def _compute_image_max_dims(doc: fitz.Document, target_dpi: int) -> Dict[int, tuple[int, int]]:
    """Estimate maximum displayed pixel dimensions for each image xref across the PDF."""
    max_dims: Dict[int, tuple[int, int]] = {}
    for page in doc:
        for img_info in page.get_images(full=True):
            xref = img_info[0]
            try:
                rects = page.get_image_rects(xref)
            except Exception:
                rects = []
            for r in rects:
                w_px = max(1, int(round((r.width / 72.0) * target_dpi)))
                h_px = max(1, int(round((r.height / 72.0) * target_dpi)))
                prev = max_dims.get(xref)
                if prev is None:
                    max_dims[xref] = (w_px, h_px)
                else:
                    max_dims[xref] = (max(prev[0], w_px), max(prev[1], h_px))
    return max_dims


def _compress_images_in_pdf(
    src: str,
    dest: Path,
    target_dpi: int,
    jpeg_quality: int,
    min_bytes: int,
    password: str | None,
    ctx: TaskContext,
    base_pct: float = 0.0,
    span: float = 100.0,
) -> None:
    _assert_pdf_not_encrypted(src)
    tmp_fitz = dest.with_suffix(".tmp.pdf")
    try:
        doc = fitz.open(src)
        try:
            if doc.is_encrypted or doc.needs_pass:
                raise ValueError(_ENCRYPTED_PDF_ERROR)

            max_dims = _compute_image_max_dims(doc, target_dpi)
            seen_xrefs: Set[int] = set()
            total_pages = len(doc)

            for p_idx in range(total_pages):
                ctx.check_cancelled()
                page = doc[p_idx]
                images = page.get_images(full=True)
                for img_info in images:
                    xref = img_info[0]
                    if xref in seen_xrefs:
                        continue
                    seen_xrefs.add(xref)
                    # Skip images with smask (transparency mask) to preserve visual fidelity cleanly
                    smask = img_info[1] if len(img_info) > 1 else 0
                    if smask:
                        continue
                    try:
                        extracted = doc.extract_image(xref)
                    except Exception:
                        continue
                    if not extracted or "image" not in extracted:
                        continue
                    raw_bytes = extracted["image"]
                    if len(raw_bytes) < min_bytes:
                        continue

                    try:
                        with Image.open(io.BytesIO(raw_bytes)) as im:
                            if im.mode in ("CMYK", "LAB"):
                                im = im.convert("RGB")
                            elif im.mode == "P":
                                im = im.convert("RGB")
                            elif im.mode == "RGBA":
                                # Skip alpha-channel images so we don't flatten transparency
                                continue
                            elif im.mode != "RGB" and im.mode != "L":
                                im = im.convert("RGB")

                            orig_w, orig_h = im.size
                            limit = max_dims.get(xref)
                            new_im = im
                            if limit:
                                max_w, max_h = limit
                                scale = min(max_w / max(1, orig_w), max_h / max(1, orig_h))
                                if scale < 0.95:
                                    nw = max(1, int(round(orig_w * scale)))
                                    nh = max(1, int(round(orig_h * scale)))
                                    new_im = im.resize((nw, nh), Image.LANCZOS)

                            out_buf = io.BytesIO()
                            new_im.save(out_buf, format="JPEG", quality=jpeg_quality, optimize=True)
                            new_bytes = out_buf.getvalue()
                    except Exception:
                        continue

                    # Only replace if strictly smaller
                    if len(new_bytes) < len(raw_bytes):
                        try:
                            page.replace_image(xref, stream=new_bytes)
                        except Exception:
                            continue

                page_pct = base_pct + span * (0.05 + 0.80 * ((p_idx + 1) / max(1, total_pages)))
                ctx.progress(page_pct, f"Optimizing page {p_idx + 1}/{total_pages}")

            ctx.check_cancelled()
            doc.save(str(tmp_fitz), garbage=4, deflate=True, clean=True)
        finally:
            doc.close()

        ctx.check_cancelled()
        # Final lossless stream pass with pikepdf
        try:
            with pikepdf.open(str(tmp_fitz)) as pdf:
                pdf.remove_unreferenced_resources()
                pdf.save(
                    str(dest),
                    compress_streams=True,
                    object_stream_mode=pikepdf.ObjectStreamMode.generate,
                    recompress_flate=True,
                )
        except Exception:
            shutil.move(str(tmp_fitz), str(dest))
    finally:
        if tmp_fitz.exists():
            try:
                tmp_fitz.unlink()
            except OSError:
                pass


def pdf_compress(
    input_paths: List[str],
    output_dir: str,
    options: Dict,
    ctx: TaskContext,
) -> List[str]:
    if not input_paths:
        raise ValueError("No input PDF files provided for compression")

    level = (options.get("level") or "balanced").lower()
    if level not in _LEVEL_PRESETS:
        raise ValueError(f"Invalid compression level: {level} (expected lossless|balanced|extreme)")
    password = options.get("password") or None

    outputs: List[str] = []
    total = len(input_paths)
    preset = _LEVEL_PRESETS[level]

    for idx, src in enumerate(input_paths):
        ctx.check_cancelled()
        _assert_pdf_not_encrypted(src)
        out_path = safe_output_path(output_dir, Path(src).stem, ".pdf", suffix="_compressed")
        orig_size = os.path.getsize(src)
        base_pct = (idx / total) * 100.0
        span = 100.0 / total
        ctx.progress(base_pct + span * 0.05, f"Compressing {Path(src).name} ({level})")

        if preset is None:
            _compress_lossless(src, out_path, password)
        else:
            _compress_images_in_pdf(
                src,
                out_path,
                target_dpi=preset["target_dpi"],
                jpeg_quality=preset["jpeg_quality"],
                min_bytes=preset["min_bytes"],
                password=password,
                ctx=ctx,
                base_pct=base_pct,
                span=span,
            )

        # Never return a bloated file; fall back to copy of original if larger
        if out_path.exists() and os.path.getsize(out_path) > orig_size:
            shutil.copy2(src, out_path)

        outputs.append(str(out_path))
        ctx.progress(base_pct + span, f"Finished {out_path.name}")

    return outputs
