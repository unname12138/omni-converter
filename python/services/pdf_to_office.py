"""PDF -> Office/Text/Image conversion services."""

from __future__ import annotations

import copy
import io
import json
import os
import re
import shutil
import sys
import tempfile
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import fitz  # PyMuPDF
import openpyxl
import pdfplumber
from docx import Document as DocxDocument
from docx.enum.section import WD_SECTION
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement, parse_xml
from docx.oxml.ns import nsdecls, qn
from docx.shared import Cm, Inches as DocxInches, Pt, RGBColor
from pdf2docx import Converter
from PIL import Image
from pptx import Presentation
from pptx.util import Inches

from .common import TaskContext, parse_page_ranges, run_process_with_cancel, safe_output_path

_WEBP_MAX_DIM = 16380
_WEBP_SCALE_STAGE = "已自动等比缩放以符合 WebP 16383px 尺寸上限"

_VALID_PDF_TO_WORD_MODES = ("flow", "layout", "clean-text")
_PT_TO_EMU = 12700

# Strip XML 1.0 illegal control chars & lone surrogates
_XML_ILLEGAL_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\ud800-\udfff\ufffe\uffff]")
# PDF 6-uppercase-letter subset prefix e.g. "ABCDEE+NimbusRomNo9L-Regu"
_SUBSET_PREFIX_RE = re.compile(r"^[A-Z]{6}\+")
# CJK ideographs & fullwidth punctuation
_CJK_CHAR_RE = re.compile(r"[\u3000-\u303f\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef]")
_LATIN_LETTER_RE = re.compile(r"[A-Za-z]")
# Math / symbol / special glyph fonts preserved in background during `layout` mode
_MATH_SYMBOL_FONT_RE = re.compile(
    r"(cmmi|cmsy|cmex|msam|msbm|euclid|mathematica|esint|wasy|stmary|"
    r"mt2|txsy|txmi|pxsy|pxmi|eufm|eurm|eusm|marvosym|bbold|dsrom|"
    r"cambria\s*math|stix|latin\s*modern\s*math|xits\s*math|"
    r"symbol|wingding|webding|zapfdingbat)",
    re.IGNORECASE,
)
# Math operators, arrows, Greek letters, super/subscripts, PUA / replacement glyphs
_MATH_GLYPH_RE = re.compile(
    r"[\u0370-\u03ff\u2070-\u209f\u2190-\u23ff\u25a0-\u27ff\u2900-\u2bff"
    r"\u2200-\u22ff\ue000-\uf8ff\ufffd\U0001d400-\U0001d7ff]"
)
_PUA_OR_REPLACEMENT_RE = re.compile(r"[\ue000-\uf8ff\ufffd]")
# Font style hint regexes for Type1/TeX fonts lacking PyMuPDF bold/italic flag bits
_BOLD_HINT_RE = re.compile(
    r"(?:^|[-_\s,])(?:bold|bd|medi|medium|demi|demibold|semibold|extrabold|heavy|black)(?:$|[-_\s,\d])|cmbx|bx\d",
    re.IGNORECASE,
)
_ITALIC_HINT_RE = re.compile(
    r"(?:^|[-_\s,])(?:italic|ital|it|oblique|obli|slant|sl)(?:$|[-_\s,\d])|cmti|cmsl|cmbxti",
    re.IGNORECASE,
)
# Numbered heading hints for clean-text mode
_NUMBERED_HEADING_RE = re.compile(
    r"^(?:\d+(?:\.\d+){0,2}\.?\s+\S|第[一二三四五六七八九十百\d]+[章节部分]\s*\S|[一二三四五六七八九十]+[、.]\s*\S)"
)

_RFONTS_THEME_ATTRS = (
    qn("w:asciiTheme"),
    qn("w:hAnsiTheme"),
    qn("w:eastAsiaTheme"),
    qn("w:cstheme"),
)


def _sanitize_xml_text(text: str) -> str:
    if not text:
        return ""
    return _XML_ILLEGAL_RE.sub("", text)


def _has_cjk(text: str) -> bool:
    return bool(text and _CJK_CHAR_RE.search(text))


def _is_cjk_char(ch: str) -> bool:
    return bool(ch and _CJK_CHAR_RE.match(ch))


def _strip_subset_prefix(raw_font: str) -> str:
    cleaned = (raw_font or "").strip().strip('"').strip("'")
    cleaned = _SUBSET_PREFIX_RE.sub("", cleaned)
    return cleaned.strip()


def _classify_pdf_font(raw_font: str, flags: int = 0) -> Tuple[str, str, bool]:
    """Classify a raw PDF font into `(latin_font, east_asia_font, is_cjk_primary)`."""
    cleaned = _strip_subset_prefix(raw_font)
    lower = cleaned.lower()
    compact = re.sub(r"[\s\-_,]+", "", lower)

    # 1. CJK fonts (ordered specific -> general so e.g. FangSong beats Song, NotoSerifCJK beats Serif)
    if any(k in compact for k in ("fangsong", "stfangsong", "fzfangsong", "仿宋")):
        return ("Times New Roman", "仿宋", True)
    if any(k in compact for k in ("kaiti", "stkaiti", "adobekaiti", "fzkai", "biaokai", "dfkai", "楷体")):
        return ("Times New Roman", "楷体", True)
    if any(k in compact for k in ("simhei", "stheiti", "heiti", "adobeheiti", "fzhei", "黑体")):
        return ("Arial", "黑体", True)
    if any(
        k in compact
        for k in (
            "yahei",
            "msyh",
            "pingfang",
            "notosanscjk",
            "sourcehansans",
            "dengxian",
            "hiraginosans",
            "droidsansfallback",
            "微软雅黑",
        )
    ):
        return ("Arial", "微软雅黑", True)
    if any(
        k in compact
        for k in (
            "simsun",
            "nsimsun",
            "songti",
            "stsong",
            "sourcehanserif",
            "sourcehansserif",
            "notoserifcjk",
            "adobesong",
            "fzshusong",
            "chinass",
            "chinas",
            "mingliu",
            "pmingliu",
            "宋体",
        )
    ):
        return ("Times New Roman", "宋体", True)

    # 2. Math fonts (check before generic serif/cambria)
    if any(
        k in compact
        for k in (
            "cambriamath",
            "cmmi",
            "cmsy",
            "cmex",
            "msam",
            "msbm",
            "symbol",
            "stix",
            "euclid",
            "mathematica",
            "esint",
            "wasy",
            "stmary",
            "eufm",
            "eurm",
            "eusm",
            "latinmodernmath",
            "xitsmath",
        )
    ):
        return ("Cambria Math", "宋体", False)

    # 3. Monospace fonts
    if any(
        k in compact
        for k in (
            "cour",
            "cmtt",
            "nimbusmono",
            "consolas",
            "inconsolata",
            "menlo",
            "dejavusansmono",
            "firacode",
            "ucrr",
            "pcrr",
            "lmtt",
            "sourcecodepro",
            "jetbrainsmono",
            "lucidaconsole",
            "monaco",
            "ubuntumono",
            "typewriter",
        )
    ):
        return ("Consolas", "微软雅黑", False)

    # 4. Sans-serif fonts
    if (
        any(
            k in compact
            for k in (
                "helv",
                "nimbussan",
                "cmss",
                "arial",
                "calibri",
                "roboto",
                "sourcesans",
                "opensans",
                "lato",
                "myriad",
                "frutiger",
                "uhvr",
                "phvr",
                "lmss",
                "dejavusans",
                "segoeui",
                "tahoma",
                "verdana",
                "trebuchet",
                "avenir",
                "futura",
                "notosans",
            )
        )
        or compact == "inter"
        or bool(re.match(r"^inter(?:regular|medium|bold|semibold|light|thin|italic|variable|$)", compact))
    ):
        return ("Arial", "微软雅黑", False)

    # 5. Serif / LaTeX fonts
    if (
        any(
            k in compact
            for k in (
                "times",
                "nimbusrom",
                "cmbx",
                "cmti",
                "cmsl",
                "garamond",
                "palatino",
                "cambria",
                "georgia",
                "linuxlibertine",
                "linlibertine",
                "utopia",
                "charter",
                "bookman",
                "p052",
                "utmr",
                "ptmr",
                "lmroman",
                "texgyretermes",
                "texgyrepagella",
                "baskerville",
                "caslon",
                "minionpro",
                "merriweather",
                "notoserif",
                "dejavuserif",
            )
        )
        or bool(re.match(r"^(?:cmr|lmr)\d*", compact))
    ):
        return ("Times New Roman", "宋体", False)

    # 6. Heuristic / flag-based fallback for unrecognized embedded/subset fonts
    if (flags & 8) or "mono" in compact or "code" in compact:
        return ("Consolas", "微软雅黑", False)
    if "sans" in compact or "gothic" in compact or "grotesk" in compact:
        return ("Arial", "微软雅黑", False)
    if "song" in compact or "ming" in compact:
        return ("Times New Roman", "宋体", True)
    if "hei" in compact:
        return ("Arial", "黑体", True)
    if "kai" in compact:
        return ("Times New Roman", "楷体", True)
    if (flags & 4) or "serif" in compact or "roman" in compact:
        return ("Times New Roman", "宋体", False)

    return ("Times New Roman", "宋体", False)


def _map_pdf_font(raw_font: str, flags: int = 0) -> str:
    """Return the primary Windows font name mapped from a PDF/LaTeX/PostScript/CJK font."""
    latin, east_asia, is_cjk = _classify_pdf_font(raw_font, flags=flags)
    return east_asia if is_cjk else latin


def _map_pdf_font_pair(raw_font: str, text: str = "", flags: int = 0) -> Tuple[str, str]:
    """Return `(ascii_hansi_font, east_asia_font)` for OOXML `w:rFonts`."""
    latin, east_asia, is_cjk = _classify_pdf_font(raw_font, flags=flags)
    if is_cjk:
        if text and _LATIN_LETTER_RE.search(text):
            return (latin, east_asia)
        return (east_asia, east_asia)
    return (latin, east_asia)


def _set_rfonts(rfonts_el: Any, ascii_font: str, east_asia_font: str) -> None:
    for attr in _RFONTS_THEME_ATTRS:
        if attr in rfonts_el.attrib:
            del rfonts_el.attrib[attr]
    rfonts_el.set(qn("w:ascii"), ascii_font)
    rfonts_el.set(qn("w:hAnsi"), ascii_font)
    rfonts_el.set(qn("w:eastAsia"), east_asia_font)
    rfonts_el.set(qn("w:cs"), ascii_font)


def _normalize_rfonts_in_xml(root: Any) -> None:
    """Walk every `<w:rFonts>` in an XML tree (runs, hyperlinks, tables, headers, styles)."""
    t_tag = qn("w:t")
    r_tag = qn("w:r")
    rpr_tag = qn("w:rPr")
    for rfonts in root.iter(qn("w:rFonts")):
        raw = (
            rfonts.get(qn("w:ascii"))
            or rfonts.get(qn("w:hAnsi"))
            or rfonts.get(qn("w:eastAsia"))
            or rfonts.get(qn("w:cs"))
            or ""
        )
        run_text = ""
        parent = rfonts.getparent()
        if parent is not None and parent.tag == rpr_tag:
            grandparent = parent.getparent()
            if grandparent is not None and grandparent.tag == r_tag:
                run_text = "".join(t.text or "" for t in grandparent.iter(t_tag))
        if not raw and not run_text:
            continue
        ascii_font, east_asia_font = _map_pdf_font_pair(raw, text=run_text)
        _set_rfonts(rfonts, ascii_font, east_asia_font)


