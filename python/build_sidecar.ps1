# Build OmniConvert Python document engine sidecar with PyInstaller (--onedir --noconsole)
param(
    [string]$OutputDir = "d:\Project\personal\omni-converter\resources\sidecar"
)

$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoRoot = Split-Path -Parent $ScriptDir
$VenvPython = Join-Path $ScriptDir ".venv\Scripts\python.exe"
$PyInstaller = Join-Path $ScriptDir ".venv\Scripts\pyinstaller.exe"

if (-not (Test-Path $VenvPython)) {
    throw "Python venv not found at $VenvPython"
}
if (-not (Test-Path $PyInstaller)) {
    throw "PyInstaller not found at $PyInstaller. Install requirements.txt first."
}

$WorkDir = Join-Path $ScriptDir "build"
$SpecDir = Join-Path $ScriptDir "build"
New-Item -ItemType Directory -Force -Path $OutputDir | Out-Null
New-Item -ItemType Directory -Force -Path $WorkDir | Out-Null

$Args = @(
    "--noconfirm",
    "--clean",
    "--onedir",
    "--noconsole",
    "--name", "omni-doc-engine",
    "--distpath", $OutputDir,
    "--workpath", $WorkDir,
    "--specpath", $SpecDir,
    "--paths", $ScriptDir,
    "--collect-all", "fitz",
    "--collect-all", "pymupdf",
    "--collect-all", "pdf2docx",
    "--collect-all", "pikepdf",
    "--collect-all", "pdfplumber",
    "--collect-all", "pdfminer",
    "--collect-all", "pillow_heif",
    "--collect-all", "docx",
    "--collect-all", "pptx",
    "--collect-all", "openpyxl",
    "--exclude-module", "onnxruntime",
    "--exclude-module", "pypdfium2",
    "--exclude-module", "pypdfium2_raw",
    "--exclude-module", "tkinter",
    "--exclude-module", "matplotlib",
    "--exclude-module", "scipy",
    "--exclude-module", "pandas",
    "--exclude-module", "pytest",
    "--exclude-module", "_pytest",
    "--hidden-import", "uvicorn.logging",
    "--hidden-import", "uvicorn.loops",
    "--hidden-import", "uvicorn.loops.auto",
    "--hidden-import", "uvicorn.protocols",
    "--hidden-import", "uvicorn.protocols.http",
    "--hidden-import", "uvicorn.protocols.http.auto",
    "--hidden-import", "uvicorn.protocols.websockets",
    "--hidden-import", "uvicorn.protocols.websockets.auto",
    "--hidden-import", "uvicorn.lifespan",
    "--hidden-import", "uvicorn.lifespan.on",
    "--hidden-import", "services.common",
    "--hidden-import", "services.pdf_to_office",
    "--hidden-import", "services.office_to_pdf",
    "--hidden-import", "services.pdf_manipulate",
    "--hidden-import", "services.pdf_compress",
    "--hidden-import", "services.pdf_security",
    "--hidden-import", "win32com.client",
    "--hidden-import", "pythoncom",
    (Join-Path $ScriptDir "server.py")
)

Write-Host "Building omni-doc-engine into $OutputDir ..."
& $PyInstaller @Args
if ($LASTEXITCODE -ne 0) {
    throw "PyInstaller failed with exit code $LASTEXITCODE"
}

$ExePath = Join-Path $OutputDir "omni-doc-engine\omni-doc-engine.exe"
if (-not (Test-Path $ExePath)) {
    throw "Expected sidecar executable not found at $ExePath"
}

Write-Host "Sidecar build succeeded: $ExePath"
