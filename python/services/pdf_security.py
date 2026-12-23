"""PDF security services: AES-256 encrypt & decrypt via pikepdf."""

from __future__ import annotations

from pathlib import Path
from typing import Dict, List

import pikepdf

from .common import TaskContext, safe_output_path


def pdf_encrypt(
    input_paths: List[str],
    output_dir: str,
    options: Dict,
    ctx: TaskContext,
) -> List[str]:
    if not input_paths:
        raise ValueError("No input PDF files provided for encryption")

    user_password = str(options.get("userPassword") or options.get("user_password") or "")
    owner_password = str(options.get("ownerPassword") or options.get("owner_password") or user_password)
    if not user_password and not owner_password:
        raise ValueError("At least userPassword or ownerPassword is required")

    allow_print = bool(options.get("allowPrint", options.get("allow_print", True)))
    allow_copy = bool(options.get("allowCopy", options.get("allow_copy", True)))
    allow_modify = bool(options.get("allowModify", options.get("allow_modify", False)))
    src_password = options.get("password") or None

    perms = pikepdf.Permissions(
        print_lowres=allow_print,
        print_highres=allow_print,
        extract=allow_copy,
        accessibility=True,
        modify_annotation=allow_modify,
        modify_assembly=allow_modify,
        modify_form=allow_modify,
        modify_other=allow_modify,
    )
    encryption = pikepdf.Encryption(
        user=user_password,
        owner=owner_password,
        R=6,  # AES-256
        allow=perms,
    )

    outputs: List[str] = []
    total = len(input_paths)
    for idx, src in enumerate(input_paths):
        ctx.check_cancelled()
        out_path = safe_output_path(output_dir, Path(src).stem, ".pdf", suffix="_encrypted")
        open_kwargs = {"password": src_password} if src_password else {}
        with pikepdf.open(src, **open_kwargs) as pdf:
            pdf.save(str(out_path), encryption=encryption)
        outputs.append(str(out_path))
        ctx.progress(((idx + 1) / total) * 100.0, f"Encrypted {Path(src).name}")

    return outputs


def pdf_decrypt(
    input_paths: List[str],
    output_dir: str,
    options: Dict,
    ctx: TaskContext,
) -> List[str]:
    if not input_paths:
        raise ValueError("No input PDF files provided for decryption")

    password = str(options.get("password") or "")
    outputs: List[str] = []
    total = len(input_paths)
    for idx, src in enumerate(input_paths):
        ctx.check_cancelled()
        out_path = safe_output_path(output_dir, Path(src).stem, ".pdf", suffix="_decrypted")
        try:
            with pikepdf.open(src, password=password) as pdf:
                pdf.save(str(out_path))
        except pikepdf.PasswordError as exc:
            raise ValueError(f"Incorrect password for {Path(src).name}") from exc
        outputs.append(str(out_path))
        ctx.progress(((idx + 1) / total) * 100.0, f"Decrypted {Path(src).name}")

    return outputs