def _normalize_run_metrics_in_xml(root: Any) -> None:
    """Guard against extreme negative character tracking or distorted horizontal scaling."""
    spacing_tag = qn("w:spacing")
    w_tag = qn("w:w")
    val_attr = qn("w:val")
    for rpr in root.iter(qn("w:rPr")):
        sp = rpr.find(spacing_tag)
        if sp is not None:
            raw_val = sp.get(val_attr)
            if raw_val is not None:
                try:
                    twips = int(raw_val)
                    if twips < -12 or twips > 40:
                        sp.set(val_attr, str(max(-12, min(40, twips))))
                except ValueError:
                    pass
        scale_el = rpr.find(w_tag)
        if scale_el is not None:
            raw_scale = scale_el.get(val_attr)
            if raw_scale is not None:
                try:
                    pct = int(raw_scale)
                    if pct < 85 or pct > 115:
                        scale_el.set(val_attr, str(max(85, min(115, pct))))
                except ValueError:
                    pass


def _paragraph_max_font_pt(p_el: Any, default_pt: float = 10.5) -> float:
    sz_tag = qn("w:sz")
    val_attr = qn("w:val")
    max_half_pt = 0
    for sz in p_el.iter(sz_tag):
        v = sz.get(val_attr)
        if v is not None:
            try:
                max_half_pt = max(max_half_pt, int(v))
            except ValueError:
                pass
    return (max_half_pt / 2.0) if max_half_pt > 0 else default_pt


def _normalize_paragraphs_in_xml(root: Any) -> None:
    """Clamp absurd paragraph spacing/indents and guard against clipped exact line spacing."""
    ppr_tag = qn("w:pPr")
    spacing_tag = qn("w:spacing")
    ind_tag = qn("w:ind")
    before_attr = qn("w:before")
    after_attr = qn("w:after")
    line_attr = qn("w:line")
    rule_attr = qn("w:lineRule")

    for p_el in root.iter(qn("w:p")):
        ppr = p_el.find(ppr_tag)
        if ppr is None:
            continue

        sp = ppr.find(spacing_tag)
        if sp is not None:
            for attr in (before_attr, after_attr):
                raw = sp.get(attr)
                if raw is not None:
                    try:
                        twips = int(raw)
                        if twips < 0:
                            sp.set(attr, "0")
                        elif twips > 1600:
                            sp.set(attr, "720")
                    except ValueError:
                        pass

            raw_line = sp.get(line_attr)
            if raw_line is not None:
                try:
                    line_val = int(raw_line)
                    rule = (sp.get(rule_attr) or "auto").lower()
                    max_pt = _paragraph_max_font_pt(p_el)
                    if rule == "exact":
                        line_pt = line_val / 20.0
                        if line_pt < max_pt * 1.08:
                            sp.set(rule_attr, "atLeast")
                            sp.set(line_attr, str(int(round(max_pt * 1.12 * 20))))
                        elif line_pt > max_pt * 2.8:
                            sp.set(line_attr, str(int(round(max_pt * 2.2 * 20))))
                    elif rule == "atleast":
                        line_pt = line_val / 20.0
                        if line_pt > max_pt * 2.8:
                            sp.set(line_attr, str(int(round(max_pt * 2.2 * 20))))
                    else:
                        # auto: 240 == 1.0x single line spacing
                        if line_val < 192:
                            sp.set(line_attr, "240")
                        elif line_val > 600:
                            sp.set(line_attr, "480")
                except ValueError:
                    pass

        ind = ppr.find(ind_tag)
        if ind is not None:
            for attr in (qn("w:left"), qn("w:right")):
                raw = ind.get(attr)
                if raw is not None:
                    try:
                        twips = int(raw)
                        if twips < -1440:
                            ind.set(attr, "0")
                        elif twips > 8000:
                            ind.set(attr, "0")
                    except ValueError:
                        pass


def _is_empty_trailing_paragraph(p_el: Any) -> bool:
    for t in p_el.iter(qn("w:t")):
        if t.text and t.text.strip():
            return False
    protected_tags = (
        qn("w:drawing"),
        qn("w:pict"),
        qn("w:object"),
        qn("w:br"),
        qn("w:fldChar"),
        qn("w:instrText"),
        qn("w:sectPr"),
        "{http://schemas.openxmlformats.org/markup-compatibility/2006}AlternateContent",
    )
    for child in p_el.iter():
        if child.tag in protected_tags:
            return False
    return True


def _normalize_tables_recursive(tables: List[Any]) -> None:
    """Fix table autofit/fixed-layout and strip spurious empty trailing cell paragraphs."""
    p_tag = qn("w:p")
    tblpr_tag = qn("w:tblPr")
    tbllayout_tag = qn("w:tblLayout")
    seen_tcs: set[int] = set()

    for table in tables:
        table.autofit = False
        tbl_el = table._tbl
        tbl_pr = tbl_el.find(tblpr_tag)
        if tbl_pr is None:
            tbl_pr = OxmlElement("w:tblPr")
            tbl_el.insert(0, tbl_pr)
        layout_el = tbl_pr.find(tbllayout_tag)
        if layout_el is None:
            layout_el = OxmlElement("w:tblLayout")
            tbl_pr.append(layout_el)
        layout_el.set(qn("w:type"), "fixed")

        for row in table.rows:
            for cell in row.cells:
                tc = cell._tc
                if id(tc) in seen_tcs:
                    continue
                seen_tcs.add(id(tc))
                if cell.tables:
                    _normalize_tables_recursive(cell.tables)
                p_children = [child for child in tc if child.tag == p_tag]
                while len(p_children) >= 2 and _is_empty_trailing_paragraph(p_children[-1]):
                    tc.remove(p_children.pop())


def _cleanup_broken_soft_breaks_in_xml(root: Any) -> None:
    """Remove spurious `<w:br/>` soft line breaks splitting de-hyphenated words or wrapped CJK lines."""
    p_tag = qn("w:p")
    r_tag = qn("w:r")
    t_tag = qn("w:t")
    br_tag = qn("w:br")
    type_attr = qn("w:type")

    for p_el in root.iter(p_tag):
        # Collect ordered leaf tokens (t elements and plain soft br elements) inside this paragraph
        tokens: List[Tuple[str, Any]] = []
        for child in p_el:
            if child.tag == r_tag:
                for sub in child:
                    if sub.tag == t_tag and sub.text:
                        tokens.append(("t", sub))
                    elif sub.tag == br_tag and not sub.get(type_attr):
                        tokens.append(("br", sub))

        for idx, (kind, el) in enumerate(tokens):
            if kind != "br":
                continue
            prev_t = tokens[idx - 1][1] if idx > 0 and tokens[idx - 1][0] == "t" else None
            next_t = tokens[idx + 1][1] if idx + 1 < len(tokens) and tokens[idx + 1][0] == "t" else None
            if prev_t is None or next_t is None:
                continue
            prev_txt = prev_t.text or ""
            next_txt = next_t.text or ""
            if not prev_txt or not next_txt:
                continue

            remove_br = False
            # Case A: hyphenated wrap left as "architec-<br/>tures"
            if re.search(r"[A-Za-z]{2,}-$", prev_txt) and re.match(r"^[a-z]", next_txt):
                prev_t.text = prev_txt[:-1]
                remove_br = True
            # Case B: pdf2docx deleted hyphen but kept "<br/>" -> "architec<br/>tures"
            elif re.search(r"[A-Za-z]$", prev_txt) and re.match(r"^[a-z]", next_txt):
                remove_br = True
            # Case C: wrapped CJK line split by soft break without sentence terminator
            elif _is_cjk_char(prev_txt[-1]) and _is_cjk_char(next_txt[0]) and prev_txt[-1] not in "。！？；：":
                remove_br = True

            if remove_br:
                parent_r = el.getparent()
                if parent_r is not None:
                    parent_r.remove(el)


def _postprocess_docx(docx_path: str) -> None:
    """Post-process a pdf2docx output DOCX for Windows/WPS font accuracy and overflow safety."""
    doc = DocxDocument(docx_path)

    # 1. Normalize fonts in styles (including Normal / docDefaults)
    _normalize_rfonts_in_xml(doc.styles.element)
    try:
        normal_style = doc.styles["Normal"]
        rpr = normal_style.element.get_or_add_rPr()
        rfonts = rpr.find(qn("w:rFonts"))
        if rfonts is None:
            rfonts = OxmlElement("w:rFonts")
            rpr.insert(0, rfonts)
        if not rfonts.get(qn("w:ascii")):
            _set_rfonts(rfonts, "Times New Roman", "宋体")
    except Exception:
        pass

    # 2. Normalize fonts, run metrics, soft breaks, and paragraph layout across document body
    body = doc.element.body
    _normalize_rfonts_in_xml(body)
    _normalize_run_metrics_in_xml(body)
    _cleanup_broken_soft_breaks_in_xml(body)
    _normalize_paragraphs_in_xml(body)

    # 3. Normalize headers & footers across all sections
    for section in doc.sections:
        for hf in (
            section.header,
            section.footer,
            section.first_page_header,
            section.first_page_footer,
            section.even_page_header,
            section.even_page_footer,
        ):
            if hf is not None and not hf.is_linked_to_previous:
                hf_el = hf._element
                _normalize_rfonts_in_xml(hf_el)
                _normalize_run_metrics_in_xml(hf_el)
                _cleanup_broken_soft_breaks_in_xml(hf_el)
                _normalize_paragraphs_in_xml(hf_el)
                if hf.tables:
                    _normalize_tables_recursive(hf.tables)

    # 4. Normalize tables recursively (autofit=False, fixed layout, remove empty trailing cell paras)
    if doc.tables:
        _normalize_tables_recursive(doc.tables)

    doc.save(docx_path)


def _open_pdf(file_path: str, password: Optional[str] = None) -> fitz.Document:
    doc = fitz.open(file_path)
    if doc.needs_pass:
        if not password or not doc.authenticate(password):
            doc.close()
            raise ValueError(f"PDF requires a valid password: {Path(file_path).name}")
    return doc


def _convert_pdf_to_word_flow(
    src: str,
    dst: str,
    pages: Optional[List[int]] = None,
    password: Optional[str] = None,
) -> None:
    """Mode 1 (`flow`): Tuned pdf2docx + python-docx font & layout overflow post-processing."""
    cv = Converter(src, password=password)
    try:
        supported = cv.default_settings
        desired = {
            "connected_border_tolerance": 1.5,
            "line_overlap_threshold": 0.9,
            "line_separate_threshold": 5.0,
            "line_break_free_space_ratio": 0.35,
            "clip_image_res_ratio": 3.0,
            "delete_end_line_hyphen": True,
            "min_section_height": 15.0,
            "list_not_table": True,
            "ignore_page_error": True,
        }
        kwargs = {k: v for k, v in desired.items() if k in supported}
        if pages is not None:
            cv.convert(dst, pages=pages, **kwargs)
        else:
            cv.convert(dst, **kwargs)
    finally:
        cv.close()

    _postprocess_docx(dst)


