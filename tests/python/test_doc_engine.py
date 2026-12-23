"""Comprehensive pytest suite for OmniConvert Python document engine."""

from __future__ import annotations

import json
import os
import sys
import threading
import time
from pathlib import Path

import fitz
import httpx
import openpyxl
import pikepdf
import pytest
from docx import Document
from fastapi.testclient import TestClient
from PIL import Image
from pptx import Presentation

ROOT = Path(__file__).resolve().parent.parent.parent
PYTHON_DIR = ROOT / "python"
FIXTURES_DIR = ROOT / "tests" / "fixtures"

if str(PYTHON_DIR) not in sys.path:
    sys.path.insert(0, str(PYTHON_DIR))

from server import create_app  # noqa: E402

TEST_TOKEN = "omni-test-secret-token"
AUTH_HEADERS = {"X-Omni-Token": TEST_TOKEN}


@pytest.fixture(scope="session")
def fixtures() -> dict[str, Path]:
    expected = {
        "pdf_rich": FIXTURES_DIR / "sample_rich.pdf",
        "pdf_second": FIXTURES_DIR / "sample_second.pdf",
        "docx": FIXTURES_DIR / "sample_doc.docx",
        "xlsx": FIXTURES_DIR / "sample_sheet.xlsx",
        "pptx": FIXTURES_DIR / "sample_slides.pptx",
        "img1": FIXTURES_DIR / "sample_image_1.png",
        "img2": FIXTURES_DIR / "sample_image_2.jpg",
    }
    missing = [k for k, p in expected.items() if not p.is_file()]
    if missing:
        pytest.fail(f"Missing fixtures {missing}. Run scripts/generate_fixtures.py first.")
    return expected


@pytest.fixture()
def client() -> TestClient:
    app = create_app(expected_token=TEST_TOKEN)
    return TestClient(app)


def _run_task(
    client: TestClient,
    task_id: str,
    task_type: str,
    input_paths: list[str],
    output_dir: Path,
    options: dict | None = None,
) -> list[dict]:
    resp = client.post(
        "/tasks/run",
        headers=AUTH_HEADERS,
        json={
            "task_id": task_id,
            "type": task_type,
            "input_paths": input_paths,
            "output_dir": str(output_dir),
            "options": options or {},
        },
    )
    assert resp.status_code == 200, f"Unexpected HTTP {resp.status_code}: {resp.text}"
    events = [json.loads(line) for line in resp.text.splitlines() if line.strip()]
    return events


def _assert_done(events: list[dict]) -> dict:
    assert events, "No NDJSON events returned"
    last = events[-1]
    assert last["event"] == "done", f"Task failed: {events}"
    assert last["output_paths"], "Expected non-empty output_paths"
    for p in last["output_paths"]:
        assert os.path.isfile(p), f"Output file missing: {p}"
    assert last["output_size_bytes"] > 0
    return last


def test_health_no_auth(client: TestClient):
    resp = client.get("/health")
    assert resp.status_code == 200
    data = resp.json()
    assert data["status"] == "ok"
    assert data["version"] == "1.0.0"
    assert data["python"].startswith("3.12")
    assert "libreoffice" in data and isinstance(data["libreoffice"]["available"], bool)
    assert data["com"]["provider"] in ("ms-office", "wps", "none")


def test_auth_token_required(client: TestClient, fixtures: dict[str, Path]):
    resp = client.post("/pdf/info", json={"file_path": str(fixtures["pdf_rich"])})
    assert resp.status_code == 401
    resp2 = client.post(
        "/pdf/info",
        headers={"X-Omni-Token": "wrong-token"},
        json={"file_path": str(fixtures["pdf_rich"])},
    )
    assert resp2.status_code == 401


def test_pdf_info_and_thumbnails(client: TestClient, fixtures: dict[str, Path]):
    info_resp = client.post("/pdf/info", headers=AUTH_HEADERS, json={"file_path": str(fixtures["pdf_rich"])})
    assert info_resp.status_code == 200
    info = info_resp.json()
    assert info["page_count"] == 3
    assert info["is_encrypted"] is False
    assert len(info["pages"]) == 3
    assert info["pages"][0]["width"] > 500

    thumb_resp = client.post(
        "/pdf/thumbnails",
        headers=AUTH_HEADERS,
        json={"file_path": str(fixtures["pdf_rich"]), "pages": [1, 3], "width": 180},
    )
    assert thumb_resp.status_code == 200
    thumbs = thumb_resp.json()["thumbnails"]
    assert [t["page_number"] for t in thumbs] == [1, 3]
    for t in thumbs:
        assert t["data_url"].startswith("data:image/jpeg;base64,")
        assert len(t["data_url"]) > 500


def test_pdf_to_word(client: TestClient, fixtures: dict[str, Path], tmp_path: Path):
    done = _assert_done(
        _run_task(client, "t-word", "pdf-to-word", [str(fixtures["pdf_rich"])], tmp_path, {"pageRanges": "1,3"})
    )
    out_docx = done["output_paths"][0]
    assert out_docx.endswith(".docx")
    doc = Document(out_docx)
    all_text = "\n".join(p.text for p in doc.paragraphs)
    for table in doc.tables:
        for row in table.rows:
            all_text += "\n" + " ".join(c.text for c in row.cells)
    assert "OmniConvert" in all_text
    assert "文档" in all_text or "中文" in all_text or "总结" in all_text


def test_pdf_to_excel(client: TestClient, fixtures: dict[str, Path], tmp_path: Path):
    done = _assert_done(
        _run_task(client, "t-xlsx", "pdf-to-excel", [str(fixtures["pdf_rich"])], tmp_path, {"sheetMode": "per-page"})
    )
    out_xlsx = done["output_paths"][0]
    assert out_xlsx.endswith(".xlsx")
    wb = openpyxl.load_workbook(out_xlsx)
    assert len(wb.sheetnames) == 3
    ws1 = wb[wb.sheetnames[0]]
    flat = " ".join(str(cell.value or "") for row in ws1.iter_rows() for cell in row)
    assert "PDF" in flat or "OmniConvert" in flat


def test_pdf_to_ppt(client: TestClient, fixtures: dict[str, Path], tmp_path: Path):
    done = _assert_done(
        _run_task(client, "t-ppt", "pdf-to-ppt", [str(fixtures["pdf_rich"])], tmp_path, {"dpi": 96})
    )
    out_pptx = done["output_paths"][0]
    assert out_pptx.endswith(".pptx")
    prs = Presentation(out_pptx)
    assert len(prs.slides) == 3


