"""Shared helpers for OmniConvert document engine services."""

from __future__ import annotations

import os
import re
import signal
import subprocess
import threading
import time
from pathlib import Path
from typing import Callable, Dict, List, Optional, Set, Tuple


class TaskCancelledError(Exception):
    """Raised when a running task is cancelled by the user."""


class TaskContext:
    """Tracks cancellation state and active child subprocesses for a task."""

    def __init__(self, task_id: str, emit: Callable[[dict], None]) -> None:
        self.task_id = task_id
        self._emit = emit
        self._cancelled = threading.Event()
        self._lock = threading.Lock()
        self._procs: List[subprocess.Popen] = []

    def is_cancelled(self) -> bool:
        return self._cancelled.is_set()

    def check_cancelled(self) -> None:
        if self._cancelled.is_set():
            raise TaskCancelledError(f"Task {self.task_id} was cancelled")

    def cancel(self) -> None:
        self._cancelled.set()
        with self._lock:
            procs = list(self._procs)
        for proc in procs:
            kill_process_tree(proc.pid)

    def register_process(self, proc: subprocess.Popen) -> None:
        with self._lock:
            self._procs.append(proc)
        if self._cancelled.is_set():
            kill_process_tree(proc.pid)

    def unregister_process(self, proc: subprocess.Popen) -> None:
        with self._lock:
            if proc in self._procs:
                self._procs.remove(proc)

    def progress(self, percent: float, stage: str) -> None:
        clamped = max(0, min(100, int(round(percent))))
        self._emit({"event": "progress", "progress": clamped, "stage": stage})