# ---------------------------------------------------------------------------
# Mode 2 (`layout`): Exact-Coordinate Editable DOCX with Math/Diagram Preservation
# ---------------------------------------------------------------------------


def _is_math_or_symbol_span(span: Dict[str, Any]) -> bool:
    """Identify specialized math/symbol/PUA spans that must stay crisp in the background image."""
    text = span.get("text") or ""
    stripped = text.strip()
    if not stripped:
        return False
    if _PUA_OR_REPLACEMENT_RE.search(stripped):
        return True
    cleaned_font = _strip_subset_prefix(str(span.get("font") or ""))
    if _MATH_SYMBOL_FONT_RE.search(cleaned_font):
        return True
    size = float(span.get("size") or 0.0)
    if size < 5.5:
        return True
    # Pure math/Greek/operator glyph cluster (e.g. "∑", "√", "α", "≤", "→")
    math_chars = _MATH_GLYPH_RE.findall(stripped)
    non_space = re.sub(r"\s+", "", stripped)
    if non_space and len(math_chars) == len(non_space):
        return True
    return False


def _should_keep_line_in_background(line: Dict[str, Any]) -> bool:
    """Decide whether an entire line should remain rendered in the 200 DPI background."""
    direction = line.get("dir") or (1.0, 0.0)
    # Keep rotated or vertical text (e.g. chart y-axis labels) intact in background
    if abs(float(direction[0]) - 1.0) > 0.05 or abs(float(direction[1])) > 0.05:
        return True

    spans = [s for s in (line.get("spans") or []) if (s.get("text") or "").strip()]
    if not spans:
        return True

    total_chars = 0
    math_chars = 0
    math_span_count = 0
    for s in spans:
        txt = re.sub(r"\s+", "", s.get("text") or "")
        total_chars += len(txt)
        if _is_math_or_symbol_span(s):
            math_span_count += 1
            math_chars += len(txt)
        else:
            math_chars += len(_MATH_GLYPH_RE.findall(txt))

    if total_chars == 0:
        return True
    # Keep display equations / formula-heavy lines intact in background so symbols & variables align 1:1
    if math_span_count == len(spans):
        return True
    if math_span_count > 0 and (math_chars / total_chars) >= 0.30:
        return True
    if math_chars >= 2 and (math_chars / total_chars) >= 0.25:
        return True
    if math_span_count >= 2 and total_chars <= 35:
        return True
    return False


def _split_line_into_horizontal_segments(
    spans: List[Dict[str, Any]],
    page_rect: fitz.Rect,
) -> List[Dict[str, Any]]:
    """Split a single PDF line horizontally if a large column/table gutter separates spans."""
    valid_spans: List[Dict[str, Any]] = []
    for s in spans:
        txt = _sanitize_xml_text(s.get("text") or "")
        if not txt or not txt.strip():
            continue
        bbox = fitz.Rect(s["bbox"])
        if bbox.is_empty or bbox.width <= 0.1 or bbox.height <= 0.1:
            continue
        cx = (bbox.x0 + bbox.x1) * 0.5
        cy = (bbox.y0 + bbox.y1) * 0.5
        if not (page_rect.x0 - 2 <= cx <= page_rect.x1 + 2 and page_rect.y0 - 2 <= cy <= page_rect.y1 + 2):
            continue
        if _is_math_or_symbol_span(s):
            continue
        valid_spans.append({**s, "text": txt, "rect": bbox})

    if not valid_spans:
        return []

    valid_spans.sort(key=lambda s: (s["rect"].x0, s["rect"].y0))

    segments: List[List[Dict[str, Any]]] = [[valid_spans[0]]]
    for sp in valid_spans[1:]:
        prev = segments[-1][-1]
        fs = max(float(prev.get("size") or 10.0), float(sp.get("size") or 10.0))
        gap = sp["rect"].x0 - prev["rect"].x1
        if gap > max(18.0, fs * 2.2):
            segments.append([sp])
        else:
            segments[-1].append(sp)

    result: List[Dict[str, Any]] = []
    for seg in segments:
        x0 = min(s["rect"].x0 for s in seg)
        y0 = min(s["rect"].y0 for s in seg)
        x1 = max(s["rect"].x1 for s in seg)
        y1 = max(s["rect"].y1 for s in seg)
        max_fs = max(float(s.get("size") or 10.0) for s in seg)
        origins = [float(s["origin"][1]) for s in seg if s.get("origin")]
        origin_y = sum(origins) / len(origins) if origins else y1
        result.append(
            {
                "spans": seg,
                "x0": x0,
                "y0": y0,
                "x1": x1,
                "y1": y1,
                "max_fs": max_fs,
                "origin_y": origin_y,
            }
        )
    return result


def _extract_horizontal_rules(page: fitz.Page) -> List[Tuple[float, float, float]]:
    """Return `(y, x0, x1)` for horizontal vector lines and rectangle top/bottom edges."""
    rules: List[Tuple[float, float, float]] = []
    try:
        for d in page.get_drawings() or []:
            rect = d.get("rect")
            if rect is None:
                continue
            r = fitz.Rect(rect)
            if r.width < 12.0:
                continue
            if r.height <= 2.5:
                rules.append(((r.y0 + r.y1) * 0.5, r.x0, r.x1))
            else:
                rules.append((r.y0, r.x0, r.x1))
                rules.append((r.y1, r.x0, r.x1))
    except Exception:
        pass
    return rules


def _has_rule_between(
    rules: List[Tuple[float, float, float]],
    y_top: float,
    y_bot: float,
    x0: float,
    x1: float,
) -> bool:
    for ry, rx0, rx1 in rules:
        if y_top - 0.5 <= ry <= y_bot + 0.5:
            if min(x1, rx1) - max(x0, rx0) > 8.0:
                return True
    return False


def _merge_adjacent_layout_groups(
    groups: List[Dict[str, Any]],
    rules: List[Tuple[float, float, float]],
) -> List[Dict[str, Any]]:
    """Merge vertically adjacent single/multi-line groups split across PyMuPDF blocks in the same column."""
    if len(groups) < 2:
        return groups

    # Sort gently by (y0, x0) and greedily attach any group that cleanly continues an open paragraph group
    ordered = sorted(groups, key=lambda g: (g["y0"], g["x0"]))
    merged: List[Dict[str, Any]] = []
    for g in ordered:
        best_idx: Optional[int] = None
        best_gap = 1e9
        for idx in range(len(merged) - 1, -1, -1):
            prev = merged[idx]
            v_gap = g["y0"] - prev["y1"]
            max_fs = max(prev["max_fs"], g["max_fs"])
            if v_gap > max_fs * 0.55:
                continue
            if v_gap < -2.0:
                continue
            if abs(prev["max_fs"] - g["max_fs"]) > max_fs * 0.15:
                continue
            x_overlap = min(prev["x1"], g["x1"]) - max(prev["x0"], g["x0"])
            if x_overlap <= 0:
                continue
            dx0 = g["x0"] - prev["x0"]
            if not (abs(dx0) <= 5.0 or (len(prev["lines"]) == 1 and -30.0 <= dx0 <= 0.0)):
                continue
            if _has_rule_between(rules, prev["y1"], g["y0"], min(prev["x0"], g["x0"]), max(prev["x1"], g["x1"])):
                continue
            if v_gap < best_gap:
                best_gap = v_gap
                best_idx = idx

        if best_idx is not None:
            combined_lines = merged[best_idx]["lines"] + g["lines"]
            merged[best_idx] = _finalize_textbox_group(combined_lines)
        else:
            merged.append(g)

    return merged


def _extract_layout_textbox_groups(page: fitz.Page) -> Tuple[List[Dict[str, Any]], List[fitz.Rect]]:
    """Extract editable textbox groups and exact span bboxes to redact from the page background."""
    flags = fitz.TEXTFLAGS_DICT & ~fitz.TEXT_MEDIABOX_CLIP
    page_dict = page.get_text("dict", flags=flags, sort=True)
    page_rect = page.rect
    rules = _extract_horizontal_rules(page)

    groups: List[Dict[str, Any]] = []
    redact_rects: List[fitz.Rect] = []

    for block in page_dict.get("blocks") or []:
        if block.get("type") != 0:
            continue

        block_segments: List[Dict[str, Any]] = []
        for line in block.get("lines") or []:
            if _should_keep_line_in_background(line):
                continue
            segs = _split_line_into_horizontal_segments(line.get("spans") or [], page_rect)
            for seg in segs:
                block_segments.append(seg)
                for sp in seg["spans"]:
                    redact_rects.append(sp["rect"])

        if not block_segments:
            continue

        # Group consecutive compatible segments within the same visual column/paragraph
        cur_lines: List[Dict[str, Any]] = [block_segments[0]]
        for seg in block_segments[1:]:
            prev = cur_lines[-1]
            prev_h = max(1.0, prev["y1"] - prev["y0"])
            cur_h = max(1.0, seg["y1"] - seg["y0"])
            v_gap = seg["y0"] - prev["y1"]
            same_row_overlap = min(prev["y1"], seg["y1"]) - max(prev["y0"], seg["y0"])
            x_overlap = min(prev["x1"], seg["x1"]) - max(prev["x0"], seg["x0"])

            should_split = False
            # Side-by-side column/table fragments on the same row
            if same_row_overlap > min(prev_h, cur_h) * 0.4:
                should_split = True
            # Non-overlapping horizontal columns
            elif x_overlap < 0:
                should_split = True
            # Horizontal table/box border separating lines
            elif _has_rule_between(rules, prev["y1"], seg["y0"], min(prev["x0"], seg["x0"]), max(prev["x1"], seg["x1"])):
                should_split = True
            # Large vertical gap -> separate paragraph/block
            elif v_gap > max(prev_h, cur_h) * 0.65:
                should_split = True
            # Significant font size jump (e.g., heading -> body)
            elif abs(seg["max_fs"] - prev["max_fs"]) > max(prev["max_fs"], seg["max_fs"]) * 0.25:
                should_split = True
            # Large left-edge jump (allow modest first-line indent on line 0 -> line 1)
            else:
                dx0 = seg["x0"] - prev["x0"]
                if len(cur_lines) == 1 and -36.0 <= dx0 <= 0.0:
                    pass  # first-line indent transitioning to body left edge
                elif abs(dx0) > max(24.0, prev["max_fs"] * 2.5):
                    should_split = True

            if should_split:
                groups.append(_finalize_textbox_group(cur_lines))
                cur_lines = [seg]
            else:
                cur_lines.append(seg)

        if cur_lines:
            groups.append(_finalize_textbox_group(cur_lines))

    groups = _merge_adjacent_layout_groups(groups, rules)
    return groups, redact_rects