def test_pdf_to_txt(client: TestClient, fixtures: dict[str, Path], tmp_path: Path):
    done = _assert_done(
        _run_task(client, "t-txt", "pdf-to-txt", [str(fixtures["pdf_rich"])], tmp_path, {"includePageHeaders": True})
    )
    txt = Path(done["output_paths"][0]).read_text(encoding="utf-8")
    assert "--- 第 1 页 ---" in txt
    assert "OmniConvert" in txt
    assert "中文" in txt


def test_pdf_to_images_pages_and_long(client: TestClient, fixtures: dict[str, Path], tmp_path: Path):
    pages_dir = tmp_path / "pages"
    done_pages = _assert_done(
        _run_task(
            client,
            "t-img-p",
            "pdf-to-images",
            [str(fixtures["pdf_rich"])],
            pages_dir,
            {"format": "webp", "dpi": 96, "pageRanges": "1-2", "mode": "pages"},
        )
    )
    assert len(done_pages["output_paths"]) == 2
    for p in done_pages["output_paths"]:
        assert p.endswith(".webp")

    long_dir = tmp_path / "long"
    done_long = _assert_done(
        _run_task(
            client,
            "t-img-l",
            "pdf-to-images",
            [str(fixtures["pdf_rich"])],
            long_dir,
            {"format": "png", "dpi": 72, "mode": "long-image"},
        )
    )
    assert len(done_long["output_paths"]) == 1
    with Image.open(done_long["output_paths"][0]) as im:
        assert im.height > im.width * 2


def test_office_to_pdf_libreoffice(client: TestClient, fixtures: dict[str, Path], tmp_path: Path):
    health = client.get("/health").json()
    if not health["libreoffice"]["available"]:
        pytest.skip("LibreOffice not installed")

    done_docx = _assert_done(
        _run_task(client, "t-docx-pdf", "office-to-pdf", [str(fixtures["docx"])], tmp_path / "docx", {"engine": "auto"})
    )
    with fitz.open(done_docx["output_paths"][0]) as pdf:
        assert len(pdf) >= 2

    done_xlsx = _assert_done(
        _run_task(client, "t-xlsx-pdf", "office-to-pdf", [str(fixtures["xlsx"])], tmp_path / "xlsx", {"engine": "libreoffice"})
    )
    with fitz.open(done_xlsx["output_paths"][0]) as pdf:
        assert len(pdf) >= 1

    done_pptx = _assert_done(
        _run_task(client, "t-pptx-pdf", "office-to-pdf", [str(fixtures["pptx"])], tmp_path / "pptx", {"engine": "libreoffice"})
    )
    with fitz.open(done_pptx["output_paths"][0]) as pdf:
        assert len(pdf) == 2


def test_images_to_pdf(client: TestClient, fixtures: dict[str, Path], tmp_path: Path):
    done = _assert_done(
        _run_task(
            client,
            "t-img2pdf",
            "images-to-pdf",
            [str(fixtures["img1"]), str(fixtures["img2"])],
            tmp_path,
            {"pageSize": "a4", "orientation": "auto", "marginMm": 10},
        )
    )
    with fitz.open(done["output_paths"][0]) as pdf:
        assert len(pdf) == 2
        # Image 1 is landscape (1200x900), Image 2 is portrait (900x1200)
        assert pdf[0].rect.width > pdf[0].rect.height
        assert pdf[1].rect.height > pdf[1].rect.width


def test_pdf_merge(client: TestClient, fixtures: dict[str, Path], tmp_path: Path):
    done = _assert_done(
        _run_task(
            client,
            "t-merge",
            "pdf-merge",
            [str(fixtures["pdf_rich"]), str(fixtures["pdf_second"])],
            tmp_path,
            {
                "fileConfigs": [
                    {"path": str(fixtures["pdf_rich"]), "pageRange": "1,3"},
                    {"path": str(fixtures["pdf_second"]), "pageRange": "1-2"},
                ],
                "addBookmarks": True,
            },
        )
    )
    with fitz.open(done["output_paths"][0]) as pdf:
        assert len(pdf) == 4
        toc = pdf.get_toc()
        assert len(toc) == 2


def test_pdf_split_modes(client: TestClient, fixtures: dict[str, Path], tmp_path: Path):
    done_single = _assert_done(
        _run_task(client, "t-split-s", "pdf-split", [str(fixtures["pdf_rich"])], tmp_path / "single", {"mode": "single"})
    )
    assert len(done_single["output_paths"]) == 3

    done_every = _assert_done(
        _run_task(
            client,
            "t-split-n",
            "pdf-split",
            [str(fixtures["pdf_rich"])],
            tmp_path / "everyn",
            {"mode": "every-n", "n": 2},
        )
    )
    assert len(done_every["output_paths"]) == 2
    with fitz.open(done_every["output_paths"][0]) as p0, fitz.open(done_every["output_paths"][1]) as p1:
        assert len(p0) == 2 and len(p1) == 1

    done_ranges = _assert_done(
        _run_task(
            client,
            "t-split-r",
            "pdf-split",
            [str(fixtures["pdf_rich"])],
            tmp_path / "ranges",
            {"mode": "ranges", "ranges": "1-2;3"},
        )
    )
    assert len(done_ranges["output_paths"]) == 2


def test_pdf_organize(client: TestClient, fixtures: dict[str, Path], tmp_path: Path):
    done = _assert_done(
        _run_task(
            client,
            "t-org",
            "pdf-organize",
            [str(fixtures["pdf_rich"])],
            tmp_path,
            {
                "pages": [
                    {"pageNumber": 3, "rotation": 90},
                    {"pageNumber": 1, "rotation": 180},
                ]
            },
        )
    )
    with fitz.open(done["output_paths"][0]) as pdf:
        assert len(pdf) == 2
        assert pdf[0].rotation == 90
        assert pdf[1].rotation == 180