class TaskRegistry:
    """Thread-safe registry of active tasks for cooperative cancellation."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._tasks: Dict[str, TaskContext] = {}

    def register(self, ctx: TaskContext) -> None:
        with self._lock:
            self._tasks[ctx.task_id] = ctx

    def unregister(self, task_id: str) -> None:
        with self._lock:
            self._tasks.pop(task_id, None)

    def cancel(self, task_id: str) -> bool:
        with self._lock:
            ctx = self._tasks.get(task_id)
        if ctx is None:
            return False
        ctx.cancel()
        return True


def _hidden_startupinfo() -> Optional[subprocess.STARTUPINFO]:
    if os.name != "nt":
        return None
    si = subprocess.STARTUPINFO()
    si.dwFlags |= subprocess.STARTF_USESHOWWINDOW
    si.wShowWindow = subprocess.SW_HIDE
    return si


def kill_process_tree(pid: int) -> None:
    """Forcefully terminate a process and all its children."""
    if not pid or pid <= 0:
        return
    if os.name == "nt":
        try:
            subprocess.run(
                ["taskkill", "/F", "/T", "/PID", str(pid)],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                creationflags=subprocess.CREATE_NO_WINDOW,
                startupinfo=_hidden_startupinfo(),
                timeout=10,
                check=False,
            )
        except Exception:
            pass
    else:
        try:
            os.killpg(os.getpgid(pid), signal.SIGKILL)
        except Exception:
            try:
                os.kill(pid, signal.SIGKILL)
            except Exception:
                pass


def ensure_output_dir(output_dir: str) -> Path:
    path = Path(output_dir)
    path.mkdir(parents=True, exist_ok=True)
    return path


def safe_output_path(output_dir: str | Path, stem: str, ext: str, suffix: str = "") -> Path:
    """Return a non-colliding output file path inside output_dir."""
    out_dir = ensure_output_dir(str(output_dir))
    clean_ext = ext if ext.startswith(".") else f".{ext}"
    # Strip characters illegal on Windows filenames
    safe_stem = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", stem).strip(" .") or "output"
    safe_suffix = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", suffix)
    candidate = out_dir / f"{safe_stem}{safe_suffix}{clean_ext}"
    if not candidate.exists():
        return candidate
    counter = 1
    while True:
        candidate = out_dir / f"{safe_stem}{safe_suffix} ({counter}){clean_ext}"
        if not candidate.exists():
            return candidate
        counter += 1


def parse_page_ranges(range_str: Optional[str], total_pages: int) -> List[int]:
    """Parse 1-based page range string like '1-3, 5, 7-' into sorted unique 0-based indices.

    If range_str is empty/None, returns all pages [0, 1, ..., total_pages - 1].
    """
    if total_pages <= 0:
        return []
    if not range_str or not str(range_str).strip():
        return list(range(total_pages))

    indices: List[int] = []
    seen: Set[int] = set()
    parts = re.split(r"[,，;\s]+", str(range_str).strip())
    for raw in parts:
        token = raw.strip()
        if not token:
            continue
        m = re.fullmatch(r"(\d*)\s*-\s*(\d*)", token)
        if m:
            start_s, end_s = m.group(1), m.group(2)
            start = int(start_s) if start_s else 1
            end = int(end_s) if end_s else total_pages
            if start < 1:
                start = 1
            if end > total_pages:
                end = total_pages
            if start > end:
                raise ValueError(f"Invalid page range '{token}' (total pages: {total_pages})")
            for p in range(start, end + 1):
                idx = p - 1
                if idx not in seen:
                    seen.add(idx)
                    indices.append(idx)
        elif token.isdigit():
            p = int(token)
            if p < 1 or p > total_pages:
                raise ValueError(f"Page {p} out of range (1-{total_pages})")
            idx = p - 1
            if idx not in seen:
                seen.add(idx)
                indices.append(idx)
        else:
            raise ValueError(f"Unrecognized page range token: '{token}'")

    if not indices:
        raise ValueError(f"No valid pages in range '{range_str}'")
    return indices


def parse_split_groups(range_str: str, total_pages: int) -> List[List[int]]:
    """Parse split groups like '1-2;3-4' or '1-2,3-4' into list of 0-based page index lists."""
    if not range_str or not str(range_str).strip():
        raise ValueError("Split range string is required for mode 'ranges'")
    raw = str(range_str).strip()
    # Prefer semicolon as group separator; if no semicolon, treat each comma item as a group
    if ";" in raw or "；" in raw:
        groups_raw = [g.strip() for g in re.split(r"[;；]+", raw) if g.strip()]
    else:
        groups_raw = [g.strip() for g in re.split(r"[,，]+", raw) if g.strip()]

    groups: List[List[int]] = []
    for g in groups_raw:
        # Preserve order within group
        indices = parse_page_ranges(g, total_pages)
        groups.append(indices)
    if not groups:
        raise ValueError(f"No split groups parsed from '{range_str}'")
    return groups


def total_file_size(paths: List[str]) -> int:
    total = 0
    for p in paths:
        try:
            total += os.path.getsize(p)
        except OSError:
            pass
    return total


def find_chinese_font_path() -> Optional[str]:
    """Return a system font path supporting Chinese glyphs on Windows (with fallbacks)."""
    candidates = [
        r"C:\Windows\Fonts\msyh.ttc",
        r"C:\Windows\Fonts\msyhbd.ttc",
        r"C:\Windows\Fonts\simhei.ttf",
        r"C:\Windows\Fonts\simsun.ttc",
        r"C:\Windows\Fonts\Deng.ttf",
        r"C:\Windows\Fonts\arialuni.ttf",
        r"C:\Windows\Fonts\arial.ttf",
    ]
    for path in candidates:
        if os.path.isfile(path):
            return path
    return None


def hex_to_rgb(hex_color: Optional[str], default: Tuple[int, int, int] = (128, 128, 128)) -> Tuple[int, int, int]:
    if not hex_color:
        return default
    s = hex_color.strip().lstrip("#")
    if len(s) == 3:
        s = "".join(c * 2 for c in s)
    if len(s) != 6:
        return default
    try:
        return (int(s[0:2], 16), int(s[2:4], 16), int(s[4:6], 16))
    except ValueError:
        return default


def run_process_with_cancel(
    cmd: List[str],
    ctx: TaskContext,
    timeout_seconds: float = 120.0,
    cwd: Optional[str] = None,
    env: Optional[Dict[str, str]] = None,
) -> Tuple[int, str, str]:
    """Run a subprocess without shell=True, supporting cancellation and tree kill on timeout."""
    ctx.check_cancelled()
    creationflags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
    proc = subprocess.Popen(
        cmd,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        cwd=cwd,
        env=env,
        creationflags=creationflags,
        startupinfo=_hidden_startupinfo(),
        start_new_session=(os.name != "nt"),
    )
    ctx.register_process(proc)
    start = time.monotonic()
    stdout_bytes = b""
    stderr_bytes = b""
    try:
        while True:
            ctx.check_cancelled()
            elapsed = time.monotonic() - start
            remaining = timeout_seconds - elapsed
            if remaining <= 0:
                kill_process_tree(proc.pid)
                raise TimeoutError(f"Process timed out after {timeout_seconds:.0f}s")
            try:
                stdout_bytes, stderr_bytes = proc.communicate(timeout=min(0.25, remaining))
                break
            except subprocess.TimeoutExpired:
                continue
    except TaskCancelledError:
        kill_process_tree(proc.pid)
        try:
            proc.communicate(timeout=3)
        except Exception:
            pass
        raise
    finally:
        ctx.unregister_process(proc)

    stdout_text = stdout_bytes.decode("utf-8", errors="replace") if stdout_bytes else ""
    stderr_text = stderr_bytes.decode("utf-8", errors="replace") if stderr_bytes else ""
    return proc.returncode, stdout_text, stderr_text