def _finalize_textbox_group(lines: List[Dict[str, Any]]) -> Dict[str, Any]:
    x0 = min(l["x0"] for l in lines)
    y0 = min(l["y0"] for l in lines)
    x1 = max(l["x1"] for l in lines)
    y1 = max(l["y1"] for l in lines)
    max_fs = max(l["max_fs"] for l in lines)
    return {
        "lines": lines,
        "x0": x0,
        "y0": y0,
        "x1": x1,
        "y1": y1,
        "max_fs": max_fs,
    }


def _build_txbx_content(group: Dict[str, Any]) -> Any:
    """Build `<w:txbxContent>` XML element for a layout textbox group."""
    txbx_content = OxmlElement("w:txbxContent")
    lines = group["lines"]
    group_x0 = group["x0"]
    group_max_fs = group["max_fs"]

    avg_step: Optional[float] = None
    if len(lines) >= 2:
        dy = lines[-1]["origin_y"] - lines[0]["origin_y"]
        if dy > 0:
            raw_step = dy / (len(lines) - 1)
            avg_step = max(group_max_fs * 1.05, min(group_max_fs * 2.2, raw_step))

    for line_idx, line in enumerate(lines):
        p = OxmlElement("w:p")
        ppr = OxmlElement("w:pPr")
        spacing = OxmlElement("w:spacing")
        spacing.set(qn("w:before"), "0")
        spacing.set(qn("w:after"), "0")
        if avg_step is not None:
            spacing.set(qn("w:line"), str(int(round(avg_step * 20))))
            spacing.set(qn("w:lineRule"), "exact")
        else:
            spacing.set(qn("w:line"), "240")
            spacing.set(qn("w:lineRule"), "auto")
        ppr.append(spacing)

        # Preserve slight horizontal indent relative to the group's left edge (e.g. first-line indent)
        rel_indent = line["x0"] - group_x0
        if rel_indent >= 2.0:
            ind = OxmlElement("w:ind")
            ind.set(qn("w:left"), str(int(round(rel_indent * 20))))
            ppr.append(ind)

        # Disable Word auto-expanding gaps between CJK and Latin so widths stay faithful
        auto_de = OxmlElement("w:autoSpaceDE")
        auto_de.set(qn("w:val"), "0")
        ppr.append(auto_de)
        auto_dn = OxmlElement("w:autoSpaceDN")
        auto_dn.set(qn("w:val"), "0")
        ppr.append(auto_dn)
        p.append(ppr)

        spans = line["spans"]
        for sp_idx, sp in enumerate(spans):
            txt = sp["text"]
            if sp_idx > 0:
                prev_sp = spans[sp_idx - 1]
                prev_txt = prev_sp["text"]
                gap = sp["rect"].x0 - prev_sp["rect"].x1
                sp_fs = float(sp.get("size") or 10.0)
                if (
                    gap > sp_fs * 0.22
                    and not prev_txt.endswith((" ", "\t"))
                    and not txt.startswith((" ", "\t"))
                    and not (_is_cjk_char(prev_txt[-1]) and _is_cjk_char(txt[0]))
                ):
                    txt = " " + txt

            r = OxmlElement("w:r")
            rpr = OxmlElement("w:rPr")

            raw_font = str(sp.get("font") or "")
            sp_flags = int(sp.get("flags") or 0)
            ascii_font, east_asia_font = _map_pdf_font_pair(raw_font, text=txt, flags=sp_flags)
            rfonts = OxmlElement("w:rFonts")
            _set_rfonts(rfonts, ascii_font, east_asia_font)
            rpr.append(rfonts)

            cleaned_font = _strip_subset_prefix(raw_font)
            is_bold = bool(sp_flags & 16) or bool(_BOLD_HINT_RE.search(cleaned_font))
            is_italic = bool(sp_flags & 2) or bool(_ITALIC_HINT_RE.search(cleaned_font))
            is_super = bool(sp_flags & 1)

            if is_bold:
                rpr.append(OxmlElement("w:b"))
                rpr.append(OxmlElement("w:bCs"))
            if is_italic:
                rpr.append(OxmlElement("w:i"))
                rpr.append(OxmlElement("w:iCs"))

            color_int = int(sp.get("color") or 0) & 0xFFFFFF
            color_el = OxmlElement("w:color")
            color_el.set(qn("w:val"), f"{color_int:06X}")
            rpr.append(color_el)

            fs_pt = max(4.0, min(96.0, float(sp.get("size") or 10.0)))
            half_pt = max(8, int(round(fs_pt * 2)))
            sz = OxmlElement("w:sz")
            sz.set(qn("w:val"), str(half_pt))
            rpr.append(sz)
            sz_cs = OxmlElement("w:szCs")
            sz_cs.set(qn("w:val"), str(half_pt))
            rpr.append(sz_cs)

            if is_super:
                va = OxmlElement("w:vertAlign")
                va.set(qn("w:val"), "superscript")
                rpr.append(va)

            r.append(rpr)
            t = OxmlElement("w:t")
            if txt.startswith(" ") or txt.endswith(" ") or "  " in txt:
                t.set("{http://www.w3.org/XML/1998/namespace}space", "preserve")
            t.text = txt
            r.append(t)
            p.append(r)

        txbx_content.append(p)

    return txbx_content


def _make_background_anchor_xml(
    r_id: str,
    page_w_emu: int,
    page_h_emu: int,
    doc_pr_id: int,
    pic_id: int,
    page_num: int,
) -> Any:
    xml_str = (
        f'<w:drawing {nsdecls("w", "wp", "a", "pic", "r")}>'
        f'<wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" '
        f'relativeHeight="1" behindDoc="1" locked="1" layoutInCell="1" allowOverlap="1">'
        f'<wp:simplePos x="0" y="0"/>'
        f'<wp:positionH relativeFrom="page"><wp:posOffset>0</wp:posOffset></wp:positionH>'
        f'<wp:positionV relativeFrom="page"><wp:posOffset>0</wp:posOffset></wp:positionV>'
        f'<wp:extent cx="{page_w_emu}" cy="{page_h_emu}"/>'
        f'<wp:effectExtent l="0" t="0" r="0" b="0"/>'
        f'<wp:wrapNone/>'
        f'<wp:docPr id="{doc_pr_id}" name="PageBg_{page_num}"/>'
        f'<wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr>'
        f'<a:graphic>'
        f'<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">'
        f'<pic:pic>'
        f'<pic:nvPicPr>'
        f'<pic:cNvPr id="{pic_id}" name="PageBg_{page_num}.png"/>'
        f'<pic:cNvPicPr/>'
        f'</pic:nvPicPr>'
        f'<pic:blipFill>'
        f'<a:blip r:embed="{r_id}"/>'
        f'<a:stretch><a:fillRect/></a:stretch>'
        f'</pic:blipFill>'
        f'<pic:spPr>'
        f'<a:xfrm><a:off x="0" y="0"/><a:ext cx="{page_w_emu}" cy="{page_h_emu}"/></a:xfrm>'
        f'<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>'
        f'</pic:spPr>'
        f'</pic:pic>'
        f'</a:graphicData>'
        f'</a:graphic>'
        f'</wp:anchor>'
        f'</w:drawing>'
    )
    return parse_xml(xml_str)


def _make_textbox_alt_content_xml(
    x_pt: float,
    y_pt: float,
    w_pt: float,
    h_pt: float,
    doc_pr_id: int,
    z_index: int,
    box_idx: int,
    txbx_content: Any,
) -> Any:
    """Create a dual-compatible Word DrawingML (`wps:wsp`) + VML (`v:textbox`) anchored textbox."""
    x_emu = max(0, int(round(x_pt * _PT_TO_EMU)))
    y_emu = max(0, int(round(y_pt * _PT_TO_EMU)))
    w_emu = max(_PT_TO_EMU, int(round(w_pt * _PT_TO_EMU)))
    h_emu = max(_PT_TO_EMU, int(round(h_pt * _PT_TO_EMU)))
    rel_height = 251658240 + z_index

    shell = parse_xml(
        f'<mc:AlternateContent '
        f'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" '
        f'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" '
        f'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" '
        f'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
        f'xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" '
        f'xmlns:v="urn:schemas-microsoft-com:vml">'
        f'<mc:Choice Requires="wps">'
        f'<w:drawing>'
        f'<wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" '
        f'relativeHeight="{rel_height}" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1">'
        f'<wp:simplePos x="0" y="0"/>'
        f'<wp:positionH relativeFrom="page"><wp:posOffset>{x_emu}</wp:posOffset></wp:positionH>'
        f'<wp:positionV relativeFrom="page"><wp:posOffset>{y_emu}</wp:posOffset></wp:positionV>'
        f'<wp:extent cx="{w_emu}" cy="{h_emu}"/>'
        f'<wp:effectExtent l="0" t="0" r="0" b="0"/>'
        f'<wp:wrapNone/>'
        f'<wp:docPr id="{doc_pr_id}" name="TextBox_{box_idx}"/>'
        f'<wp:cNvGraphicFramePr/>'
        f'<a:graphic>'
        f'<a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">'
        f'<wps:wsp>'
        f'<wps:cNvSpPr txBox="1"/>'
        f'<wps:spPr>'
        f'<a:xfrm><a:off x="0" y="0"/><a:ext cx="{w_emu}" cy="{h_emu}"/></a:xfrm>'
        f'<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>'
        f'<a:noFill/>'
        f'<a:ln><a:noFill/></a:ln>'
        f'</wps:spPr>'
        f'<wps:txbx/>'
        f'<wps:bodyPr rot="0" spcFirstLastPara="0" vertOverflow="overflow" horzOverflow="overflow" '
        f'vert="horz" wrap="square" lIns="0" tIns="0" rIns="0" bIns="0" numCol="1" spcCol="0" '
        f'rtlCol="0" fromWordArt="0" anchor="t" anchorCtr="0" forceAA="0" compatLnSpc="1">'
        f'<a:noAutofit/>'
        f'</wps:bodyPr>'
        f'</wps:wsp>'
        f'</a:graphicData>'
        f'</a:graphic>'
        f'</wp:anchor>'
        f'</w:drawing>'
        f'</mc:Choice>'
        f'<mc:Fallback>'
        f'<w:pict>'
        f'<v:rect id="TextBoxVml_{box_idx}" '
        f'style="position:absolute;margin-left:{x_pt:.2f}pt;margin-top:{y_pt:.2f}pt;'
        f'width:{w_pt:.2f}pt;height:{h_pt:.2f}pt;z-index:{10 + z_index};'
        f'mso-position-horizontal-relative:page;mso-position-vertical-relative:page" '
        f'filled="f" stroked="f">'
        f'<v:textbox inset="0,0,0,0"/>'
        f'</v:rect>'
        f'</w:pict>'
        f'</mc:Fallback>'
        f'</mc:AlternateContent>'
    )

    wps_txbx = shell.find(".//{http://schemas.microsoft.com/office/word/2010/wordprocessingShape}txbx")
    v_textbox = shell.find(".//{urn:schemas-microsoft-com:vml}textbox")
    wps_txbx.append(txbx_content)
    v_textbox.append(copy.deepcopy(txbx_content))
    return shell