def test_pdf_compress_tiers(client: TestClient, fixtures: dict[str, Path], tmp_path: Path):
    orig_size = fixtures["pdf_rich"].stat().st_size
    done_lossless = _assert_done(
        _run_task(client, "t-cmp-ll", "pdf-compress", [str(fixtures["pdf_rich"])], tmp_path / "ll", {"level": "lossless"})
    )
    done_balanced = _assert_done(
        _run_task(client, "t-cmp-bal", "pdf-compress", [str(fixtures["pdf_rich"])], tmp_path / "bal", {"level": "balanced"})
    )
    done_extreme = _assert_done(
        _run_task(client, "t-cmp-ext", "pdf-compress", [str(fixtures["pdf_rich"])], tmp_path / "ext", {"level": "extreme"})
    )
    assert done_lossless["output_size_bytes"] <= orig_size
    assert done_balanced["output_size_bytes"] < orig_size
    assert done_extreme["output_size_bytes"] <= done_balanced["output_size_bytes"]


def test_pdf_watermark_chinese_and_image(client: TestClient, fixtures: dict[str, Path], tmp_path: Path):
    done_cn = _assert_done(
        _run_task(
            client,
            "t-wm-cn",
            "pdf-watermark",
            [str(fixtures["pdf_rich"])],
            tmp_path / "cn",
            {
                "watermarkType": "text",
                "text": "内部资料 请勿外传",
                "fontSize": 32,
                "color": "#CC0000",
                "opacity": 0.35,
                "angle": -30,
                "layout": "tile",
            },
        )
    )
    with fitz.open(done_cn["output_paths"][0]) as pdf:
        assert len(pdf) == 3
        # Confirm watermark overlay image was actually embedded on page 1
        assert len(pdf[0].get_images(full=True)) >= 1
        pix = pdf[0].get_pixmap(dpi=72)
        assert pix.width > 0 and pix.height > 0

    done_img = _assert_done(
        _run_task(
            client,
            "t-wm-img",
            "pdf-watermark",
            [str(fixtures["pdf_second"])],
            tmp_path / "img",
            {
                "watermarkType": "image",
                "imagePath": str(fixtures["img1"]),
                "opacity": 0.25,
                "angle": 0,
                "layout": "center",
                "scale": 0.8,
            },
        )
    )
    with fitz.open(done_img["output_paths"][0]) as pdf:
        assert len(pdf) == 2
        assert len(pdf[0].get_images(full=True)) >= 1


def test_pdf_encrypt_and_decrypt(client: TestClient, fixtures: dict[str, Path], tmp_path: Path):
    done_enc = _assert_done(
        _run_task(
            client,
            "t-enc",
            "pdf-encrypt",
            [str(fixtures["pdf_second"])],
            tmp_path / "enc",
            {
                "userPassword": "user123",
                "ownerPassword": "owner456",
                "allowPrint": True,
                "allowCopy": False,
                "allowModify": False,
            },
        )
    )
    enc_path = done_enc["output_paths"][0]

    # Verify blocked without password
    with pytest.raises(pikepdf.PasswordError):
        pikepdf.open(enc_path)

    # Verify /pdf/info reports encrypted
    info = client.post("/pdf/info", headers=AUTH_HEADERS, json={"file_path": enc_path}).json()
    assert info["is_encrypted"] is True
    assert info["page_count"] == 0

    # Verify opens with user password
    with pikepdf.open(enc_path, password="user123") as pdf:
        assert len(pdf.pages) == 2

    # Decrypt
    done_dec = _assert_done(
        _run_task(client, "t-dec", "pdf-decrypt", [enc_path], tmp_path / "dec", {"password": "user123"})
    )
    with pikepdf.open(done_dec["output_paths"][0]) as pdf:
        assert len(pdf.pages) == 2


def test_cancel_endpoint(client: TestClient):
    resp = client.post("/tasks/cancel/nonexistent-task", headers=AUTH_HEADERS)
    assert resp.status_code == 200
    data = resp.json()
    assert data["ok"] is True
    assert data["cancelled"] is False


def test_heic_to_png_roundtrip(client: TestClient, fixtures: dict[str, Path], tmp_path: Path):
    pillow_heif = pytest.importorskip("pillow_heif")
    pillow_heif.register_heif_opener()

    heic_path = tmp_path / "sample.heic"
    with Image.open(fixtures["img1"]) as im:
        im.resize((320, 240)).save(str(heic_path), format="HEIF")

    out_png = tmp_path / "converted.png"
    resp = client.post(
        "/image/heic-to-png",
        headers=AUTH_HEADERS,
        json={"input_path": str(heic_path), "output_path": str(out_png)},
    )
    assert resp.status_code == 200, resp.text
    data = resp.json()
    assert data["ok"] is True
    assert out_png.is_file()
    with Image.open(out_png) as out_im:
        assert out_im.format == "PNG"
        assert out_im.size == (320, 240)


def test_server_subprocess_ready_and_http():
    import subprocess

    token = "subproc-secret-42"
    proc = subprocess.Popen(
        [sys.executable, str(PYTHON_DIR / "server.py"), "--port", "0", "--token", token],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
    )
    try:
        assert proc.stdout is not None
        ready_line = proc.stdout.readline().strip()
        assert ready_line, f"Server did not print ready line; stderr={proc.stderr.read() if proc.stderr else ''}"
        ready = json.loads(ready_line)
        assert ready["ready"] is True
        assert isinstance(ready["port"], int) and ready["port"] > 0
        # On Windows venv launchers, proc.pid is the trampoline and ready["pid"] is the real worker PID
        assert isinstance(ready["pid"], int) and ready["pid"] > 0

        base_url = f"http://127.0.0.1:{ready['port']}"
        r_health = httpx.get(f"{base_url}/health", timeout=10)
        assert r_health.status_code == 200
        assert r_health.json()["status"] == "ok"

        r_unauth = httpx.post(f"{base_url}/tasks/cancel/abc", timeout=10)
        assert r_unauth.status_code == 401

        r_auth = httpx.post(
            f"{base_url}/tasks/cancel/abc",
            headers={"X-Omni-Token": token},
            timeout=10,
        )
        assert r_auth.status_code == 200
        assert r_auth.json()["ok"] is True
    finally:
        if os.name == "nt":
            subprocess.run(
                ["taskkill", "/F", "/T", "/PID", str(proc.pid)],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                check=False,
            )
        else:
            proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()


