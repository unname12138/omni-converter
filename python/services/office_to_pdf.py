"""Office -> PDF conversion service (LibreOffice headless primary, isolated COM secondary)."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
from pathlib import Path
from typing import Dict, List, Optional, Tuple

from .common import TaskContext, run_process_with_cancel, safe_output_path

_LIBREOFFICE_LOCK = threading.Lock()
_SUPPORTED_EXTS = {".docx", ".doc", ".xlsx", ".xls", ".pptx", ".ppt", ".rtf", ".odt", ".ods", ".odp"}


def _read_ini_value(ini_path: Path, target_key: str) -> Optional[str]:
    """Parse a simple key=value entry from a LibreOffice .ini file without subprocesses."""
    if not ini_path.is_file():
        return None
    key_lower = target_key.lower()
    try:
        content = ini_path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return None
    for line in content.splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith(("#", ";", "[")) or "=" not in stripped:
            continue
        k, v = stripped.split("=", 1)
        if k.strip().lower() == key_lower:
            val = v.strip()
            return val or None
    return None


def _read_windows_libreoffice_version(soffice_path: str) -> Optional[str]:
    """Read LibreOffice version silently from sibling bootstrap.ini / version.ini on Windows.

    Never invoke `soffice.exe --version` on Windows because it pops up a console
    dialog ("Press Enter to continue...") and blocks waiting for input.
    """
    program_dir = Path(soffice_path).parent
    product_key = _read_ini_value(program_dir / "bootstrap.ini", "ProductKey")
    build_id = _read_ini_value(program_dir / "version.ini", "buildid")
    if product_key and build_id:
        return f"{product_key} (build {build_id[:8]})"
    if product_key:
        return product_key
    if build_id:
        return f"LibreOffice (build {build_id[:8]})"
    return None


def detect_libreoffice() -> Dict:
    """Locate LibreOffice soffice executable and retrieve its version without UI popups."""
    candidates: List[str] = []
    which_path = shutil.which("soffice") or shutil.which("soffice.exe")
    if which_path:
        candidates.append(which_path)
    candidates.extend([
        r"C:\Program Files\LibreOffice\program\soffice.exe",
        r"C:\Program Files (x86)\LibreOffice\program\soffice.exe",
        "/usr/bin/soffice",
        "/Applications/LibreOffice.app/Contents/MacOS/soffice",
    ])
    seen = set()
    for path in candidates:
        norm = os.path.normcase(os.path.abspath(path))
        if norm in seen or not os.path.isfile(path):
            continue
        seen.add(norm)
        version: Optional[str] = None
        if os.name == "nt":
            version = _read_windows_libreoffice_version(path)
        else:
            try:
                proc = subprocess.run(
                    [path, "--version"],
                    stdin=subprocess.DEVNULL,
                    capture_output=True,
                    text=True,
                    timeout=10,
                    check=False,
                )
                out = (proc.stdout or proc.stderr or "").strip()
                if out:
                    version = out.splitlines()[0].strip()
            except Exception:
                version = None
        return {"available": True, "path": path, "version": version}
    return {"available": False, "path": None, "version": None}


def _query_com_local_server(prog_id: str) -> Optional[str]:
    """Query HKCR\\<prog_id>\\CLSID -> LocalServer32 with WOW6432Node fallback."""
    import winreg  # type: ignore

    try:
        with winreg.OpenKey(winreg.HKEY_CLASSES_ROOT, rf"{prog_id}\CLSID") as key:
            clsid, _ = winreg.QueryValueEx(key, "")
    except OSError:
        return None
    if not clsid:
        return None

    for subkey in (
        rf"CLSID\{clsid}\LocalServer32",
        rf"WOW6432Node\CLSID\{clsid}\LocalServer32",
    ):
        try:
            with winreg.OpenKey(winreg.HKEY_CLASSES_ROOT, subkey) as srv_key:
                server_cmd, _ = winreg.QueryValueEx(srv_key, "")
            if server_cmd:
                return str(server_cmd)
        except OSError:
            continue
    return None


def detect_com_provider() -> Dict:
    """Inspect HKCR\\Word.Application\\CLSID -> LocalServer32 (incl. WOW6432Node) to detect MS Office vs WPS."""
    if os.name != "nt":
        return {"available": False, "provider": "none"}
    try:
        word_server = _query_com_local_server("Word.Application")
        if word_server:
            cmd_lower = word_server.lower()
            if "wps.exe" in cmd_lower or "kingsoft" in cmd_lower or "kwps" in cmd_lower:
                return {"available": True, "provider": "wps"}
            if "winword.exe" in cmd_lower or "microsoft office" in cmd_lower:
                return {"available": True, "provider": "ms-office"}
            return {"available": True, "provider": "ms-office"}

        wps_server = _query_com_local_server("KWPS.Application")
        if wps_server:
            return {"available": True, "provider": "wps"}

        # Fallback check for KWPS.Application CLSID presence
        import winreg  # type: ignore

        try:
            with winreg.OpenKey(winreg.HKEY_CLASSES_ROOT, r"KWPS.Application\CLSID"):
                return {"available": True, "provider": "wps"}
        except OSError:
            return {"available": False, "provider": "none"}
    except Exception:
        return {"available": False, "provider": "none"}


def _path_to_file_uri(path: str) -> str:
    return Path(path).resolve().as_uri()


def _convert_with_libreoffice(
    soffice_path: str,
    src_path: str,
    out_dir: str,
    ctx: TaskContext,
    timeout_seconds: float = 120.0,
) -> Path:
    """Convert a single Office file to PDF using LibreOffice headless in serialized mode."""
    src = Path(src_path).resolve()
    with _LIBREOFFICE_LOCK:
        ctx.check_cancelled()
        with tempfile.TemporaryDirectory(prefix="omni_lo_profile_") as profile_dir, tempfile.TemporaryDirectory(
            prefix="omni_lo_out_"
        ) as staging_dir:
            user_inst = _path_to_file_uri(profile_dir)
            cmd = [
                soffice_path,
                "--headless",
                "--nologo",
                "--nofirststartwizard",
                "--norestore",
                f"-env:UserInstallation={user_inst}",
                "--convert-to",
                "pdf",
                "--outdir",
                staging_dir,
                str(src),
            ]
            rc, stdout, stderr = run_process_with_cancel(cmd, ctx, timeout_seconds=timeout_seconds)
            expected_pdf = Path(staging_dir) / f"{src.stem}.pdf"
            if rc != 0 or not expected_pdf.exists():
                # Check if LibreOffice produced any PDF in staging_dir
                pdfs = list(Path(staging_dir).glob("*.pdf"))
                if pdfs and rc == 0:
                    expected_pdf = pdfs[0]
                else:
                    detail = (stderr or stdout or "").strip()
                    raise RuntimeError(
                        f"LibreOffice failed (exit {rc}) converting {src.name}: {detail or 'no output PDF'}"
                    )
            dest = safe_output_path(out_dir, src.stem, ".pdf")
            shutil.move(str(expected_pdf), str(dest))
            return dest


def run_com_convert(src: str, dst: str) -> None:
    """Convert an Office file to PDF using COM inside the current (isolated worker) process."""
    import pythoncom  # type: ignore
    import win32com.client  # type: ignore

    pythoncom.CoInitialize()
    ext = os.path.splitext(src)[1].lower()
    app = None
    doc = None
    try:
        if ext in (".docx", ".doc", ".rtf", ".odt"):
            for prog in ("Word.Application", "KWPS.Application"):
                try:
                    app = win32com.client.DispatchEx(prog)
                    break
                except Exception:
                    continue
            if app is None:
                raise RuntimeError("No Word/KWPS COM server available")
            app.Visible = False
            try:
                app.DisplayAlerts = 0
            except Exception:
                pass
            doc = app.Documents.Open(src, ReadOnly=True)
            doc.ExportAsFixedFormat(dst, 17)  # wdExportFormatPDF = 17
        elif ext in (".xlsx", ".xls", ".ods"):
            for prog in ("Excel.Application", "KET.Application"):
                try:
                    app = win32com.client.DispatchEx(prog)
                    break
                except Exception:
                    continue
            if app is None:
                raise RuntimeError("No Excel/KET COM server available")
            app.Visible = False
            try:
                app.DisplayAlerts = False
            except Exception:
                pass
            doc = app.Workbooks.Open(src, ReadOnly=True)
            doc.ExportAsFixedFormat(0, dst)  # xlTypePDF = 0
        elif ext in (".pptx", ".ppt", ".odp"):
            for prog in ("PowerPoint.Application", "KWPP.Application"):
                try:
                    app = win32com.client.DispatchEx(prog)
                    break
                except Exception:
                    continue
            if app is None:
                raise RuntimeError("No PowerPoint/KWPP COM server available")
            try:
                app.DisplayAlerts = 1  # ppAlertsNone
            except Exception:
                pass
            doc = app.Presentations.Open(src, ReadOnly=True, Untitled=False, WithWindow=False)
            doc.SaveAs(dst, 32)  # ppSaveAsPDF = 32
        else:
            raise RuntimeError(f"Unsupported extension for COM: {ext}")
    finally:
        try:
            if doc is not None:
                doc.Close(False)
        except Exception:
            pass
        try:
            if app is not None:
                app.Quit()
        except Exception:
            pass
        pythoncom.CoUninitialize()


def _convert_with_com(
    src_path: str,
    out_dir: str,
    ctx: TaskContext,
    timeout_seconds: float = 60.0,
) -> Path:
    """Convert an Office file via COM in an isolated child process (works in both dev and frozen EXE)."""
    if os.name != "nt":
        raise RuntimeError("COM automation is only available on Windows")
    src = str(Path(src_path).resolve())
    dest = safe_output_path(out_dir, Path(src_path).stem, ".pdf")
    dst = str(dest.resolve())
    if getattr(sys, "frozen", False):
        cmd = [sys.executable, "--com-worker", src, dst]
    else:
        server_py = str(Path(__file__).resolve().parent.parent / "server.py")
        cmd = [sys.executable, server_py, "--com-worker", src, dst]
    rc, stdout, stderr = run_process_with_cancel(cmd, ctx, timeout_seconds=timeout_seconds)
    if rc != 0 or not dest.exists():
        msg = (stderr or stdout or "").strip()
        try:
            parsed = json.loads((stdout or "").strip().splitlines()[-1])
            msg = parsed.get("error") or msg
        except Exception:
            pass
        raise RuntimeError(f"COM conversion failed (exit {rc}): {msg}")
    return dest


def office_to_pdf(
    input_paths: List[str],
    output_dir: str,
    options: Dict,
    ctx: TaskContext,
) -> List[str]:
    engine = (options.get("engine") or "auto").lower()
    allow_wps_fallback = bool(options.get("allowWpsFallback", False))
    if engine not in ("auto", "libreoffice", "com"):
        raise ValueError(f"Invalid office-to-pdf engine: {engine}")
    if not input_paths:
        raise ValueError("No input Office files provided")

    lo_info = detect_libreoffice()
    com_info = detect_com_provider()

    use_engine: str
    if engine == "libreoffice":
        if not lo_info["available"]:
            raise RuntimeError("LibreOffice is not installed or soffice.exe was not found.")
        use_engine = "libreoffice"
    elif engine == "com":
        if not com_info["available"]:
            raise RuntimeError("No Office/WPS COM provider detected on this machine.")
        use_engine = "com"
    else:
        # auto: LibreOffice first; never auto-trigger WPS free COM unless explicitly allowed
        if lo_info["available"]:
            use_engine = "libreoffice"
        elif com_info["available"] and com_info["provider"] == "ms-office":
            use_engine = "com"
        elif com_info["available"] and allow_wps_fallback:
            use_engine = "com"
        else:
            raise RuntimeError(
                "LibreOffice is required for automatic Office-to-PDF conversion. "
                "Please install LibreOffice (or explicitly select engine='com')."
            )

    outputs: List[str] = []
    total = len(input_paths)
    for idx, src in enumerate(input_paths):
        ctx.check_cancelled()
        ext = Path(src).suffix.lower()
        if ext not in _SUPPORTED_EXTS:
            raise ValueError(f"Unsupported Office file format: {ext}")
        base_pct = (idx / total) * 100.0
        span = 100.0 / total
        ctx.progress(base_pct + 10, f"Converting {Path(src).name} via {use_engine} ({idx + 1}/{total})")

        if use_engine == "libreoffice":
            dest = _convert_with_libreoffice(lo_info["path"], src, output_dir, ctx)
        else:
            dest = _convert_with_com(src, output_dir, ctx)

        outputs.append(str(dest))
        ctx.progress(base_pct + span, f"Completed {dest.name}")

    return outputs