def _render_redacted_page_bg(
    src_doc: fitz.Document,
    page_index: int,
    redact_rects: List[fitz.Rect],
    dpi: int = 200,
) -> bytes:
    """Clone a single page in-memory, redact only editable text spans, and render at high DPI."""
    tmp_doc = fitz.open()
    try:
        tmp_doc.insert_pdf(src_doc, from_page=page_index, to_page=page_index)
        tmp_page = tmp_doc[0]
        for rect in redact_rects:
            r = fitz.Rect(rect)
            if r.height > 3.0:
                dy = min(0.8, r.height * 0.08)
                r.y0 += dy
                r.y1 -= dy
            if r.width > 2.0:
                dx = min(0.4, r.width * 0.03)
                r.x0 += dx
                r.x1 -= dx
            if not r.is_empty and r.width > 0.1 and r.height > 0.1:
                tmp_page.add_redact_annot(r, fill=None)

        if redact_rects:
            tmp_page.apply_redactions(
                images=fitz.PDF_REDACT_IMAGE_NONE,
                graphics=fitz.PDF_REDACT_LINE_ART_NONE,
                text=fitz.PDF_REDACT_TEXT_REMOVE,
            )

        zoom = dpi / 72.0
        pix = tmp_page.get_pixmap(matrix=fitz.Matrix(zoom, zoom), alpha=False)
        png_bytes = pix.tobytes("png")
        if len(png_bytes) > 1_200_000:
            im = Image.frombytes("RGB", [pix.width, pix.height], pix.samples)
            buf = io.BytesIO()
            im.save(buf, format="JPEG", quality=92, optimize=True)
            return buf.getvalue()
        return png_bytes
    finally:
        tmp_doc.close()


def _configure_exact_section(section: Any, width_pt: float, height_pt: float) -> None:
    # Word maximum page dimension is 22 inches (1584 pt)
    w_pt = max(72.0, min(1584.0, width_pt))
    h_pt = max(72.0, min(1584.0, height_pt))
    section.page_width = Pt(w_pt)
    section.page_height = Pt(h_pt)
    section.top_margin = Pt(0)
    section.bottom_margin = Pt(0)
    section.left_margin = Pt(0)
    section.right_margin = Pt(0)
    section.header_distance = Pt(0)
    section.footer_distance = Pt(0)


def _convert_pdf_to_word_layout(
    src: str,
    dst: str,
    pages: Optional[List[int]] = None,
    password: Optional[str] = None,
) -> None:
    """Mode 2 (`layout`): 1:1 Exact-Coordinate Editable DOCX preserving diagrams & math formulas."""
    pdf_doc = _open_pdf(src, password)
    try:
        total = len(pdf_doc)
        if total == 0:
            raise ValueError("PDF has no pages")
        page_indices = list(range(total)) if pages is None else [p for p in pages if 0 <= p < total]
        if not page_indices:
            raise ValueError("No valid pages selected for conversion")

        doc = DocxDocument()
        # Normalize Normal style defaults
        try:
            normal = doc.styles["Normal"]
            rpr = normal.element.get_or_add_rPr()
            rfonts = rpr.find(qn("w:rFonts"))
            if rfonts is None:
                rfonts = OxmlElement("w:rFonts")
                rpr.insert(0, rfonts)
            _set_rfonts(rfonts, "Times New Roman", "宋体")
        except Exception:
            pass

        doc_pr_counter = 10
        box_counter = 0
        prev_size: Optional[Tuple[float, float]] = None

        for idx, p_idx in enumerate(page_indices):
            page = pdf_doc[p_idx]
            page_w = float(page.rect.width)
            page_h = float(page.rect.height)

            if idx == 0:
                _configure_exact_section(doc.sections[0], page_w, page_h)
                anchor_p = doc.add_paragraph()
            elif prev_size is not None and (
                abs(page_w - prev_size[0]) > 0.5 or abs(page_h - prev_size[1]) > 0.5
            ):
                sec = doc.add_section(WD_SECTION.NEW_PAGE)
                _configure_exact_section(sec, page_w, page_h)
                anchor_p = doc.add_paragraph()
            else:
                anchor_p = doc.add_paragraph()
                anchor_p.paragraph_format.page_break_before = True

            prev_size = (page_w, page_h)

            # Keep anchor paragraph ultra-compact (1pt) so it can NEVER spill onto an extra page
            pf = anchor_p.paragraph_format
            pf.space_before = Pt(0)
            pf.space_after = Pt(0)
            pf.line_spacing = Pt(1)

            groups, redact_rects = _extract_layout_textbox_groups(page)
            bg_bytes = _render_redacted_page_bg(pdf_doc, p_idx, redact_rects, dpi=200)

            bg_stream = io.BytesIO(bg_bytes)
            r_id, _img = doc.part.get_or_add_image(bg_stream)

            page_w_emu = int(round(max(72.0, min(1584.0, page_w)) * _PT_TO_EMU))
            page_h_emu = int(round(max(72.0, min(1584.0, page_h)) * _PT_TO_EMU))

            bg_run = anchor_p.add_run()
            bg_run.font.size = Pt(1)
            doc_pr_counter += 1
            bg_doc_pr_id = doc_pr_counter
            doc_pr_counter += 1
            bg_pic_id = doc_pr_counter
            bg_run._r.append(
                _make_background_anchor_xml(
                    r_id=r_id,
                    page_w_emu=page_w_emu,
                    page_h_emu=page_h_emu,
                    doc_pr_id=bg_doc_pr_id,
                    pic_id=bg_pic_id,
                    page_num=p_idx + 1,
                )
            )

            # Emit each logical text block as a transparent borderless anchored textbox
            for g_idx, g in enumerate(groups):
                x0 = max(0.0, g["x0"])
                y0 = max(0.0, g["y0"] - 0.5)
                raw_w = max(4.0, g["x1"] - g["x0"])
                raw_h = max(g["max_fs"] * 1.15, g["y1"] - g["y0"])

                # Compute neighbor-aware right slack so narrow columns never wrap early OR overlap
                avail_right = page_w - g["x1"]
                for other_idx, other in enumerate(groups):
                    if other_idx == g_idx:
                        continue
                    if other["x0"] >= g["x1"] - 2.0 and min(g["y1"], other["y1"]) > max(g["y0"], other["y0"]):
                        avail_right = min(avail_right, other["x0"] - g["x1"])

                desired_slack_w = max(4.0, raw_w * 0.04)
                if avail_right > 2.0:
                    right_slack = min(desired_slack_w, max(2.0, avail_right * 0.75))
                else:
                    right_slack = min(4.0, max(0.0, page_w - g["x1"]))

                box_w = min(max(4.0, page_w - x0), raw_w + right_slack)
                bottom_slack = max(3.0, g["max_fs"] * 0.4)
                box_h = min(max(6.0, page_h - y0), raw_h + bottom_slack)

                txbx_content = _build_txbx_content(g)
                box_counter += 1
                doc_pr_counter += 1

                tb_run = anchor_p.add_run()
                tb_run.font.size = Pt(1)
                tb_run._r.append(
                    _make_textbox_alt_content_xml(
                        x_pt=x0,
                        y_pt=y0,
                        w_pt=box_w,
                        h_pt=box_h,
                        doc_pr_id=doc_pr_counter,
                        z_index=box_counter,
                        box_idx=box_counter,
                        txbx_content=txbx_content,
                    )
                )

        doc.save(dst)
    finally:
        pdf_doc.close()


# ---------------------------------------------------------------------------
# Mode 3 (`clean-text`): Pure Semantic Text Reflow + Native Headings/Tables/Images
# ---------------------------------------------------------------------------


def _join_wrapped_lines(lines: List[str]) -> str:
    """Merge wrapped PDF text lines into a clean flowing paragraph with de-hyphenation & CJK join."""
    result = ""
    for raw_line in lines:
        line = re.sub(r"[ \t]+", " ", _sanitize_xml_text(raw_line)).strip()
        if not line:
            continue
        if not result:
            result = line
            continue

        # De-hyphenate wrapped English word: "trans-" + "former" -> "transformer"
        if re.search(r"[A-Za-z]{2,}-$", result) and re.match(r"^[a-z]", line):
            result = result[:-1] + line
        # Join CJK lines cleanly with NO spurious space
        elif _is_cjk_char(result[-1]) or _is_cjk_char(line[0]):
            result = result + line
        else:
            result = result + " " + line
    return result


def _estimate_body_font_size(pdf_doc: fitz.Document, page_indices: List[int]) -> float:
    """Compute character-weighted median font size across selected pages."""
    size_weights: Dict[float, int] = {}
    for p_idx in page_indices:
        pdict = pdf_doc[p_idx].get_text("dict")
        for block in pdict.get("blocks") or []:
            if block.get("type") != 0:
                continue
            for line in block.get("lines") or []:
                for sp in line.get("spans") or []:
                    txt = (sp.get("text") or "").strip()
                    if not txt:
                        continue
                    sz = round(float(sp.get("size") or 10.5) * 2) / 2.0
                    if 5.0 <= sz <= 48.0:
                        size_weights[sz] = size_weights.get(sz, 0) + len(txt)

    if not size_weights:
        return 10.5

    total_chars = sum(size_weights.values())
    half = total_chars / 2.0
    acc = 0
    for sz in sorted(size_weights.keys()):
        acc += size_weights[sz]
        if acc >= half:
            return sz
    return 10.5


def _order_items_reading_flow(items: List[Dict[str, Any]], page_width: float) -> List[Dict[str, Any]]:
    """Order page elements naturally, handling 2-column academic layouts column-by-column."""
    if len(items) < 4:
        return sorted(items, key=lambda it: (it["y0"], it["x0"]))

    mid_x = page_width * 0.5
    left_count = sum(1 for it in items if it["x1"] <= mid_x + 12.0)
    right_count = sum(1 for it in items if it["x0"] >= mid_x - 12.0)

    if left_count < 2 or right_count < 2:
        return sorted(items, key=lambda it: (it["y0"], it["x0"]))

    full_items: List[Dict[str, Any]] = []
    col_items: List[Dict[str, Any]] = []
    for it in items:
        if it["x0"] < mid_x - 15.0 and it["x1"] > mid_x + 15.0:
            full_items.append(it)
        else:
            col_items.append(it)

    full_items.sort(key=lambda it: (it["y0"], it["x0"]))
    col_items.sort(key=lambda it: (it["y0"], it["x0"]))

    # Partition column items into horizontal bands split by full-width items (e.g. Title / wide Table)
    ordered: List[Dict[str, Any]] = []
    band_top = -1e9
    for full in full_items:
        band = [it for it in col_items if band_top <= it["y0"] < full["y0"]]
        left_band = sorted([it for it in band if (it["x0"] + it["x1"]) * 0.5 < mid_x], key=lambda it: it["y0"])
        right_band = sorted([it for it in band if (it["x0"] + it["x1"]) * 0.5 >= mid_x], key=lambda it: it["y0"])
        ordered.extend(left_band)
        ordered.extend(right_band)
        ordered.append(full)
        band_top = full["y0"]

    tail_band = [it for it in col_items if it["y0"] >= band_top]
    left_tail = sorted([it for it in tail_band if (it["x0"] + it["x1"]) * 0.5 < mid_x], key=lambda it: it["y0"])
    right_tail = sorted([it for it in tail_band if (it["x0"] + it["x1"]) * 0.5 >= mid_x], key=lambda it: it["y0"])
    ordered.extend(left_tail)
    ordered.extend(right_tail)
    return ordered


