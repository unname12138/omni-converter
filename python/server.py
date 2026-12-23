"""OmniConvert local Python document engine HTTP sidecar.

Protocol:
  - Binds 127.0.0.1:<port> (default 0 = OS ephemeral port)
  - Immediately prints one JSON line to stdout and flushes:
      {"ready": true, "port": <port>, "pid": <pid>}
  - All routes except GET /health require X-Omni-Token header when token is set.
  - POST /tasks/run streams application/x-ndjson events.
"""

from __future__ import annotations

import argparse
import base64
import json
import os
import queue
import socket
import sys
import threading
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional

# Ensure UTF-8 safe IO (also handles PyInstaller --noconsole where streams may be None)
def _ensure_safe_streams() -> None:
    if sys.stdout is None:
        sys.stdout = open(os.devnull, "w", encoding="utf-8")
    elif hasattr(sys.stdout, "reconfigure"):
        try:
            sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass
    if sys.stderr is None:
        sys.stderr = open(os.devnull, "w", encoding="utf-8")
    elif hasattr(sys.stderr, "reconfigure"):
        try:
            sys.stderr.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass


_ensure_safe_streams()

# Ensure sibling modules resolve cleanly when launched directly or frozen
_THIS_DIR = Path(__file__).resolve().parent
if str(_THIS_DIR) not in sys.path:
    sys.path.insert(0, str(_THIS_DIR))

import fitz  # PyMuPDF
import uvicorn
from fastapi import FastAPI, Header, HTTPException, Request
from fastapi.responses import JSONResponse, StreamingResponse
from PIL import Image, ImageOps
from pydantic import BaseModel, Field

try:
    import pillow_heif  # type: ignore

    pillow_heif.register_heif_opener()
    _HEIF_AVAILABLE = True
except Exception:
    _HEIF_AVAILABLE = False

from services.common import TaskCancelledError, TaskContext, TaskRegistry, total_file_size
from services.office_to_pdf import detect_com_provider, detect_libreoffice, office_to_pdf
from services.pdf_compress import pdf_compress
from services.pdf_manipulate import images_to_pdf, pdf_merge, pdf_organize, pdf_split, pdf_watermark
from services.pdf_security import pdf_decrypt, pdf_encrypt
from services.pdf_to_office import pdf_to_excel, pdf_to_images, pdf_to_ppt, pdf_to_txt, pdf_to_word

ENGINE_VERSION = "1.0.0"

TASK_HANDLERS: Dict[str, Callable[[List[str], str, Dict, TaskContext], List[str]]] = {
    "pdf-to-word": pdf_to_word,
    "pdf-to-excel": pdf_to_excel,
    "pdf-to-ppt": pdf_to_ppt,
    "pdf-to-txt": pdf_to_txt,
    "pdf-to-images": pdf_to_images,
    "office-to-pdf": office_to_pdf,
    "images-to-pdf": images_to_pdf,
    "pdf-merge": pdf_merge,
    "pdf-split": pdf_split,
    "pdf-organize": pdf_organize,
    "pdf-compress": pdf_compress,
    "pdf-watermark": pdf_watermark,
    "pdf-encrypt": pdf_encrypt,
    "pdf-decrypt": pdf_decrypt,
}

# Request models
class PdfInfoRequest(BaseModel):
    file_path: str
    password: Optional[str] = None


class PdfThumbnailsRequest(BaseModel):
    file_path: str
    pages: Optional[List[int]] = None
    width: int = 200
    password: Optional[str] = None


class HeicToPngRequest(BaseModel):
    input_path: str
    output_path: str


class RunTaskRequest(BaseModel):
    task_id: str
    type: str
    input_paths: List[str] = Field(default_factory=list)
    output_dir: str
    options: Dict[str, Any] = Field(default_factory=dict)


