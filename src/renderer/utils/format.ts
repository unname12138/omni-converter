import type { FileInfo, TaskType } from '@shared/types'

export type RouteId =
  | 'home'
  | 'pdf-convert'
  | 'pdf-tools'
  | 'image'
  | 'media'
  | 'settings'

export const TASK_TYPE_LABELS: Record<TaskType, string> = {
  'pdf-to-word': 'PDF 转 Word',
  'pdf-to-excel': 'PDF 转 Excel',
  'pdf-to-ppt': 'PDF 转 PPT',
  'pdf-to-images': 'PDF 转图片/长图',
  'pdf-to-txt': 'PDF 转 TXT',
  'office-to-pdf': 'Office 转 PDF',
  'images-to-pdf': '图片转 PDF',
  'pdf-merge': 'PDF 合并',
  'pdf-split': 'PDF 切割',
  'pdf-organize': 'PDF 页面整理',
  'pdf-compress': 'PDF 压缩',
  'pdf-watermark': 'PDF 水印',
  'pdf-encrypt': 'PDF 加密',
  'pdf-decrypt': 'PDF 解密',
  'image-convert': '图片格式转换',
  'image-compress': '图片智能压缩',
  'image-edit': '图片编辑与拼长图',
  'video-compress': '视频压缩',
  'video-convert': '视频转格式 / GIF',
  'video-extract-audio': '提取音频',
  'audio-convert': '音频转换与压缩'
}

export function formatBytes(bytes?: number): string {
  if (bytes === undefined || bytes === null || Number.isNaN(bytes) || bytes < 0) {
    return '—'
  }
  if (bytes === 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let idx = 0
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024
    idx += 1
  }
  if (idx === 0) return `${Math.round(value)} B`
  return `${value >= 100 ? value.toFixed(0) : value >= 10 ? value.toFixed(1) : value.toFixed(2)} ${units[idx]}`
}