def _set_cell_shading(cell: Any, fill_hex: str) -> None:
    tc_pr = cell._tc.get_or_add_tcPr()
    shd = parse_xml(f'<w:shd {nsdecls("w")} w:fill="{fill_hex}"/>')
    tc_pr.append(shd)


def _apply_clean_run_font(run: Any, size_pt: float, bold: bool = False, color: Optional[RGBColor] = None) -> None:
    run.font.size = Pt(size_pt)
    run.bold = bold
    if color is not None:
        run.font.color.rgb = color
    rpr = run._r.get_or_add_rPr()
    rfonts = rpr.find(qn("w:rFonts"))
    if rfonts is None:
        rfonts = OxmlElement("w:rFonts")
        rpr.insert(0, rfonts)
    _set_rfonts(rfonts, "Times New Roman", "微软雅黑")


def _configure_clean_text_styles(doc: DocxDocument) -> None:
    sec = doc.sections[0]
    sec.page_width = Cm(21.0)
    sec.page_height = Cm(29.7)
    sec.top_margin = Cm(2.54)
    sec.bottom_margin = Cm(2.54)
    sec.left_margin = Cm(2.54)
    sec.right_margin = Cm(2.54)

    normal = doc.styles["Normal"]
    normal.font.size = Pt(10.5)
    normal.font.color.rgb = RGBColor(0x1F, 0x29, 0x37)
    normal.paragraph_format.line_spacing = 1.15
    normal.paragraph_format.space_before = Pt(0)
    normal.paragraph_format.space_after = Pt(6)
    rpr = normal.element.get_or_add_rPr()
    rfonts = rpr.find(qn("w:rFonts"))
    if rfonts is None:
        rfonts = OxmlElement("w:rFonts")
        rpr.insert(0, rfonts)
    _set_rfonts(rfonts, "Times New Roman", "微软雅黑")

    heading_specs = [
        ("Heading 1", 16.0, 14.0, 6.0),
        ("Heading 2", 13.5, 11.0, 4.0),
        ("Heading 3", 11.5, 8.0, 3.0),
    ]
    for style_name, sz, sb, sa in heading_specs:
        try:
            st = doc.styles[style_name]
            st.font.size = Pt(sz)
            st.font.bold = True
            st.font.color.rgb = RGBColor(0x11, 0x18, 0x27)
            st.paragraph_format.space_before = Pt(sb)
            st.paragraph_format.space_after = Pt(sa)
            st.paragraph_format.keep_with_next = True
            hrpr = st.element.get_or_add_rPr()
            hrfonts = hrpr.find(qn("w:rFonts"))
            if hrfonts is None:
                hrfonts = OxmlElement("w:rFonts")
                hrpr.insert(0, hrfonts)
            _set_rfonts(hrfonts, "Times New Roman", "微软雅黑")
        except Exception:
            pass


def _convert_pdf_to_word_clean_text(
    src: str,
    dst: str,
    pages: Optional[List[int]] = None,
    password: Optional[str] = None,
) -> None:
    """Mode 3 (`clean-text`): Pure semantic document reflow with native headings, tables & images."""
    pdf_doc = _open_pdf(src, password)
    plumber_pdf = None
    try:
        total = len(pdf_doc)
        if total == 0:
            raise ValueError("PDF has no pages")
        page_indices = list(range(total)) if pages is None else [p for p in pages if 0 <= p < total]
        if not page_indices:
            raise ValueError("No valid pages selected for conversion")

        try:
            plumber_pdf = pdfplumber.open(src, password=password or "")
        except Exception:
            plumber_pdf = None

        body_size = _estimate_body_font_size(pdf_doc, page_indices)
        doc = DocxDocument()
        _configure_clean_text_styles(doc)
        max_img_width_in = 5.8

        for page_pos, p_idx in enumerate(page_indices):
            page = pdf_doc[p_idx]
            page_items: List[Dict[str, Any]] = []
            table_bboxes: List[fitz.Rect] = []

            # 1. Extract tables via pdfplumber
            if plumber_pdf is not None and p_idx < len(plumber_pdf.pages):
                try:
                    plumber_page = plumber_pdf.pages[p_idx]
                    found_tables = plumber_page.find_tables() or []
                    for tbl in found_tables:
                        raw_rows = tbl.extract() or []
                        cleaned_rows: List[List[str]] = []
                        for row in raw_rows:
                            if not row:
                                continue
                            cells = [
                                _join_wrapped_lines((str(c) if c is not None else "").splitlines())
                                for c in row
                            ]
                            if any(cells):
                                cleaned_rows.append(cells)
                        if not cleaned_rows:
                            continue
                        num_cols = max(len(r) for r in cleaned_rows)
                        if len(cleaned_rows) < 2 and num_cols < 2:
                            continue
                        bbox = fitz.Rect(tbl.bbox)
                        table_bboxes.append(bbox)
                        page_items.append(
                            {
                                "kind": "table",
                                "x0": bbox.x0,
                                "y0": bbox.y0,
                                "x1": bbox.x1,
                                "y1": bbox.y1,
                                "rows": cleaned_rows,
                                "num_cols": num_cols,
                            }
                        )
                except Exception:
                    pass

            # 2. Extract embedded images (pixel width >= 60 and height >= 60)
            seen_xrefs: set[int] = set()
            for img_info in page.get_image_info(xrefs=True) or []:
                xref = int(img_info.get("xref") or 0)
                if xref <= 0 or xref in seen_xrefs:
                    continue
                seen_xrefs.add(xref)
                try:
                    extracted = pdf_doc.extract_image(xref)
                except Exception:
                    continue
                if not extracted or not extracted.get("image"):
                    continue
                pw = int(extracted.get("width") or 0)
                ph = int(extracted.get("height") or 0)
                if pw < 60 or ph < 60:
                    continue
                bbox = fitz.Rect(img_info.get("bbox") or (0, 0, pw, ph))
                if bbox.width < 24 or bbox.height < 24:
                    continue
                page_items.append(
                    {
                        "kind": "image",
                        "x0": bbox.x0,
                        "y0": bbox.y0,
                        "x1": bbox.x1,
                        "y1": bbox.y1,
                        "image_bytes": extracted["image"],
                    }
                )

            # 3. Extract text blocks via PyMuPDF sort=True (skipping text inside detected tables)
            pdict = page.get_text("dict", sort=True)
            for block in pdict.get("blocks") or []:
                if block.get("type") != 0:
                    continue
                b_lines_text: List[str] = []
                total_chars = 0
                weighted_fs = 0.0
                bold_chars = 0
                valid_rects: List[fitz.Rect] = []

                for line in block.get("lines") or []:
                    line_rect = fitz.Rect(line["bbox"])
                    cx = (line_rect.x0 + line_rect.x1) * 0.5
                    cy = (line_rect.y0 + line_rect.y1) * 0.5
                    if any(tb.contains((cx, cy)) for tb in table_bboxes):
                        continue

                    spans = line.get("spans") or []
                    line_parts: List[str] = []
                    for sp in spans:
                        t = _sanitize_xml_text(sp.get("text") or "")
                        if not t:
                            continue
                        line_parts.append(t)
                        stripped_len = len(t.strip())
                        if stripped_len > 0:
                            fs = float(sp.get("size") or body_size)
                            weighted_fs += fs * stripped_len
                            total_chars += stripped_len
                            sp_flags = int(sp.get("flags") or 0)
                            cleaned_font = _strip_subset_prefix(str(sp.get("font") or ""))
                            if (sp_flags & 16) or _BOLD_HINT_RE.search(cleaned_font):
                                bold_chars += stripped_len

                    joined_line = "".join(line_parts).strip()
                    if joined_line:
                        b_lines_text.append(joined_line)
                        valid_rects.append(line_rect)

                if not b_lines_text or total_chars == 0:
                    continue

                merged_text = _join_wrapped_lines(b_lines_text)
                if not merged_text:
                    continue

                avg_fs = weighted_fs / total_chars
                is_mostly_bold = (bold_chars / total_chars) >= 0.65
                bx0 = min(r.x0 for r in valid_rects)
                by0 = min(r.y0 for r in valid_rects)
                bx1 = max(r.x1 for r in valid_rects)
                by1 = max(r.y1 for r in valid_rects)

                page_items.append(
                    {
                        "kind": "text",
                        "x0": bx0,
                        "y0": by0,
                        "x1": bx1,
                        "y1": by1,
                        "text": merged_text,
                        "avg_fs": avg_fs,
                        "is_bold": is_mostly_bold,
                    }
                )

            ordered_items = _order_items_reading_flow(page_items, float(page.rect.width))

            # Merge consecutive tightly-spaced body text blocks in the same column into single paragraphs
            merged_items: List[Dict[str, Any]] = []
            for item in ordered_items:
                if (
                    merged_items
                    and item["kind"] == "text"
                    and merged_items[-1]["kind"] == "text"
                ):
                    prev = merged_items[-1]
                    max_fs = max(prev["avg_fs"], item["avg_fs"])
                    v_gap = item["y0"] - prev["y1"]
                    prev_is_heading = prev["avg_fs"] >= body_size * 1.12 or (
                        prev["is_bold"] and len(prev["text"]) <= 90 and bool(_NUMBERED_HEADING_RE.match(prev["text"]))
                    )
                    cur_is_heading = item["avg_fs"] >= body_size * 1.12 or (
                        item["is_bold"] and len(item["text"]) <= 90 and bool(_NUMBERED_HEADING_RE.match(item["text"]))
                    )
                    x_overlap = min(prev["x1"], item["x1"]) - max(prev["x0"], item["x0"])
                    same_left = abs(item["x0"] - prev["x0"]) <= 6.0 or (-30.0 <= item["x0"] - prev["x0"] <= 0.0)
                    if (
                        not prev_is_heading
                        and not cur_is_heading
                        and prev["is_bold"] == item["is_bold"]
                        and abs(prev["avg_fs"] - item["avg_fs"]) <= max_fs * 0.12
                        and -2.0 <= v_gap <= max_fs * 0.60
                        and x_overlap > 0
                        and same_left
                    ):
                        prev["text"] = _join_wrapped_lines([prev["text"], item["text"]])
                        prev["x0"] = min(prev["x0"], item["x0"])
                        prev["x1"] = max(prev["x1"], item["x1"])
                        prev["y1"] = max(prev["y1"], item["y1"])
                        continue
                merged_items.append(item)

            # Render ordered items into clean native Word elements (ZERO floating textboxes)
            for item in merged_items:
                kind = item["kind"]
                if kind == "text":
                    txt = item["text"]
                    avg_fs = item["avg_fs"]
                    is_bold = item["is_bold"]
                    is_short = len(txt) <= 160 and not txt.endswith(("。", "."))

                    heading_level: Optional[int] = None
                    if avg_fs >= body_size * 1.45 and len(txt) <= 180:
                        heading_level = 1
                    elif avg_fs >= body_size * 1.22 and is_short:
                        heading_level = 2
                    elif (avg_fs >= body_size * 1.08 and is_bold and is_short) or (
                        avg_fs >= body_size * 1.12 and len(txt) <= 110 and is_short
                    ):
                        heading_level = 3
                    elif is_bold and len(txt) <= 90 and _NUMBERED_HEADING_RE.match(txt):
                        heading_level = 2 if not re.match(r"^\d+\.\d+", txt) else 3

                    if heading_level is not None:
                        h_p = doc.add_heading("", level=heading_level)
                        run = h_p.add_run(txt)
                        size_map = {1: 16.0, 2: 13.5, 3: 11.5}
                        _apply_clean_run_font(run, size_map[heading_level], bold=True, color=RGBColor(0x11, 0x18, 0x27))
                    else:
                        p = doc.add_paragraph()
                        run = p.add_run(txt)
                        _apply_clean_run_font(run, 10.5, bold=False, color=RGBColor(0x1F, 0x29, 0x37))

                elif kind == "table":
                    rows = item["rows"]
                    num_cols = item["num_cols"]
                    table = doc.add_table(rows=len(rows), cols=num_cols)
                    try:
                        table.style = "Table Grid"
                    except Exception:
                        pass
                    table.alignment = WD_TABLE_ALIGNMENT.CENTER
                    table.autofit = False

                    for r_idx, row_vals in enumerate(rows):
                        row_cells = table.rows[r_idx].cells
                        for c_idx in range(num_cols):
                            val = row_vals[c_idx] if c_idx < len(row_vals) else ""
                            cell = row_cells[c_idx]
                            p = cell.paragraphs[0]
                            p.paragraph_format.space_before = Pt(2)
                            p.paragraph_format.space_after = Pt(2)
                            p.paragraph_format.line_spacing = 1.1
                            run = p.add_run(val)
                            _apply_clean_run_font(
                                run,
                                9.5,
                                bold=(r_idx == 0),
                                color=RGBColor(0x11, 0x18, 0x27),
                            )
                            if r_idx == 0:
                                _set_cell_shading(cell, "F3F4F6")

                    # Subtle visual breathing room after table
                    spacer = doc.add_paragraph()
                    spacer.paragraph_format.space_before = Pt(0)
                    spacer.paragraph_format.space_after = Pt(4)

                elif kind == "image":
                    try:
                        with Image.open(io.BytesIO(item["image_bytes"])) as im:
                            if im.mode not in ("RGB", "RGBA"):
                                im = im.convert("RGB")
                            out_buf = io.BytesIO()
                            im.save(out_buf, format="PNG")
                            out_buf.seek(0)
                        disp_w_in = max(1.0, min(max_img_width_in, (item["x1"] - item["x0"]) / 72.0))
                        img_p = doc.add_paragraph()
                        img_p.alignment = WD_ALIGN_PARAGRAPH.CENTER
                        img_p.paragraph_format.space_before = Pt(4)
                        img_p.paragraph_format.space_after = Pt(6)
                        img_p.add_run().add_picture(out_buf, width=DocxInches(disp_w_in))
                    except Exception:
                        pass

            # Keep clean document flow across pages (no forced empty trailing break on last page)
            if page_pos < len(page_indices) - 1 and not ordered_items:
                doc.add_page_break()

        doc.save(dst)
    finally:
        if plumber_pdf is not None:
            try:
                plumber_pdf.close()
            except Exception:
                pass
        pdf_doc.close()