def test_watermark_tile_alpha_color_and_clockwise_rotation():
    """[P1-3] Tile watermark preserves true RGB/alpha (no squaring/darkening) and rotates clockwise like CSS."""
    import io
    from services.pdf_manipulate import _build_page_watermark_png

    # 1. Tile text watermark #ff0000 @ 0.30 -> alpha ~= 77 (within [65, 85]) and R >= 240
    png_bytes = _build_page_watermark_png(
        595.28,
        841.89,
        {
            "watermarkType": "text",
            "text": "CONFIDENTIAL",
            "fontSize": 40,
            "color": "#ff0000",
            "opacity": 0.30,
            "angle": 0,
            "layout": "tile",
        },
    )
    with Image.open(io.BytesIO(png_bytes)) as im:
        assert im.mode == "RGBA"
        pixels = list(im.getdata())
        strong = [p for p in pixels if p[3] >= 65]
        assert len(strong) > 500, "Expected substantial opaque-core watermark pixels"
        assert max(p[3] for p in pixels) <= 85, f"Alpha overshot expected [65, 85]: max={max(p[3] for p in pixels)}"
        assert all(p[0] >= 240 and p[1] <= 15 and p[2] <= 15 for p in strong), (
            f"Darkened/shifted watermark RGB detected: sample={strong[:5]}"
        )
        assert all(65 <= p[3] <= 85 for p in strong)

    # 2. Positive angle=+45 rotates clockwise (matching CSS rotate(45deg)):
    #    a wide horizontal text bar tilts from top-left to bottom-right.
    rot_bytes = _build_page_watermark_png(
        400.0,
        400.0,
        {
            "watermarkType": "text",
            "text": "HHHHHHHHHHHH",
            "fontSize": 28,
            "color": "#ff0000",
            "opacity": 0.30,
            "angle": 45,
            "layout": "center",
        },
    )
    with Image.open(io.BytesIO(rot_bytes)) as im:
        w, h = im.size
        cx, cy = w / 2.0, h / 2.0
        px = im.load()
        q_tl_br = 0
        q_tr_bl = 0
        max_r = 0
        max_a = 0
        for y in range(h):
            for x in range(w):
                r, g, b, a = px[x, y]
                if a > max_a:
                    max_a = a
                if a >= 65 and r > max_r:
                    max_r = r
                if a >= 30 and abs(x - cx) > 20 and abs(y - cy) > 20:
                    if (x - cx) * (y - cy) > 0:
                        q_tl_br += 1
                    else:
                        q_tr_bl += 1
        assert max_r >= 240
        assert 65 <= max_a <= 85
        assert q_tl_br > q_tr_bl * 3, (
            f"Expected clockwise +45deg tilt (TL->BR > TR->BL), got tl_br={q_tl_br}, tr_bl={q_tr_bl}"
        )