export function formatDuration(seconds?: number): string {
  if (seconds === undefined || seconds === null || !Number.isFinite(seconds) || seconds < 0) {
    return '—'
  }
  const total = Math.round(seconds)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const pad = (n: number): string => String(n).padStart(2, '0')
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`
}

export function formatBitrate(bps?: number): string {
  if (!bps || !Number.isFinite(bps) || bps <= 0) return '—'
  if (bps >= 1_000_000) return `${(bps / 1_000_000).toFixed(2)} Mbps`
  return `${Math.round(bps / 1000)} kbps`
}

export function formatSavings(
  inputBytes: number,
  outputBytes?: number
): { label: string; pct: number; isSmaller: boolean } | null {
  if (!inputBytes || outputBytes === undefined || outputBytes === null || outputBytes < 0) {
    return null
  }
  const diff = outputBytes - inputBytes
  const pct = (diff / inputBytes) * 100
  if (diff < 0) {
    return {
      label: `-${Math.abs(pct).toFixed(1)}%`,
      pct,
      isSmaller: true
    }
  }
  if (diff > 0) {
    return {
      label: `+${pct.toFixed(1)}%`,
      pct,
      isSmaller: false
    }
  }
  return { label: '0.0%', pct: 0, isSmaller: true }
}

export function formatRelativeTime(timestamp: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000))
  if (diffSec < 10) return '刚刚'
  if (diffSec < 60) return `${diffSec} 秒前`
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin} 分钟前`
  const diffHr = Math.floor(diffMin / 60)
  if (diffHr < 24) return `${diffHr} 小时前`
  const d = new Date(timestamp)
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

export function normalizeExt(ext: string): string {
  return ext.replace(/^\./, '').trim().toLowerCase()
}

export function clampNumericInput(
  raw: string,
  min: number,
  max: number,
  fallback: number,
  integer = true
): number {
  const trimmed = raw.trim()
  if (trimmed === '') return fallback
  const parsed = Number(trimmed)
  if (!Number.isFinite(parsed)) return fallback
  const val = integer ? Math.round(parsed) : parsed
  return Math.min(max, Math.max(min, val))
}

export const PDF_EXTENSIONS = ['pdf']
export const OFFICE_EXTENSIONS = [
  'doc',
  'docx',
  'xls',
  'xlsx',
  'ppt',
  'pptx',
  'rtf',
  'odt',
  'ods',
  'odp'
]
export const IMAGE_EXTENSIONS = [
  'png',
  'jpg',
  'jpeg',
  'webp',
  'avif',
  'bmp',
  'tif',
  'tiff',
  'ico',
  'gif',
  'svg',
  'heic',
  'heif'
]
export const VIDEO_EXTENSIONS = ['mp4', 'mkv', 'mov', 'avi', 'flv', 'webm', 'wmv', 'ts', 'm4v']
export const AUDIO_EXTENSIONS = ['mp3', 'wav', 'flac', 'aac', 'm4a', 'ogg', 'opus', 'wma']

export function isSupportedExtension(ext: string): boolean {
  const e = normalizeExt(ext)
  return (
    PDF_EXTENSIONS.includes(e) ||
    OFFICE_EXTENSIONS.includes(e) ||
    IMAGE_EXTENSIONS.includes(e) ||
    VIDEO_EXTENSIONS.includes(e) ||
    AUDIO_EXTENSIONS.includes(e)
  )
}

export interface FileRouteRecommendation {
  route: RouteId
  subTab: string
  label: string
}

export function classifyFile(ext: string): FileRouteRecommendation {
  const e = normalizeExt(ext)
  if (PDF_EXTENSIONS.includes(e)) {
    return { route: 'pdf-convert', subTab: 'pdf-to-word', label: 'PDF 转换中心' }
  }
  if (OFFICE_EXTENSIONS.includes(e)) {
    return { route: 'pdf-convert', subTab: 'office-to-pdf', label: 'Office 转 PDF' }
  }
  if (IMAGE_EXTENSIONS.includes(e)) {
    return { route: 'image', subTab: 'image-convert', label: '图片处理中心' }
  }
  if (VIDEO_EXTENSIONS.includes(e)) {
    return { route: 'media', subTab: 'video-compress', label: '视频压缩' }
  }
  if (AUDIO_EXTENSIONS.includes(e)) {
    return { route: 'media', subTab: 'audio-convert', label: '音频转换' }
  }
  return { route: 'home', subTab: '', label: '首页工作台' }
}

export function classifyFiles(exts: string[]): FileRouteRecommendation {
  if (exts.length === 0) return { route: 'home', subTab: '', label: '首页工作台' }
  const first = normalizeExt(exts[0])
  if (exts.length > 1 && exts.every((x) => PDF_EXTENSIONS.includes(normalizeExt(x)))) {
    return { route: 'pdf-tools', subTab: 'pdf-merge', label: 'PDF 合并' }
  }
  return classifyFile(first)
}

function getAllowedExtensionsForRoute(rec: FileRouteRecommendation): string[] {
  if (rec.route === 'pdf-tools') return PDF_EXTENSIONS
  if (rec.route === 'pdf-convert') {
    if (rec.subTab === 'office-to-pdf') return OFFICE_EXTENSIONS
    return PDF_EXTENSIONS
  }
  if (rec.route === 'image') return IMAGE_EXTENSIONS
  if (rec.route === 'media') {
    return rec.subTab === 'audio-convert' ? AUDIO_EXTENSIONS : VIDEO_EXTENSIONS
  }
  return []
}

export function resolveSmartDrop(files: FileInfo[]): {
  recommendation: FileRouteRecommendation
  acceptedFiles: FileInfo[]
  ignoredExtensions: string[]
} {
  const supported: FileInfo[] = []
  const ignoredSet = new Set<string>()

  for (const f of files) {
    const ext = normalizeExt(f.ext)
    if (isSupportedExtension(ext)) {
      supported.push(f)
    } else {
      ignoredSet.add(ext ? `.${ext}` : '无扩展名')
    }
  }

  if (supported.length === 0) {
    return {
      recommendation: { route: 'home', subTab: '', label: '首页工作台' },
      acceptedFiles: [],
      ignoredExtensions: Array.from(ignoredSet)
    }
  }

  const recommendation = classifyFiles(supported.map((f) => f.ext))
  const allowed = getAllowedExtensionsForRoute(recommendation)
  const acceptedFiles: FileInfo[] = []

  for (const f of supported) {
    const ext = normalizeExt(f.ext)
    if (allowed.length === 0 || allowed.includes(ext)) {
      acceptedFiles.push(f)
    } else {
      ignoredSet.add(ext ? `.${ext}` : '无扩展名')
    }
  }

  return {
    recommendation,
    acceptedFiles,
    ignoredExtensions: Array.from(ignoredSet)
  }
}