def run_pdf2docx_convert(
    src: str,
    dst: str,
    pages: Optional[List[int]] = None,
    password: Optional[str] = None,
    mode: str = "flow",
) -> None:
    """Convert a PDF to DOCX inside the current (isolated worker) process."""
    normalized_mode = (mode or "flow").strip().lower()
    if normalized_mode not in _VALID_PDF_TO_WORD_MODES:
        raise ValueError(f"Unsupported pdf-to-word mode: {mode}")

    if normalized_mode == "layout":
        _convert_pdf_to_word_layout(src, dst, pages=pages, password=password)
    elif normalized_mode == "clean-text":
        _convert_pdf_to_word_clean_text(src, dst, pages=pages, password=password)
    else:
        _convert_pdf_to_word_flow(src, dst, pages=pages, password=password)


def _convert_pdf_to_word_subprocess(
    src_path: str,
    output_dir: str,
    pages_0: Optional[List[int]],
    password: Optional[str],
    ctx: TaskContext,
    mode: str = "flow",
    timeout_seconds: float = 600.0,
) -> Path:
    """Run PDF->Word conversion in an isolated subprocess so cancellation kills it immediately without stray files."""
    src_resolved = str(Path(src_path).resolve())
    stem = Path(src_path).stem
    tmp_dir = Path(tempfile.mkdtemp(prefix="omni_pdf2docx_"))
    tmp_docx = tmp_dir / f"{stem}.tmp.docx"
    try:
        if getattr(sys, "frozen", False):
            cmd = [sys.executable, "--pdf2docx-worker", src_resolved, str(tmp_docx)]
        else:
            server_py = str(Path(__file__).resolve().parent.parent / "server.py")
            cmd = [sys.executable, server_py, "--pdf2docx-worker", src_resolved, str(tmp_docx)]
        worker_options: Dict[str, Any] = {"mode": mode}
        if pages_0 is not None:
            worker_options["pages"] = pages_0
        cmd.append(json.dumps(worker_options))

        worker_env = None
        if password:
            worker_env = dict(os.environ)
            worker_env["OMNI_PDF_PASSWORD"] = password

        rc, stdout, stderr = run_process_with_cancel(
            cmd,
            ctx,
            timeout_seconds=timeout_seconds,
            env=worker_env,
        )
        ctx.check_cancelled()
        if rc != 0 or not tmp_docx.is_file():
            msg = (stderr or stdout or "").strip()
            for line in reversed((stdout or "").splitlines()):
                line = line.strip()
                if line.startswith("{") and line.endswith("}"):
                    try:
                        parsed = json.loads(line)
                        if parsed.get("error"):
                            msg = str(parsed["error"])
                            break
                    except Exception:
                        pass
            raise RuntimeError(f"PDF to Word conversion failed (exit {rc}): {msg or 'no output DOCX'}")

        out_path = safe_output_path(output_dir, stem, ".docx")
        shutil.move(str(tmp_docx), str(out_path))
        return out_path
    finally:
        if tmp_docx.exists():
            try:
                tmp_docx.unlink()
            except OSError:
                pass
        shutil.rmtree(tmp_dir, ignore_errors=True)


def pdf_to_word(
    input_paths: List[str],
    output_dir: str,
    options: Dict,
    ctx: TaskContext,
) -> List[str]:
    page_ranges = options.get("pageRanges") or options.get("page_ranges")
    password = options.get("password") or None
    mode = str(options.get("mode") or "flow").strip().lower()
    if mode not in _VALID_PDF_TO_WORD_MODES:
        raise ValueError(f"Unsupported pdf-to-word mode: {mode}")

    outputs: List[str] = []
    total = len(input_paths)
    if total == 0:
        raise ValueError("No input PDF files provided")

    for idx, src in enumerate(input_paths):
        ctx.check_cancelled()
        base_pct = (idx / total) * 100.0
        span = 100.0 / total
        ctx.progress(base_pct + span * 0.05, f"Converting {Path(src).name} to Word ({idx + 1}/{total})")

        doc = _open_pdf(src, password)
        total_pages = len(doc)
        doc.close()

        pages_0 = parse_page_ranges(page_ranges, total_pages) if page_ranges else None
        out_path = _convert_pdf_to_word_subprocess(src, output_dir, pages_0, password, ctx, mode=mode)

        outputs.append(str(out_path))
        ctx.progress(base_pct + span, f"Completed {out_path.name}")

    return outputs


def _sanitize_sheet_name(name: str, existing: set[str]) -> str:
    invalid = set('[]:*?/\\')
    cleaned = "".join("_" if ch in invalid else ch for ch in name).strip() or "Sheet"
    cleaned = cleaned[:31]
    candidate = cleaned
    n = 1
    while candidate in existing:
        suffix = f"_{n}"
        candidate = f"{cleaned[: 31 - len(suffix)]}{suffix}"
        n += 1
    existing.add(candidate)
    return candidate


def _write_rows_to_sheet(ws, rows: List[List[str]]) -> None:
    for row in rows:
        ws.append([("" if cell is None else str(cell).strip()) for cell in row])


def _extract_page_rows(page) -> List[List[str]]:
    """Extract tables via pdfplumber; fall back to text-line extraction if no tables found."""
    tables = page.extract_tables() or []
    rows: List[List[str]] = []
    has_meaningful_table = False
    for table in tables:
        if not table:
            continue
        cleaned_table = [
            [("" if c is None else str(c).replace("\n", " ").strip()) for c in r]
            for r in table
            if r and any(c is not None and str(c).strip() for c in r)
        ]
        if cleaned_table:
            if has_meaningful_table:
                rows.append([])  # blank separator between tables
            rows.extend(cleaned_table)
            has_meaningful_table = True

    if has_meaningful_table:
        return rows

    # Fallback: line-by-line text extraction split on wide whitespace / tabs
    text = page.extract_text() or ""
    if not text.strip():
        return []
    for line in text.splitlines():
        stripped = line.strip()
        if not stripped:
            continue
        if "\t" in stripped:
            rows.append([part.strip() for part in stripped.split("\t")])
        else:
            import re
            cols = [part.strip() for part in re.split(r"\s{2,}", stripped) if part.strip()]
            rows.append(cols if cols else [stripped])
    return rows