def test_watermark_image_scale_exif_and_svg_guard(client: TestClient, fixtures: dict[str, Path], tmp_path: Path):
    """[P1-3] Image watermark scale=0.35 covers 30-40% page width, respects EXIF orientation, rejects SVG."""
    import io
    from services.pdf_manipulate import _build_page_watermark_png

    # 1. scale=0.35 covers ~35% of page width
    logo_path = tmp_path / "logo.png"
    Image.new("RGBA", (400, 200), (255, 0, 0, 255)).save(str(logo_path), format="PNG")
    png_bytes = _build_page_watermark_png(
        595.28,
        841.89,
        {
            "watermarkType": "image",
            "imagePath": str(logo_path),
            "opacity": 0.30,
            "angle": 0,
            "layout": "center",
            "scale": 0.35,
        },
    )
    with Image.open(io.BytesIO(png_bytes)) as im:
        bbox = im.getbbox()
        assert bbox is not None
        wm_w = bbox[2] - bbox[0]
        wm_h = bbox[3] - bbox[1]
        width_ratio = wm_w / im.width
        assert 0.30 <= width_ratio <= 0.40, f"Expected 30%-40% page width, got {width_ratio:.3f}"
        # Aspect ratio preserved (2:1)
        assert abs((wm_w / wm_h) - 2.0) < 0.05
        # Check center pixel color/alpha integrity
        r, g, b, a = im.getpixel(((bbox[0] + bbox[2]) // 2, (bbox[1] + bbox[3]) // 2))
        assert r >= 240 and g <= 10 and b <= 10 and 65 <= a <= 85

    # 2. EXIF orientation=6 (90deg CW) turns 200x100 landscape JPEG into 100x200 portrait watermark
    exif_jpg = tmp_path / "exif_rot.jpg"
    exif = Image.Exif()
    exif[274] = 6  # Orientation: Rotate 90 CW
    Image.new("RGB", (200, 100), (0, 128, 255)).save(str(exif_jpg), format="JPEG", exif=exif)
    exif_bytes = _build_page_watermark_png(
        595.28,
        841.89,
        {
            "watermarkType": "image",
            "imagePath": str(exif_jpg),
            "opacity": 0.50,
            "angle": 0,
            "layout": "center",
            "scale": 0.30,
        },
    )
    with Image.open(io.BytesIO(exif_bytes)) as im:
        bbox = im.getbbox()
        assert bbox is not None
        wm_w = bbox[2] - bbox[0]
        wm_h = bbox[3] - bbox[1]
        assert wm_h > wm_w * 1.8, f"Expected portrait watermark after EXIF transpose, got {wm_w}x{wm_h}"

    # 3. SVG inputs to images-to-pdf and pdf-watermark raise clear Chinese ValueError
    svg_file = tmp_path / "vector.svg"
    svg_file.write_text('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"></svg>', encoding="utf-8")

    ev_i2p = _run_task(client, "t-svg-i2p", "images-to-pdf", [str(svg_file)], tmp_path / "svg_i2p", {})
    assert ev_i2p[-1]["event"] == "error"
    assert "暂不支持将 SVG 矢量图直接嵌入 PDF，请先在图片中心转换为 PNG" in ev_i2p[-1]["message"]

    ev_wm = _run_task(
        client,
        "t-svg-wm",
        "pdf-watermark",
        [str(fixtures["pdf_second"])],
        tmp_path / "svg_wm",
        {"watermarkType": "image", "imagePath": str(svg_file)},
    )
    assert ev_wm[-1]["event"] == "error"
    assert "暂不支持将 SVG 矢量图直接嵌入 PDF，请先在图片中心转换为 PNG" in ev_wm[-1]["message"]


def test_pdf_to_long_image_webp_16383_limit(client: TestClient, tmp_path: Path):
    """[P2-2] 12-page A4 PDF at 150 DPI -> long-image WebP auto-scales to <= 16383px without crashing."""
    pdf_12 = tmp_path / "twelve_pages.pdf"
    doc = fitz.open()
    for i in range(12):
        page = doc.new_page(width=595.28, height=841.89)
        page.insert_text((72, 100), f"OmniConvert Long WebP Test Page {i + 1}", fontsize=18)
    doc.save(str(pdf_12))
    doc.close()

    out_dir = tmp_path / "long_webp"
    events = _run_task(
        client,
        "t-long-webp",
        "pdf-to-images",
        [str(pdf_12)],
        out_dir,
        {"format": "webp", "dpi": 150, "mode": "long-image"},
    )
    done = _assert_done(events)
    out_webp = done["output_paths"][0]
    assert out_webp.endswith(".webp")
    stages = [e.get("stage", "") for e in events if e.get("event") == "progress"]
    assert any("16383px" in s for s in stages), f"Expected WebP scale stage note, got {stages}"
    with Image.open(out_webp) as im:
        assert im.format == "WEBP"
        assert im.height <= 16383, f"WebP height exceeded 16383: {im.height}"
        assert im.width <= 16383, f"WebP width exceeded 16383: {im.width}"
        assert im.height > 10000


def test_pdf_to_word_cancel_leaves_zero_docx(client: TestClient, tmp_path: Path):
    """[P2-6] Cancelling pdf-to-word mid-run kills the worker subprocess and leaves ZERO .docx files."""
    # Create a heavier 20-page PDF so pdf2docx stays in-flight long enough to cancel mid-conversion
    heavy_pdf = tmp_path / "heavy_cancel.pdf"
    doc = fitz.open()
    for i in range(20):
        page = doc.new_page(width=595.28, height=841.89)
        for line in range(25):
            y = 60 + line * 28
            page.insert_text((50, y), f"Page {i + 1} Line {line + 1}: OmniConvert cancel test paragraph content.", fontsize=11)
            page.draw_rect(fitz.Rect(45, y - 12, 540, y + 6), color=(0.8, 0.8, 0.8), width=0.5)
    doc.save(str(heavy_pdf))
    doc.close()

    out_dir = tmp_path / "cancelled_word_out"
    out_dir.mkdir(parents=True, exist_ok=True)
    task_id = "t-cancel-pdf2word"
    events: list[dict] = []

    def _cancel_shortly() -> None:
        time.sleep(0.35)
        client.post(f"/tasks/cancel/{task_id}", headers=AUTH_HEADERS)

    canceller = threading.Thread(target=_cancel_shortly, daemon=True)
    canceller.start()
    try:
        with client.stream(
            "POST",
            "/tasks/run",
            headers=AUTH_HEADERS,
            json={
                "task_id": task_id,
                "type": "pdf-to-word",
                "input_paths": [str(heavy_pdf)],
                "output_dir": str(out_dir),
                "options": {},
            },
        ) as resp:
            assert resp.status_code == 200
            for line in resp.iter_lines():
                if line.strip():
                    events.append(json.loads(line))
    finally:
        canceller.join(timeout=5)

    assert events, "Expected NDJSON events from cancelled task"
    assert events[-1]["event"] == "error", f"Expected cancelled error event, got {events}"
    assert events[-1].get("cancelled") is True, f"Expected cancelled=True, got {events[-1]}"
    stray_docx = list(out_dir.glob("*.docx"))
    assert stray_docx == [], f"Found stray .docx files after cancel: {stray_docx}"


def test_pdf_decrypt_empty_password_unlocks_permission_locked_pdf(
    client: TestClient,
    fixtures: dict[str, Path],
    tmp_path: Path,
):
    """[P2-8] pdf_decrypt with empty string '' removes owner/permission-only lock."""
    done_enc = _assert_done(
        _run_task(
            client,
            "t-enc-perm",
            "pdf-encrypt",
            [str(fixtures["pdf_second"])],
            tmp_path / "enc_perm",
            {
                "userPassword": "",
                "ownerPassword": "owner-only-secret",
                "allowPrint": False,
                "allowCopy": False,
                "allowModify": False,
            },
        )
    )
    perm_locked_path = done_enc["output_paths"][0]
    with pikepdf.open(perm_locked_path) as pdf:
        assert pdf.is_encrypted is True

    done_dec = _assert_done(
        _run_task(
            client,
            "t-dec-perm",
            "pdf-decrypt",
            [perm_locked_path],
            tmp_path / "dec_perm",
            {"password": ""},
        )
    )
    unlocked_path = done_dec["output_paths"][0]
    with pikepdf.open(unlocked_path) as pdf:
        assert pdf.is_encrypted is False
        assert len(pdf.pages) == 2


def test_pdf_compress_monotonic_progress_temp_cleanup_and_encrypted_guard(
    client: TestClient,
    fixtures: dict[str, Path],
    tmp_path: Path,
):
    """[P3-3] Multi-file pdf-compress progress is monotonic, leaves no .tmp.pdf, and rejects encrypted PDFs."""
    out_dir = tmp_path / "cmp_multi"
    events = _run_task(
        client,
        "t-cmp-multi",
        "pdf-compress",
        [str(fixtures["pdf_rich"]), str(fixtures["pdf_second"])],
        out_dir,
        {"level": "balanced"},
    )
    done = _assert_done(events)
    assert len(done["output_paths"]) == 2
    progress_vals = [e["progress"] for e in events if e.get("event") == "progress"]
    assert len(progress_vals) >= 4
    assert progress_vals == sorted(progress_vals), f"Non-monotonic progress detected: {progress_vals}"
    assert list(out_dir.glob("*.tmp.pdf")) == []

    # Reject password-encrypted PDF
    enc_user_done = _assert_done(
        _run_task(
            client,
            "t-enc-for-cmp",
            "pdf-encrypt",
            [str(fixtures["pdf_second"])],
            tmp_path / "enc_user",
            {"userPassword": "pw1", "ownerPassword": "pw2"},
        )
    )
    ev_err_user = _run_task(
        client,
        "t-cmp-enc-user",
        "pdf-compress",
        [enc_user_done["output_paths"][0]],
        tmp_path / "cmp_enc_user",
        {"level": "balanced"},
    )
    assert ev_err_user[-1]["event"] == "error"
    assert "文件已加密，请先使用「PDF 解密」移除密码后再压缩" in ev_err_user[-1]["message"]
    assert list((tmp_path / "cmp_enc_user").glob("*.tmp.pdf")) == []

    # Reject permission-only encrypted PDF (lossless & balanced)
    enc_perm_done = _assert_done(
        _run_task(
            client,
            "t-enc-perm-cmp",
            "pdf-encrypt",
            [str(fixtures["pdf_second"])],
            tmp_path / "enc_perm_cmp",
            {"userPassword": "", "ownerPassword": "pw2", "allowCopy": False},
        )
    )
    for lvl in ("lossless", "balanced"):
        ev_err_perm = _run_task(
            client,
            f"t-cmp-perm-{lvl}",
            "pdf-compress",
            [enc_perm_done["output_paths"][0]],
            tmp_path / f"cmp_perm_{lvl}",
            {"level": lvl},
        )
        assert ev_err_perm[-1]["event"] == "error"
        assert "文件已加密，请先使用「PDF 解密」移除密码后再压缩" in ev_err_perm[-1]["message"]


def test_detect_com_provider_wow6432node_fallback(monkeypatch: pytest.MonkeyPatch):
    """[P3-2] detect_com_provider falls back to WOW6432Node\\CLSID\\<clsid>\\LocalServer32."""
    if os.name != "nt":
        pytest.skip("Windows-only COM registry check")
    import winreg
    from services.office_to_pdf import detect_com_provider

    fake_clsid = "{000209FF-0000-0000-C000-000000000046}"
    fake_reg = {
        r"Word.Application\CLSID": fake_clsid,
        rf"WOW6432Node\CLSID\{fake_clsid}\LocalServer32": r'"C:\Program Files (x86)\Microsoft Office\root\Office16\WINWORD.EXE" /Automation',
    }

    class _DummyKey:
        def __init__(self, val: str):
            self.val = val

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

    def _fake_open_key(root, subkey):
        if subkey in fake_reg:
            return _DummyKey(fake_reg[subkey])
        raise FileNotFoundError(subkey)

    def _fake_query_value_ex(key, name):
        return (key.val, 1)

    monkeypatch.setattr(winreg, "OpenKey", _fake_open_key)
    monkeypatch.setattr(winreg, "QueryValueEx", _fake_query_value_ex)
    res = detect_com_provider()
    assert res == {"available": True, "provider": "ms-office"}


def _build_academic_paper_fixture(pdf_path: Path) -> None:
    """Create a realistic 2-page multi-column academic paper PDF for testing all 3 PDF->Word modes."""
    import io
    from services.common import find_chinese_font_path

    doc = fitz.open()
    cn_font = find_chinese_font_path()

    # Page 1: Title, Authors, Chinese Abstract, 2-column English body with hyphenation, math line, vector diagram
    p1 = doc.new_page(width=595.28, height=841.89)
    p1.insert_text((70, 62), "Attention Is All You Need: A Multi-Column Study", fontsize=17, fontname="tibo")
    p1.insert_text((185, 84), "Ashish Vaswani, Noam Shazeer, Niki Parmar", fontsize=10, fontname="tiit")

    if cn_font:
        p1.insert_font(fontname="cnfont", fontfile=cn_font)
        p1.insert_text((50, 118), "摘要：本文提出了一种完全基于注意力机制的全新神经网络", fontsize=10, fontname="cnfont")
        p1.insert_text((50, 134), "架构，彻底摒弃了循环和卷积结构，在机器翻译任务上实现突破。", fontsize=10, fontname="cnfont")

    p1.insert_text((50, 170), "1 Introduction", fontsize=13, fontname="tibo")
    left_lines = [
        "Recurrent neural networks, long short-term",
        "memory and gated recurrent architec-",
        "tures in particular, have been firmly es-",
        "tablished as state of the art approaches",
        "in sequence modeling and transduction",
        "problems such as language modeling.",
        "Attention mechanisms have become an",
        "integral part of compelling trans-",
        "former sequence models in various tasks.",
    ]
    y = 192
    for ln in left_lines:
        p1.insert_text((50, y), ln, fontsize=10, fontname="tiro")
        y += 14

    # Display math/symbol formula line (should stay intact in background during `layout` mode)
    p1.insert_text((55, y + 18), "∑ α · √(d) ≤ β → ∞", fontsize=11, fontname="cnfont" if cn_font else "tiro")

    p1.insert_text((315, 170), "2 Model Architecture", fontsize=13, fontname="tibo")
    right_lines = [
        "Most competitive neural sequence models",
        "have an encoder-decoder structure. Here,",
        "the encoder maps an input represen-",
        "tation of symbol sequences to continuous",
        "vectors. Given z, the decoder then gen-",
        "erates an output sequence one element",
        "at a time using self-attention layers.",
    ]
    y = 192
    for ln in right_lines:
        p1.insert_text((315, y), ln, fontsize=10, fontname="tiro")
        y += 14

    # Vector flowchart diagram (Transformer block)
    p1.draw_rect(fitz.Rect(320, 320, 530, 440), color=(0.2, 0.3, 0.6), fill=(0.95, 0.97, 1.0), width=1.2)
    p1.draw_rect(fitz.Rect(345, 335, 505, 365), color=(0.15, 0.45, 0.3), fill=(0.88, 0.96, 0.91), width=1.0)
    p1.insert_text((365, 354), "Multi-Head Attention", fontsize=10, fontname="hebo")
    p1.draw_line((425, 365), (425, 390), color=(0.2, 0.2, 0.2), width=1.2)
    p1.draw_rect(fitz.Rect(345, 390, 505, 420), color=(0.6, 0.35, 0.1), fill=(1.0, 0.95, 0.88), width=1.0)
    p1.insert_text((380, 409), "Feed Forward", fontsize=10, fontname="hebo")

    # Page 2: Bordered Evaluation Table + Embedded Raster Image + Monospace Snippet + Chinese Conclusion
    p2 = doc.new_page(width=595.28, height=841.89)
    p2.insert_text((50, 62), "3 Experimental Results", fontsize=14, fontname="tibo")
    p2.insert_text((50, 86), "Table 1 compares translation quality and training cost across baseline models.", fontsize=10, fontname="tiro")

    tx0, ty0 = 50, 105
    col_ws = [180, 140, 160]
    row_h = 26
    rows = [
        ["Model", "EN-DE BLEU", "Training Cost (FLOPs)"],
        ["ByteNet", "23.75", "1.0e20"],
        ["Transformer (base)", "27.3", "3.3e18"],
        ["Transformer (big)", "28.4", "2.3e19"],
    ]
    for r_i, row in enumerate(rows):
        cx = tx0
        for c_i, val in enumerate(row):
            rect = fitz.Rect(cx, ty0 + r_i * row_h, cx + col_ws[c_i], ty0 + (r_i + 1) * row_h)
            fill = (0.92, 0.94, 0.98) if r_i == 0 else None
            p2.draw_rect(rect, color=(0.2, 0.2, 0.2), fill=fill, width=0.8)
            p2.insert_text((cx + 8, ty0 + r_i * row_h + 17), val, fontsize=10, fontname="hebo" if r_i == 0 else "helv")
            cx += col_ws[c_i]

    # Embedded raster figure (160x100 >= 60x60)
    fig_buf = io.BytesIO()
    Image.new("RGB", (160, 100), (60, 120, 210)).save(fig_buf, format="PNG")
    p2.insert_image(fitz.Rect(50, 240, 250, 365), stream=fig_buf.getvalue())

    p2.insert_text((50, 400), "def attention(q, k, v): return softmax(q @ k.T) @ v", fontsize=9.5, fontname="cour")

    if cn_font:
        p2.insert_font(fontname="cnfont", fontfile=cn_font)
        p2.insert_text((50, 440), "结论：实验证明多头自注意力机制显著提升了并行训练效率。", fontsize=10, fontname="cnfont")

    doc.subset_fonts()
    doc.save(str(pdf_path))
    doc.close()


def test_pdf_font_mapping_and_postprocess_docx(tmp_path: Path):
    """Verify PDF/LaTeX/CJK font normalization and python-docx overflow post-processing."""
    import re
    import zipfile
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn
    from docx.shared import Pt
    from services.pdf_to_office import _map_pdf_font, _map_pdf_font_pair, _postprocess_docx

    # Subset prefix stripping & font family mapping
    assert _map_pdf_font("ABCDEE+NimbusRomNo9L-Regu") == "Times New Roman"
    assert _map_pdf_font("FABCDE+CMR10") == "Times New Roman"
    assert _map_pdf_font("CMBX12") == "Times New Roman"
    assert _map_pdf_font("CMTI10") == "Times New Roman"
    assert _map_pdf_font("LinuxLibertineO") == "Times New Roman"
    assert _map_pdf_font("p052") == "Times New Roman"
    assert _map_pdf_font("utmr") == "Times New Roman"
    assert _map_pdf_font("Helvetica-Bold") == "Arial"
    assert _map_pdf_font("NimbusSanL-Regu") == "Arial"
    assert _map_pdf_font("CMSS10") == "Arial"
    assert _map_pdf_font("Source Sans Pro") == "Arial"
    assert _map_pdf_font("uhvr") == "Arial"
    assert _map_pdf_font("CMTT10") == "Consolas"
    assert _map_pdf_font("Fira Code") == "Consolas"
    assert _map_pdf_font("ucrr") == "Consolas"
    assert _map_pdf_font("CMMI10") == "Cambria Math"
    assert _map_pdf_font("CMSY10") == "Cambria Math"
    assert _map_pdf_font("STIXGeneral") == "Cambria Math"
    assert _map_pdf_font("ABCDEE+STSong-Light") == "宋体"
    assert _map_pdf_font("NotoSerifCJKsc-Regular") == "宋体"
    assert _map_pdf_font("FangSong") == "仿宋"
    assert _map_pdf_font("STKaiti") == "楷体"
    assert _map_pdf_font("SimHei") == "黑体"
    assert _map_pdf_font("NotoSansCJKsc-Medium") == "微软雅黑"
    assert _map_pdf_font("PingFangSC-Regular") == "微软雅黑"

    # Mixed Chinese+English run gets dual ascii + eastAsia fonts
    assert _map_pdf_font_pair("ABCDEE+STSong-Light", text="摘要 Abstract") == ("Times New Roman", "宋体")
    assert _map_pdf_font_pair("ABCDEE+STSong-Light", text="纯中文摘要") == ("宋体", "宋体")
    assert _map_pdf_font_pair("ABCDEE+NimbusRomNo9L-Regu", text="Attention") == ("Times New Roman", "宋体")

    # Craft a raw DOCX with problematic pdf2docx artifacts and verify _postprocess_docx cleans all of them
    dirty_docx = tmp_path / "dirty_pdf2docx.docx"
    d = Document()

    p1 = d.add_paragraph()
    p1.paragraph_format.line_spacing = Pt(6)  # clipped exact spacing on 12pt text!
    r1 = p1.add_run("trans")
    r1.font.size = Pt(12)
    r1.font.name = "ABCDEE+NimbusRomNo9L-Regu"
    r1._r.get_or_add_rPr().rFonts.set(qn("w:eastAsia"), "ABCDEE+NimbusRomNo9L-Regu")
    # Inject extreme negative character tracking & crushed scaling
    sp_el = OxmlElement("w:spacing")
    sp_el.set(qn("w:val"), "-120")
    r1._r.rPr.append(sp_el)
    w_el = OxmlElement("w:w")
    w_el.set(qn("w:val"), "50")
    r1._r.rPr.append(w_el)
    # Inject broken soft break inside de-hyphenated word
    r1._r.append(OxmlElement("w:br"))
    r2 = p1.add_run("former")
    r2.font.size = Pt(12)
    r2.font.name = "CMR10"

    p2 = d.add_paragraph()
    r_cn = p2.add_run("中文测试")
    r_cn.font.name = "ZYXWVU+STSong-Light"
    r_cn._r.get_or_add_rPr().rFonts.set(qn("w:eastAsia"), "ZYXWVU+STSong-Light")

    tbl = d.add_table(rows=1, cols=2)
    tbl.autofit = True
    c0 = tbl.cell(0, 0)
    c0.paragraphs[0].add_run("Cell A").font.name = "Helvetica"
    # Add two spurious empty trailing paragraphs in the table cell
    c0.add_paragraph("")
    c0.add_paragraph("   ")
    tbl.cell(0, 1).paragraphs[0].add_run("Cell B").font.name = "CMTT10"

    d.save(str(dirty_docx))
    _postprocess_docx(str(dirty_docx))

    with zipfile.ZipFile(dirty_docx) as zf:
        doc_xml = zf.read("word/document.xml").decode("utf-8")
        styles_xml = zf.read("word/styles.xml").decode("utf-8")

    assert not re.search(r"[A-Z]{6}\+", doc_xml + styles_xml), "Subset prefix survived post-processing"
    for forbidden in ("NimbusRom", "CMR10", "STSong", "Helvetica", "CMTT10"):
        assert forbidden not in doc_xml, f"Raw PDF font {forbidden} survived post-processing"

    cleaned = Document(str(dirty_docx))
    assert "transformer" in cleaned.paragraphs[0].text
    assert cleaned.tables[0].autofit is False
    assert 'w:tblLayout w:type="fixed"' in doc_xml
    # Spurious trailing empty paragraphs stripped from table cell
    assert len(cleaned.tables[0].cell(0, 0).paragraphs) == 1
    # Extreme negative tracking & crushed width clamped
    assert 'w:val="-120"' not in doc_xml
    assert 'w:val="50"' not in doc_xml
    # Clipped exact 6pt line spacing converted to safe atLeast
    assert 'w:lineRule="atLeast"' in doc_xml


def test_pdf_to_word_academic_paper_all_three_modes(client: TestClient, tmp_path: Path):
    """End-to-end test of flow, layout (+ LibreOffice roundtrip), and clean-text modes on a 2-page academic paper."""
    import re
    import subprocess
    import zipfile

    paper_pdf = tmp_path / "academic_paper.pdf"
    _build_academic_paper_fixture(paper_pdf)

    # --- Mode 1: `flow` (default) ---
    done_flow = _assert_done(
        _run_task(client, "t-acad-flow", "pdf-to-word", [str(paper_pdf)], tmp_path / "flow", {"mode": "flow"})
    )
    flow_docx = Path(done_flow["output_paths"][0])
    with zipfile.ZipFile(flow_docx) as zf:
        flow_doc_xml = zf.read("word/document.xml").decode("utf-8")
        flow_styles_xml = zf.read("word/styles.xml").decode("utf-8")
    assert not re.search(r"[A-Z]{6}\+", flow_doc_xml + flow_styles_xml)
    for raw_font in ("NimbusRom", "Times-Roman", "Times-Bold", "Helvetica", "Courier"):
        assert raw_font not in flow_doc_xml

    d_flow = Document(str(flow_docx))
    flow_text = "\n".join(p.text for p in d_flow.paragraphs)
    for tbl in d_flow.tables:
        assert tbl.autofit is False
        for row in tbl.rows:
            flow_text += "\n" + " ".join(c.text for c in row.cells)
    assert "Attention Is All You Need" in flow_text
    assert "architectures" in flow_text
    assert "transformer" in flow_text
    assert "摘要" in flow_text and "注意力机制" in flow_text

    # --- Mode 2: `layout` (Exact-Coordinate Editable DOCX + LibreOffice round-trip) ---
    done_layout = _assert_done(
        _run_task(client, "t-acad-layout", "pdf-to-word", [str(paper_pdf)], tmp_path / "layout", {"mode": "layout"})
    )
    layout_docx = Path(done_layout["output_paths"][0])
    with zipfile.ZipFile(layout_docx) as zf:
        layout_xml = zf.read("word/document.xml").decode("utf-8")
    assert layout_xml.count('behindDoc="1"') == 2
    assert "mc:AlternateContent" in layout_xml
    assert "wps:txbx" in layout_xml
    assert "v:textbox" in layout_xml
    assert "txbxContent" in layout_xml
    assert not re.search(r"[A-Z]{6}\+", layout_xml)
    # Display math equation line stays in background rather than leaking broken symbols into textboxes
    assert "∑" not in layout_xml and "√" not in layout_xml
    assert "Attention Is All You Need" in layout_xml
    assert "摘要" in layout_xml

    health = client.get("/health").json()
    if health["libreoffice"]["available"]:
        done_rt = _assert_done(
            _run_task(
                client,
                "t-acad-layout-rt",
                "office-to-pdf",
                [str(layout_docx)],
                tmp_path / "layout_rt",
                {"engine": "libreoffice"},
            )
        )
        with fitz.open(done_rt["output_paths"][0]) as rt_pdf:
            assert len(rt_pdf) == 2, f"Expected exact 2-page roundtrip, got {len(rt_pdf)}"
            p1_txt = rt_pdf[0].get_text("text")
            p2_txt = rt_pdf[1].get_text("text")
            assert len(rt_pdf[0].get_images()) >= 1
            assert len(rt_pdf[1].get_images()) >= 1
            assert "Attention Is All You Need" in p1_txt
            assert "摘要" in p1_txt
            assert "Experimental Results" in p2_txt
            assert "Transformer (big)" in p2_txt

    # --- Mode 3: `clean-text` (Pure Semantic Reflow) ---
    done_clean = _assert_done(
        _run_task(client, "t-acad-clean", "pdf-to-word", [str(paper_pdf)], tmp_path / "clean", {"mode": "clean-text"})
    )
    clean_docx = Path(done_clean["output_paths"][0])
    with zipfile.ZipFile(clean_docx) as zf:
        clean_xml = zf.read("word/document.xml").decode("utf-8")
    assert "txbxContent" not in clean_xml
    assert "wp:anchor" not in clean_xml
    assert not re.search(r"[A-Z]{6}\+", clean_xml)

    d_clean = Document(str(clean_docx))
    assert len(d_clean.tables) >= 1
    assert len(d_clean.inline_shapes) >= 1
    heading_styles = {p.style.name for p in d_clean.paragraphs if p.style and p.style.name.startswith("Heading")}
    assert "Heading 1" in heading_styles
    assert "Heading 2" in heading_styles

    clean_para_text = "\n".join(p.text for p in d_clean.paragraphs)
    clean_table_text = "\n".join(c.text for t in d_clean.tables for r in t.rows for c in r.cells)
    assert "architectures" in clean_para_text
    assert "transformer" in clean_para_text
    assert "representation" in clean_para_text
    assert "全新神经网络架构" in clean_para_text
    assert "Transformer (big)" in clean_table_text and "28.4" in clean_table_text

    # --- Backwards-compatible legacy `--pdf2docx-worker` `[pages]` CLI arg & invalid mode rejection ---
    legacy_out = tmp_path / "legacy_p1.docx"
    proc = subprocess.run(
        [sys.executable, str(PYTHON_DIR / "server.py"), "--pdf2docx-worker", str(paper_pdf), str(legacy_out), "[0]"],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert proc.returncode == 0, f"Legacy worker CLI failed: {proc.stdout} {proc.stderr}"
    assert legacy_out.is_file() and legacy_out.stat().st_size > 0

    ev_bad = _run_task(client, "t-acad-badmode", "pdf-to-word", [str(paper_pdf)], tmp_path / "bad", {"mode": "invalid"})
    assert ev_bad[-1]["event"] == "error"