def create_app(expected_token: Optional[str] = None) -> FastAPI:
    app = FastAPI(title="OmniConvert Document Engine", version=ENGINE_VERSION)
    registry = TaskRegistry()
    app.state.registry = registry
    app.state.expected_token = expected_token or ""

    def _verify_token(x_omni_token: Optional[str]) -> None:
        required = app.state.expected_token
        if required and x_omni_token != required:
            raise HTTPException(status_code=401, detail="Invalid or missing X-Omni-Token")

    @app.get("/health")
    def health() -> Dict[str, Any]:
        lo = detect_libreoffice()
        com = detect_com_provider()
        return {
            "status": "ok",
            "version": ENGINE_VERSION,
            "python": f"{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}",
            "libreoffice": lo,
            "com": com,
        }

    @app.post("/pdf/info")
    def pdf_info(
        req: PdfInfoRequest,
        x_omni_token: Optional[str] = Header(default=None, alias="X-Omni-Token"),
    ) -> Dict[str, Any]:
        _verify_token(x_omni_token)
        if not os.path.isfile(req.file_path):
            raise HTTPException(status_code=404, detail=f"File not found: {req.file_path}")
        try:
            doc = fitz.open(req.file_path)
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"Cannot open PDF: {exc}") from exc

        try:
            is_encrypted = bool(doc.is_encrypted or doc.needs_pass)
            if doc.needs_pass:
                if not req.password:
                    return {
                        "page_count": 0,
                        "is_encrypted": True,
                        "pages": [],
                    }
                if not doc.authenticate(req.password):
                    raise HTTPException(status_code=403, detail="Invalid PDF password")

            pages = []
            for idx in range(len(doc)):
                rect = doc[idx].rect
                pages.append({
                    "page_number": idx + 1,
                    "width": round(float(rect.width), 2),
                    "height": round(float(rect.height), 2),
                })
            return {
                "page_count": len(doc),
                "is_encrypted": is_encrypted,
                "pages": pages,
            }
        finally:
            doc.close()

    @app.post("/pdf/thumbnails")
    def pdf_thumbnails(
        req: PdfThumbnailsRequest,
        x_omni_token: Optional[str] = Header(default=None, alias="X-Omni-Token"),
    ) -> Dict[str, Any]:
        _verify_token(x_omni_token)
        if not os.path.isfile(req.file_path):
            raise HTTPException(status_code=404, detail=f"File not found: {req.file_path}")
        target_width = max(48, min(1024, int(req.width or 200)))
        try:
            doc = fitz.open(req.file_path)
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"Cannot open PDF: {exc}") from exc

        try:
            if doc.needs_pass:
                if not req.password or not doc.authenticate(req.password):
                    raise HTTPException(status_code=403, detail="PDF requires a valid password")

            total_pages = len(doc)
            if req.pages:
                requested = [int(p) for p in req.pages if 1 <= int(p) <= total_pages]
            else:
                requested = list(range(1, total_pages + 1))

            thumbnails = []
            for page_num in requested:
                page = doc[page_num - 1]
                pw = max(1.0, float(page.rect.width))
                scale = target_width / pw
                pix = page.get_pixmap(matrix=fitz.Matrix(scale, scale), alpha=False)
                im = Image.frombytes("RGB", [pix.width, pix.height], pix.samples)
                import io

                buf = io.BytesIO()
                im.save(buf, format="JPEG", quality=78, optimize=True)
                b64 = base64.b64encode(buf.getvalue()).decode("ascii")
                thumbnails.append({
                    "page_number": page_num,
                    "data_url": f"data:image/jpeg;base64,{b64}",
                })
            return {"thumbnails": thumbnails}
        finally:
            doc.close()

    @app.post("/image/heic-to-png")
    def heic_to_png(
        req: HeicToPngRequest,
        x_omni_token: Optional[str] = Header(default=None, alias="X-Omni-Token"),
    ) -> Dict[str, Any]:
        _verify_token(x_omni_token)
        if not os.path.isfile(req.input_path):
            raise HTTPException(status_code=404, detail=f"Input image not found: {req.input_path}")
        if not _HEIF_AVAILABLE:
            raise HTTPException(status_code=500, detail="pillow-heif is not available")
        try:
            out_path = Path(req.output_path)
            out_path.parent.mkdir(parents=True, exist_ok=True)
            with Image.open(req.input_path) as raw:
                im = ImageOps.exif_transpose(raw)
                im.save(str(out_path), format="PNG")
            return {
                "ok": True,
                "output_path": str(out_path),
                "size_bytes": os.path.getsize(out_path),
            }
        except Exception as exc:
            raise HTTPException(status_code=500, detail=f"HEIC conversion failed: {exc}") from exc

    @app.post("/tasks/cancel/{task_id}")
    def cancel_task(
        task_id: str,
        x_omni_token: Optional[str] = Header(default=None, alias="X-Omni-Token"),
    ) -> Dict[str, Any]:
        _verify_token(x_omni_token)
        cancelled = registry.cancel(task_id)
        return {"ok": True, "task_id": task_id, "cancelled": cancelled}

    @app.post("/tasks/run")
    def run_task(
        req: RunTaskRequest,
        x_omni_token: Optional[str] = Header(default=None, alias="X-Omni-Token"),
    ):
        _verify_token(x_omni_token)
        handler = TASK_HANDLERS.get(req.type)
        if handler is None:
            raise HTTPException(status_code=400, detail=f"Unsupported task type: {req.type}")

        event_q: "queue.Queue[Optional[dict]]" = queue.Queue()

        def emit(event: dict) -> None:
            event_q.put(event)

        ctx = TaskContext(req.task_id, emit)
        registry.register(ctx)

        def worker() -> None:
            try:
                ctx.progress(0, f"Starting {req.type}")
                output_paths = handler(req.input_paths, req.output_dir, req.options or {}, ctx)
                ctx.check_cancelled()
                size_bytes = total_file_size(output_paths)
                emit({"event": "progress", "progress": 100, "stage": "Completed"})
                emit({
                    "event": "done",
                    "output_paths": output_paths,
                    "output_size_bytes": size_bytes,
                })
            except TaskCancelledError:
                emit({"event": "error", "message": "Task cancelled by user", "cancelled": True})
            except Exception as exc:
                emit({"event": "error", "message": str(exc)})
            finally:
                registry.unregister(req.task_id)
                event_q.put(None)

        thread = threading.Thread(target=worker, daemon=True, name=f"omni-task-{req.task_id}")
        thread.start()

        def stream():
            while True:
                item = event_q.get()
                if item is None:
                    break
                yield (json.dumps(item, ensure_ascii=False) + "\n").encode("utf-8")

        return StreamingResponse(stream(), media_type="application/x-ndjson")

    @app.exception_handler(Exception)
    async def unhandled_exception_handler(request: Request, exc: Exception):
        return JSONResponse(status_code=500, content={"detail": str(exc)})

    return app