def pdf_to_excel(
    input_paths: List[str],
    output_dir: str,
    options: Dict,
    ctx: TaskContext,
) -> List[str]:
    sheet_mode = (options.get("sheetMode") or options.get("sheet_mode") or "single").lower()
    page_ranges = options.get("pageRanges") or options.get("page_ranges")
    password = options.get("password") or None
    outputs: List[str] = []
    total = len(input_paths)
    if total == 0:
        raise ValueError("No input PDF files provided")

    for idx, src in enumerate(input_paths):
        ctx.check_cancelled()
        base_pct = (idx / total) * 100.0
        span = 100.0 / total
        out_path = safe_output_path(output_dir, Path(src).stem, ".xlsx")
        ctx.progress(base_pct + 5, f"Extracting tables from {Path(src).name}")

        wb = openpyxl.Workbook()
        used_names: set[str] = set()
        default_ws = wb.active

        with pdfplumber.open(src, password=password or "") as pdf:
            page_indices = parse_page_ranges(page_ranges, len(pdf.pages))
            if sheet_mode == "per-page":
                first = True
                for i, p_idx in enumerate(page_indices):
                    ctx.check_cancelled()
                    page = pdf.pages[p_idx]
                    ws_name = _sanitize_sheet_name(f"Page_{p_idx + 1}", used_names)
                    if first:
                        ws = default_ws
                        ws.title = ws_name
                        first = False
                    else:
                        ws = wb.create_sheet(title=ws_name)
                    rows = _extract_page_rows(page)
                    _write_rows_to_sheet(ws, rows)
                    ctx.progress(
                        base_pct + span * ((i + 1) / max(1, len(page_indices))),
                        f"Extracted page {p_idx + 1}/{len(pdf.pages)}",
                    )
            else:
                ws = default_ws
                ws.title = _sanitize_sheet_name("Extracted", used_names)
                first_block = True
                for i, p_idx in enumerate(page_indices):
                    ctx.check_cancelled()
                    page = pdf.pages[p_idx]
                    rows = _extract_page_rows(page)
                    if rows:
                        if not first_block:
                            ws.append([])
                        _write_rows_to_sheet(ws, rows)
                        first_block = False
                    ctx.progress(
                        base_pct + span * ((i + 1) / max(1, len(page_indices))),
                        f"Extracted page {p_idx + 1}/{len(pdf.pages)}",
                    )

        wb.save(str(out_path))
        outputs.append(str(out_path))

    return outputs


def pdf_to_ppt(
    input_paths: List[str],
    output_dir: str,
    options: Dict,
    ctx: TaskContext,
) -> List[str]:
    dpi = int(options.get("dpi") or 150)
    dpi = max(72, min(300, dpi))
    page_ranges = options.get("pageRanges") or options.get("page_ranges")
    password = options.get("password") or None
    outputs: List[str] = []
    total = len(input_paths)
    if total == 0:
        raise ValueError("No input PDF files provided")

    for idx, src in enumerate(input_paths):
        ctx.check_cancelled()
        base_pct = (idx / total) * 100.0
        span = 100.0 / total
        out_path = safe_output_path(output_dir, Path(src).stem, ".pptx")
        doc = _open_pdf(src, password)
        try:
            page_indices = parse_page_ranges(page_ranges, len(doc))
            prs = Presentation()
            first_rect = doc[page_indices[0]].rect
            # PDF points -> inches (72 pt/in), clamped to PowerPoint safe limits (max 56 in)
            w_in = max(1.0, min(56.0, first_rect.width / 72.0))
            h_in = max(1.0, min(56.0, first_rect.height / 72.0))
            prs.slide_width = Inches(w_in)
            prs.slide_height = Inches(h_in)
            blank_layout = prs.slide_layouts[6]

            zoom = dpi / 72.0
            mat = fitz.Matrix(zoom, zoom)

            for i, p_idx in enumerate(page_indices):
                ctx.check_cancelled()
                page = doc[p_idx]
                pix = page.get_pixmap(matrix=mat, alpha=False)
                img_bytes = pix.tobytes("png")
                slide = prs.slides.add_slide(blank_layout)

                # Fit image preserving exact aspect ratio centered on slide
                img_ratio = pix.width / max(1, pix.height)
                slide_ratio = w_in / h_in
                if img_ratio >= slide_ratio:
                    pic_w = Inches(w_in)
                    pic_h = Inches(w_in / img_ratio)
                    left = Inches(0)
                    top = Inches((h_in - w_in / img_ratio) / 2.0)
                else:
                    pic_h = Inches(h_in)
                    pic_w = Inches(h_in * img_ratio)
                    left = Inches((w_in - h_in * img_ratio) / 2.0)
                    top = Inches(0)

                slide.shapes.add_picture(io.BytesIO(img_bytes), left, top, width=pic_w, height=pic_h)
                ctx.progress(
                    base_pct + span * ((i + 1) / max(1, len(page_indices))),
                    f"Rendering slide {i + 1}/{len(page_indices)}",
                )

            prs.save(str(out_path))
            outputs.append(str(out_path))
        finally:
            doc.close()

    return outputs


def pdf_to_txt(
    input_paths: List[str],
    output_dir: str,
    options: Dict,
    ctx: TaskContext,
) -> List[str]:
    include_headers = bool(options.get("includePageHeaders", True))
    page_ranges = options.get("pageRanges") or options.get("page_ranges")
    password = options.get("password") or None
    outputs: List[str] = []
    total = len(input_paths)
    if total == 0:
        raise ValueError("No input PDF files provided")

    for idx, src in enumerate(input_paths):
        ctx.check_cancelled()
        base_pct = (idx / total) * 100.0
        span = 100.0 / total
        out_path = safe_output_path(output_dir, Path(src).stem, ".txt")
        doc = _open_pdf(src, password)
        chunks: List[str] = []
        try:
            page_indices = parse_page_ranges(page_ranges, len(doc))
            for i, p_idx in enumerate(page_indices):
                ctx.check_cancelled()
                text = doc[p_idx].get_text("text")
                if include_headers:
                    chunks.append(f"--- 第 {p_idx + 1} 页 ---\n{text.rstrip()}")
                else:
                    chunks.append(text.rstrip())
                ctx.progress(
                    base_pct + span * ((i + 1) / max(1, len(page_indices))),
                    f"Extracting text page {p_idx + 1}/{len(doc)}",
                )
        finally:
            doc.close()

        out_path.write_text("\n\n".join(chunks) + ("\n" if chunks else ""), encoding="utf-8")
        outputs.append(str(out_path))

    return outputs


def _save_pil_image(img: Image.Image, out_path: Path, fmt: str, quality: int = 90) -> None:
    fmt_lower = fmt.lower()
    if fmt_lower in ("jpg", "jpeg"):
        if img.mode in ("RGBA", "LA", "P"):
            bg = Image.new("RGB", img.size, (255, 255, 255))
            if img.mode == "P":
                img = img.convert("RGBA")
            bg.paste(img, mask=img.split()[-1] if "A" in img.mode else None)
            img = bg
        elif img.mode != "RGB":
            img = img.convert("RGB")
        img.save(str(out_path), format="JPEG", quality=quality, optimize=True)
    elif fmt_lower == "webp":
        img.save(str(out_path), format="WEBP", quality=quality)
    else:
        img.save(str(out_path), format="PNG")


def pdf_to_images(
    input_paths: List[str],
    output_dir: str,
    options: Dict,
    ctx: TaskContext,
) -> List[str]:
    fmt = (options.get("format") or "png").lower()
    if fmt == "jpeg":
        fmt = "jpg"
    if fmt not in ("png", "jpg", "webp"):
        raise ValueError(f"Unsupported output image format: {fmt}")

    dpi = int(options.get("dpi") or 150)
    dpi = max(36, min(600, dpi))
    mode = (options.get("mode") or "pages").lower()
    page_ranges = options.get("pageRanges") or options.get("page_ranges")
    password = options.get("password") or None
    quality = int(options.get("quality") or 90)
    outputs: List[str] = []
    total = len(input_paths)
    if total == 0:
        raise ValueError("No input PDF files provided")

    zoom = dpi / 72.0
    mat = fitz.Matrix(zoom, zoom)

    for idx, src in enumerate(input_paths):
        ctx.check_cancelled()
        base_pct = (idx / total) * 100.0
        span = 100.0 / total
        stem = Path(src).stem
        doc = _open_pdf(src, password)
        try:
            page_indices = parse_page_ranges(page_ranges, len(doc))
            if mode == "long-image":
                if not page_indices:
                    continue
                effective_mat = mat
                auto_scaled_webp = False
                if fmt == "webp":
                    est_max_w = 0
                    est_total_h = 0
                    for p_idx in page_indices:
                        irect = (doc[p_idx].rect * mat).irect
                        est_max_w = max(est_max_w, max(1, irect.width))
                        est_total_h += max(1, irect.height)
                    if est_max_w > _WEBP_MAX_DIM or est_total_h > _WEBP_MAX_DIM:
                        scale_down = min(
                            _WEBP_MAX_DIM / max(1, est_max_w),
                            _WEBP_MAX_DIM / max(1, est_total_h),
                        )
                        effective_zoom = zoom * scale_down
                        effective_mat = fitz.Matrix(effective_zoom, effective_zoom)
                        auto_scaled_webp = True

                rendered: List[Image.Image] = []
                max_w = 0
                total_h = 0
                for i, p_idx in enumerate(page_indices):
                    ctx.check_cancelled()
                    pix = doc[p_idx].get_pixmap(matrix=effective_mat, alpha=False)
                    im = Image.frombytes("RGB", [pix.width, pix.height], pix.samples)
                    rendered.append(im)
                    max_w = max(max_w, im.width)
                    total_h += im.height
                    ctx.progress(
                        base_pct + span * 0.7 * ((i + 1) / max(1, len(page_indices))),
                        f"Rendering page {p_idx + 1}/{len(doc)}",
                    )

                if not rendered:
                    continue
                canvas = Image.new("RGB", (max_w, total_h), (255, 255, 255))
                y = 0
                for im in rendered:
                    x = (max_w - im.width) // 2
                    canvas.paste(im, (x, y))
                    y += im.height
                if fmt == "webp" and (canvas.width > _WEBP_MAX_DIM or canvas.height > _WEBP_MAX_DIM):
                    scale_down = min(_WEBP_MAX_DIM / canvas.width, _WEBP_MAX_DIM / canvas.height)
                    new_w = max(1, int(canvas.width * scale_down))
                    new_h = max(1, int(canvas.height * scale_down))
                    canvas = canvas.resize((new_w, new_h), Image.LANCZOS)
                    auto_scaled_webp = True
                if auto_scaled_webp:
                    ctx.progress(base_pct + span * 0.85, _WEBP_SCALE_STAGE)
                out_path = safe_output_path(output_dir, stem, f".{fmt}", suffix="_long")
                _save_pil_image(canvas, out_path, fmt, quality=quality)
                outputs.append(str(out_path))
                ctx.progress(base_pct + span, f"Saved {out_path.name}")
            else:
                for i, p_idx in enumerate(page_indices):
                    ctx.check_cancelled()
                    pix = doc[p_idx].get_pixmap(matrix=mat, alpha=False)
                    im = Image.frombytes("RGB", [pix.width, pix.height], pix.samples)
                    if fmt == "webp" and (im.width > _WEBP_MAX_DIM or im.height > _WEBP_MAX_DIM):
                        scale_down = min(_WEBP_MAX_DIM / im.width, _WEBP_MAX_DIM / im.height)
                        im = im.resize(
                            (max(1, int(im.width * scale_down)), max(1, int(im.height * scale_down))),
                            Image.LANCZOS,
                        )
                        ctx.progress(
                            base_pct + span * ((i + 0.5) / max(1, len(page_indices))),
                            _WEBP_SCALE_STAGE,
                        )
                    out_path = safe_output_path(output_dir, stem, f".{fmt}", suffix=f"_p{p_idx + 1}")
                    _save_pil_image(im, out_path, fmt, quality=quality)
                    outputs.append(str(out_path))
                    ctx.progress(
                        base_pct + span * ((i + 1) / max(1, len(page_indices))),
                        f"Saved {out_path.name}",
                    )
        finally:
            doc.close()

    return outputs
