"""Generate rich test fixtures (Chinese + English + table + embedded image) for OmniConvert."""

from __future__ import annotations

import io
import math
from pathlib import Path

import fitz  # PyMuPDF
import openpyxl
from docx import Document
from docx.shared import Inches, Pt
from PIL import Image, ImageDraw, ImageFont
from pptx import Presentation
from pptx.util import Inches as PptxInches
from pptx.util import Pt as PptxPt

ROOT = Path(__file__).resolve().parent.parent
FIXTURES_DIR = ROOT / "tests" / "fixtures"


def _find_cn_font() -> str | None:
    for candidate in (
        r"C:\Windows\Fonts\msyh.ttc",
        r"C:\Windows\Fonts\simhei.ttf",
        r"C:\Windows\Fonts\simsun.ttc",
    ):
        if Path(candidate).is_file():
            return candidate
    return None


def _make_rich_image(width: int, height: int, title: str, color_a: tuple[int, int, int], color_b: tuple[int, int, int]) -> Image.Image:
    """Create a high-res gradient image with crisp text and geometric shapes (good for compression tests)."""
    img = Image.new("RGB", (width, height))
    draw = ImageDraw.Draw(img)
    for y in range(height):
        t = y / max(1, height - 1)
        r = int(color_a[0] * (1 - t) + color_b[0] * t)
        g = int(color_a[1] * (1 - t) + color_b[1] * t)
        b = int(color_a[2] * (1 - t) + color_b[2] * t)
        draw.line([(0, y), (width, y)], fill=(r, g, b))

    # Subtle high-frequency circles/stripes so uncompressed PNG is sizable
    for i in range(0, width, 40):
        shade = 255 if (i // 40) % 2 == 0 else 200
        cx = i + 20
        cy = int(height * 0.5 + math.sin(i * 0.03) * (height * 0.25))
        draw.ellipse([cx - 35, cy - 35, cx + 35, cy + 35], outline=(shade, shade, shade), width=3)

    font_path = _find_cn_font()
    try:
        font = ImageFont.truetype(font_path, max(24, height // 12)) if font_path else ImageFont.load_default()
    except Exception:
        font = ImageFont.load_default()
    draw.rectangle([40, 40, width - 40, 140], fill=(0, 0, 0))
    draw.text((64, 58), title, fill=(255, 255, 255), font=font)
    return img


def _make_noisy_photo_bytes(width: int = 1600, height: int = 1200) -> bytes:
    """Create a large uncompressed-like PNG photo with texture so PDF compression visibly shrinks it."""
    import random

    rng = random.Random(42)
    img = _make_rich_image(width, height, "OmniConvert 高清示例图片", (30, 80, 160), (220, 110, 60))
    px = img.load()
    # Add light film grain to prevent trivial flat-color compression
    for y in range(0, height, 2):
        for x in range(0, width, 2):
            r, g, b = px[x, y]
            d = rng.randint(-18, 18)
            px[x, y] = (max(0, min(255, r + d)), max(0, min(255, g + d)), max(0, min(255, b + d)))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def generate_images() -> tuple[Path, Path]:
    img1 = _make_rich_image(1200, 900, "OmniConvert 测试图片 1", (25, 118, 210), (13, 71, 161))
    p1 = FIXTURES_DIR / "sample_image_1.png"
    img1.save(p1, format="PNG")

    img2 = _make_rich_image(900, 1200, "OmniConvert Sample 2", (46, 125, 50), (27, 94, 32))
    p2 = FIXTURES_DIR / "sample_image_2.jpg"
    img2.save(p2, format="JPEG", quality=92)
    return p1, p2


def generate_pdf(photo_png_bytes: bytes) -> tuple[Path, Path]:
    """Generate a rich 3-page Chinese+English PDF with bordered table and embedded high-res image."""
    pdf_path = FIXTURES_DIR / "sample_rich.pdf"
    cn_font_path = _find_cn_font()

    doc = fitz.open()

    # Page 1: Title + bilingual body + bordered table
    p1 = doc.new_page(width=595.28, height=841.89)
    if cn_font_path:
        p1.insert_font(fontname="cn", fontfile=cn_font_path)
        fname = "cn"
    else:
        fname = "helv"

    p1.insert_text((50, 72), "OmniConvert 文档转换测试报告", fontsize=22, fontname=fname, color=(0.1, 0.2, 0.5))
    p1.insert_text((50, 108), "English & 中文混合排版示例 / Mixed CJK & Latin Document", fontsize=12, fontname=fname)
    p1.insert_textbox(
        fitz.Rect(50, 132, 545, 220),
        "第一段：这是一份用于自动化验证的测试 PDF 文档，包含中文字符、英文单词、表格数据以及高分辨率图片。\n"
        "Paragraph 2: OmniConvert processes documents 100% locally with zero cloud uploads.",
        fontsize=11,
        fontname=fname,
        lineheight=1.5,
    )

    # Draw a crisp bordered table for pdfplumber extraction
    rows = [
        ["项目", "类别", "数量", "金额 (USD)"],
        ["PDF 转 Word", "格式转换", "12", "120.00"],
        ["PDF 压缩", "文档优化", "8", "80.00"],
        ["图片转 PDF", "合并工具", "15", "150.00"],
    ]
    x_cols = [50, 210, 330, 420, 545]
    y_top = 250
    row_h = 34
    for r_idx, row in enumerate(rows):
        y0 = y_top + r_idx * row_h
        y1 = y0 + row_h
        if r_idx == 0:
            p1.draw_rect(fitz.Rect(x_cols[0], y0, x_cols[-1], y1), fill=(0.9, 0.93, 0.98), color=(0.2, 0.2, 0.2), width=1)
        for c_idx, cell_text in enumerate(row):
            rect = fitz.Rect(x_cols[c_idx], y0, x_cols[c_idx + 1], y1)
            p1.draw_rect(rect, color=(0.2, 0.2, 0.2), width=0.8)
            p1.insert_text((x_cols[c_idx] + 8, y0 + 22), cell_text, fontsize=10.5, fontname=fname)

    # Page 2: Large embedded image (great for compression verification)
    p2 = doc.new_page(width=595.28, height=841.89)
    if cn_font_path:
        p2.insert_font(fontname="cn", fontfile=cn_font_path)
    p2.insert_text((50, 64), "第二页：高分辨率图片页面 / High-Resolution Image Page", fontsize=16, fontname=fname)
    p2.insert_image(fitz.Rect(50, 100, 545, 470), stream=photo_png_bytes)
    p2.insert_text((50, 510), "此页包含纹理丰富的 PNG 图片，用于测试有损压缩效果。", fontsize=11, fontname=fname)

    # Page 3: Summary page
    p3 = doc.new_page(width=595.28, height=841.89)
    if cn_font_path:
        p3.insert_font(fontname="cn", fontfile=cn_font_path)
    p3.insert_text((50, 72), "第三页：总结与附录 / Summary & Appendix", fontsize=18, fontname=fname)
    p3.insert_textbox(
        fitz.Rect(50, 110, 545, 280),
        "总结：OmniConvert 支持本地批量转换、拆分、合并、重排、旋转、水印、压缩与 AES-256 加密。\n"
        "Summary: All 14 document tasks run locally via the Python FastAPI sidecar.",
        fontsize=12,
        fontname=fname,
        lineheight=1.6,
    )

    doc.subset_fonts()
    doc.save(str(pdf_path), deflate=False)
    doc.close()

    # Also generate a compact second PDF for merge tests
    pdf2_path = FIXTURES_DIR / "sample_second.pdf"
    doc2 = fitz.open()
    for i in range(2):
        pg = doc2.new_page(width=595.28, height=841.89)
        if cn_font_path:
            pg.insert_font(fontname="cn", fontfile=cn_font_path)
        pg.insert_text((50, 100), f"附加文档 第 {i + 1} 页 / Extra PDF Page {i + 1}", fontsize=18, fontname=fname)
    doc2.subset_fonts()
    doc2.save(str(pdf2_path), deflate=True)
    doc2.close()

    return pdf_path, pdf2_path


def generate_docx(sample_img: Path) -> Path:
    path = FIXTURES_DIR / "sample_doc.docx"
    doc = Document()
    doc.add_heading("OmniConvert Word 测试文档", level=1)
    p = doc.add_paragraph("这是一段包含中文与 English 的测试正文，用于验证 LibreOffice 导出多页 PDF。")
    p.runs[0].font.size = Pt(12)

    table = doc.add_table(rows=3, cols=3)
    table.style = "Table Grid"
    headers = ["名称", "类型", "状态"]
    for i, h in enumerate(headers):
        table.rows[0].cells[i].text = h
    table.rows[1].cells[0].text = "报告 A"
    table.rows[1].cells[1].text = "Word"
    table.rows[1].cells[2].text = "已完成"
    table.rows[2].cells[0].text = "报告 B"
    table.rows[2].cells[1].text = "PDF"
    table.rows[2].cells[2].text = "待处理"

    doc.add_picture(str(sample_img), width=Inches(4.5))
    doc.add_page_break()
    doc.add_heading("第二页：附录内容 / Page 2 Appendix", level=1)
    doc.add_paragraph("这一页确保转换后的 PDF 至少包含两页内容。")
    doc.save(str(path))
    return path


def generate_xlsx() -> Path:
    path = FIXTURES_DIR / "sample_sheet.xlsx"
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "数据汇总"
    ws.append(["产品", "Q1 销量", "Q2 销量", "Q3 销量"])
    ws.append(["桌面版", 120, 150, 210])
    ws.append(["便携版", 80, 95, 130])
    ws.append(["合计", "=SUM(B2:B3)", "=SUM(C2:C3)", "=SUM(D2:D3)"])
    wb.save(str(path))
    return path


def generate_pptx(sample_img: Path) -> Path:
    path = FIXTURES_DIR / "sample_slides.pptx"
    prs = Presentation()
    blank = prs.slide_layouts[6]

    s1 = prs.slides.add_slide(blank)
    tb = s1.shapes.add_textbox(PptxInches(0.8), PptxInches(0.8), PptxInches(8), PptxInches(1.5))
    tf = tb.text_frame
    tf.text = "OmniConvert 演示文稿测试"
    tf.paragraphs[0].font.size = PptxPt(36)
    s1.shapes.add_picture(str(sample_img), PptxInches(1.5), PptxInches(2.3), width=PptxInches(6))

    s2 = prs.slides.add_slide(blank)
    tb2 = s2.shapes.add_textbox(PptxInches(0.8), PptxInches(1.0), PptxInches(8), PptxInches(2))
    tb2.text_frame.text = "第二页：Office 转 PDF 验证 / Slide 2 Verification"
    tb2.text_frame.paragraphs[0].font.size = PptxPt(28)

    prs.save(str(path))
    return path


def main() -> None:
    FIXTURES_DIR.mkdir(parents=True, exist_ok=True)
    img1, img2 = generate_images()
    photo_bytes = _make_noisy_photo_bytes()
    pdf_rich, pdf_second = generate_pdf(photo_bytes)
    docx = generate_docx(img1)
    xlsx = generate_xlsx()
    pptx = generate_pptx(img1)

    for p in (img1, img2, pdf_rich, pdf_second, docx, xlsx, pptx):
        print(f"Generated: {p} ({p.stat().st_size:,} bytes)")


if __name__ == "__main__":
    main()