def _bind_loopback_socket(port: int) -> socket.socket:
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    sock.bind(("127.0.0.1", port))
    sock.listen(128)
    sock.setblocking(False)
    return sock


def main(argv: Optional[List[str]] = None) -> None:
    parser = argparse.ArgumentParser(description="OmniConvert Python Document Engine")
    parser.add_argument(
        "--port",
        type=int,
        default=int(os.environ.get("OMNI_PORT", "0")),
        help="Loopback port to bind (0 for ephemeral)",
    )
    parser.add_argument(
        "--token",
        type=str,
        default=os.environ.get("OMNI_TOKEN", ""),
        help="Shared secret token expected in X-Omni-Token header",
    )
    parser.add_argument(
        "--com-worker",
        nargs=2,
        metavar=("SRC", "DST"),
        default=None,
        help="Run isolated Office COM -> PDF conversion and exit",
    )
    parser.add_argument(
        "--pdf2docx-worker",
        nargs="+",
        metavar="ARG",
        default=None,
        help="Run isolated PDF->DOCX conversion (<src_pdf> <tmp_docx> [options_or_pages_json]) and exit",
    )
    args = parser.parse_args(argv)

    if args.com_worker is not None:
        from services.office_to_pdf import run_com_convert

        src_arg, dst_arg = args.com_worker
        try:
            run_com_convert(src_arg, dst_arg)
            sys.stdout.write(json.dumps({"ok": True}) + "\n")
            sys.stdout.flush()
            return
        except Exception as exc:
            sys.stdout.write(json.dumps({"ok": False, "error": str(exc)}) + "\n")
            sys.stdout.flush()
            sys.exit(1)

    if args.pdf2docx_worker is not None:
        if len(args.pdf2docx_worker) not in (2, 3):
            sys.stdout.write(
                json.dumps(
                    {
                        "ok": False,
                        "error": "--pdf2docx-worker requires <src_pdf> <tmp_docx> [options_or_pages_json]",
                    }
                )
                + "\n"
            )
            sys.stdout.flush()
            sys.exit(2)

        from services.pdf_to_office import run_pdf2docx_convert

        src_arg = args.pdf2docx_worker[0]
        dst_arg = args.pdf2docx_worker[1]
        third_arg = args.pdf2docx_worker[2] if len(args.pdf2docx_worker) == 3 else None
        try:
            pages_list: Optional[List[int]] = None
            mode = "flow"
            if third_arg and third_arg.lower() != "null":
                parsed_arg = json.loads(third_arg)
                if isinstance(parsed_arg, dict):
                    raw_pages = parsed_arg.get("pages")
                    pages_list = list(raw_pages) if isinstance(raw_pages, list) else None
                    mode = str(parsed_arg.get("mode") or "flow")
                elif isinstance(parsed_arg, list):
                    # Backwards-compatible legacy [pages_json] array argument
                    pages_list = parsed_arg
                else:
                    raise ValueError(f"Invalid --pdf2docx-worker options argument: {third_arg}")
            password = os.environ.get("OMNI_PDF_PASSWORD") or None
            run_pdf2docx_convert(src_arg, dst_arg, pages=pages_list, password=password, mode=mode)
            sys.stdout.write(json.dumps({"ok": True}) + "\n")
            sys.stdout.flush()
            return
        except Exception as exc:
            sys.stdout.write(json.dumps({"ok": False, "error": str(exc)}) + "\n")
            sys.stdout.flush()
            sys.exit(1)

    sock = _bind_loopback_socket(args.port)
    bound_port = sock.getsockname()[1]

    app = create_app(expected_token=args.token)
    config = uvicorn.Config(
        app=app,
        host="127.0.0.1",
        port=bound_port,
        log_level="warning",
        access_log=False,
        use_colors=False,
        log_config=None,
    )
    server = uvicorn.Server(config)

    # Notify parent process once socket is bound and server is ready to accept
    original_startup = server.startup

    async def _startup_with_ready(sockets=None):
        await original_startup(sockets=sockets)
        ready_line = json.dumps({"ready": True, "port": bound_port, "pid": os.getpid()})
        try:
            sys.stdout.write(ready_line + "\n")
            sys.stdout.flush()
        except Exception:
            pass

    server.startup = _startup_with_ready  # type: ignore[method-assign]

    try:
        import asyncio

        asyncio.run(server.serve(sockets=[sock]))
    finally:
        try:
            sock.close()
        except Exception:
            pass


if __name__ == "__main__":
    main()
