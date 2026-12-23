# OmniConvert（全能格式转换器）

一款面向 Windows 10/11 的**纯本地离线、无广告、无页数限制、无强制水印**的一体化文档、图片与音视频格式转换桌面软件。

> 前往 [Releases 页面](https://github.com/unname12138/omni-converter/releases) 直接下载 Windows 安装包或免安装便携版。

## 界面预览

| 首页工作台（浅色） | PDF 转 Word 三模式 + 自选输出路径 |
| :---: | :---: |
| ![首页工作台](docs/screenshots/home-light.png) | ![PDF 转 Word](docs/screenshots/pdf-to-word.png) |

| 音视频中心（深色 · 智能防膨胀） | 设置与本地环境诊断 |
| :---: | :---: |
| ![音视频中心](docs/screenshots/video-compress-dark.png) | ![设置与环境诊断](docs/screenshots/settings-diagnostics.png) |

## 下载使用

前往 [Latest Release](https://github.com/unname12138/omni-converter/releases/latest) 按需选择：
- **Windows 安装包（`OmniConvert-Setup-1.0.0.exe`）**：推荐日常使用，安装后自动创建桌面快捷方式，双击秒开。
- **Windows 绿色便携版（`OmniConvert-1.0.0-Portable.exe`）**：免安装单文件，适合 U 盘携带或临时使用（每次启动需短暂静默解压）。

> 提示：除「Word/Excel/PPT 转 PDF」建议本机安装免费开源的 [LibreOffice](https://www.libreoffice.org/) 外，其余 PDF 互转/编辑/压缩、图片转换压缩及音视频转码压缩均已内置引擎，开箱即用。

## 核心功能

- **PDF 转换中心**：
  - PDF → Word（支持「智能流式深度优化 / 高保真精准版面 / 纯文字精简」三种模式）
  - Word / Excel / PPT / ODT / ODS / ODP → PDF（LibreOffice Headless 默认无水印 + 可选隔离 COM 子进程）
  - PDF → Excel / PPT / TXT / 图片（单页或自动限高拼接长图）、多图合并转 PDF
- **PDF 工具箱**：合并（排序、单文件页码范围、自动书签）、切割（按范围/每 N 页/单页）、可视化缩略图页面整理（拖拽重排/旋转/删页/提取）、三档智能压缩（无损/均衡/极限）、中文/图片水印、AES-256 加密与解密
- **图片处理中心**：JPG / PNG / WebP / AVIF / BMP / TIFF / 多尺寸 ICO / GIF / SVG / HEIC（`pillow-heif` 回退）批量互转；自动纠正手机竖拍 EXIF；质量/调色板与目标体积（KB）二分压缩；缩放、旋转、水印与横纵向拼长图
- **音视频中心**：视频预设/自定义/目标体积（MB）压缩（Intel QSV / NVIDIA NVENC / AMD AMF 硬件加速自动探测 + 智能防膨胀守护）；多格式互转与两遍调色板高质量转 GIF；视频提音频与音频格式转换压缩
- **桌面体验**：类 WPS 工具箱界面（浅/深色主题）、全功能页底部一键切换输出路径、全局智能拖拽路由、分域并发任务队列与实时压缩体积对比

## 技术栈

- **桌面端与界面**：Electron 33 + React 18 + TypeScript + Tailwind CSS + Zustand
- **图片与音视频引擎**：Node.js `sharp`（libvips）+ 内嵌静态 `ffmpeg-static` / `ffprobe-static`
- **文档处理引擎**：Python 3.12 FastAPI Sidecar（`PyMuPDF`、`pdf2docx`、`pikepdf`、`pdfplumber`、`openpyxl`、`python-pptx`、`python-docx`、`Pillow`、`pillow-heif`、LibreOffice Headless）

## 开发与构建

### 1. 环境准备
- Node.js 20+
- Python 3.12+
- LibreOffice（用于无水印 Office 转 PDF，可选）

### 2. 安装依赖
```powershell
npm install

# 创建 Python 虚拟环境并安装文档引擎依赖
python -m venv python\.venv
.\python\.venv\Scripts\pip install -r python\requirements.txt
```

### 3. 开发运行与测试
```powershell
# 启动桌面开发模式
npm run dev

# 类型检查与自动化测试
npm run typecheck
npm test
.\python\.venv\Scripts\python.exe scripts\generate_fixtures.py
.\python\.venv\Scripts\pytest.exe tests\python -v
```

### 4. 构建 Windows 安装包与便携版
```powershell
# 1) 打包 Python 文档 Sidecar
powershell -ExecutionPolicy Bypass -File python\build_sidecar.ps1

# 2) 构建前端与主进程并打包 Windows NSIS 安装包 + 便携版
$env:CSC_IDENTITY_AUTO_DISCOVERY = "false"
npm run pack:win
```

输出产物位于 `dist_electron/`：
- `OmniConvert-Setup-1.0.0.exe`（NSIS 安装向导）
- `OmniConvert-1.0.0-Portable.exe`（绿色免安装便携版）
- `win-unpacked/OmniConvert.exe`（免解压目录）

## 开源协议

本项目基于 [GNU AGPL-3.0](LICENSE) 协议开源（底层文档引擎依赖 PyMuPDF 等开源组件，同时致谢 `pdf2docx`、`pikepdf`、`pdfplumber`、`sharp`、`FFmpeg`、`LibreOffice` 与 `Electron` 开源生态）。
