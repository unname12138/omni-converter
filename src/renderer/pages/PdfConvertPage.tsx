import React, { useEffect, useState } from 'react'
import {
  AlertTriangle,
  AlignLeft,
  FileImage,
  FileSpreadsheet,
  FileText,
  FileType2,
  Images,
  Info,
  Layers,
  Presentation,
  Sparkles,
  Type
} from 'lucide-react'
import type { FileInfo } from '@shared/types'
import { DropZone } from '@/components/DropZone'
import { FileListBar } from '@/components/FileListBar'
import {
  ActionFooter,
  PageHeader,
  SectionCard,
  SubTabs,
  inputClass,
  labelClass,
  type TabOption
} from '@/components/OptionControls'
import { useTaskStore } from '@/stores/useTaskStore'
import { OFFICE_EXTENSIONS, PDF_EXTENSIONS } from '@/utils/format'

const IMAGES_TO_PDF_EXTENSIONS = [
  'png',
  'jpg',
  'jpeg',
  'webp',
  'bmp',
  'tiff',
  'tif',
  'gif',
  'heic',
  'heif'
]

type WordConvertMode = 'flow' | 'layout' | 'clean-text'

const WORD_MODE_OPTIONS: {
  id: WordConvertMode
  title: string
  desc: string
  icon: React.ComponentType<{ className?: string }>
}[] = [
  {
    id: 'flow',
    title: '智能流式（推荐）',
    desc: '深度字体映射与段落优化，兼顾排版还原与便捷编辑，适合常规文档、合同与报告',
    icon: Sparkles
  },
  {
    id: 'layout',
    title: '高保真版面（论文/复杂排版）',
    desc: '1:1 精准定位还原图表、公式与双栏版面，文字可点选编辑，彻底告别排版错乱',
    icon: Layers
  },
  {
    id: 'clean-text',
    title: '纯文字精简',
    desc: '去除浮框与复杂版式，提取干净段落与原生表格，适合大幅二次重排',
    icon: AlignLeft
  }
]

const TABS: TabOption[] = [
  { id: 'pdf-to-word', label: 'PDF 转 Word', icon: FileText },
  { id: 'office-to-pdf', label: 'Office 转 PDF', icon: FileType2 },
  { id: 'pdf-to-excel', label: 'PDF 转 Excel', icon: FileSpreadsheet },
  { id: 'pdf-to-ppt', label: 'PDF 转 PPT', icon: Presentation },
  { id: 'pdf-to-images', label: 'PDF 转图片/长图', icon: FileImage },
  { id: 'images-to-pdf', label: '图片转 PDF', icon: Images },
  { id: 'pdf-to-txt', label: 'PDF 转 TXT', icon: Type }
]

export const PdfConvertPage: React.FC = () => {
  const activeSubTab = useTaskStore((s) => s.activeSubTab) || 'pdf-to-word'
  const setSubTab = useTaskStore((s) => s.setSubTab)
  const consumeStagedFiles = useTaskStore((s) => s.consumeStagedFiles)
  const stagedFiles = useTaskStore((s) => s.stagedFiles)
  const submitTask = useTaskStore((s) => s.submitTask)
  const settings = useTaskStore((s) => s.settings)
  const envStatus = useTaskStore((s) => s.envStatus)

  const tab = TABS.some((t) => t.id === activeSubTab) ? activeSubTab : 'pdf-to-word'

  const [files, setFiles] = useState<FileInfo[]>([])
  const [submitting, setSubmitting] = useState(false)

  // Shared / per-tab options
  const [wordMode, setWordMode] = useState<WordConvertMode>('flow')
  const [pageRanges, setPageRanges] = useState('')
  const [sheetMode, setSheetMode] = useState<'single' | 'per-page'>('per-page')
  const [pptDpi, setPptDpi] = useState(150)
  const [imgFormat, setImgFormat] = useState<'png' | 'jpg' | 'webp'>('png')
  const [imgDpi, setImgDpi] = useState(150)
  const [imgMode, setImgMode] = useState<'pages' | 'long-image'>('pages')
  const [includePageHeaders, setIncludePageHeaders] = useState(true)
  const [officeEngine, setOfficeEngine] = useState<'auto' | 'libreoffice' | 'com'>(
    settings?.officeEngine ?? 'auto'
  )
  const [pageSize, setPageSize] = useState<'a4' | 'original' | 'letter'>('a4')
  const [orientation, setOrientation] = useState<'auto' | 'portrait' | 'landscape'>('auto')
  const [marginMm, setMarginMm] = useState(8)

  useEffect(() => {
    if (settings?.officeEngine) {
      setOfficeEngine(settings.officeEngine)
    }
  }, [settings?.officeEngine])

  useEffect(() => {
    if (stagedFiles.length > 0) {
      const incoming = consumeStagedFiles()
      if (incoming.length > 0) {
        setFiles(incoming)
      }
    }
  }, [stagedFiles, consumeStagedFiles])

  const handleTabChange = (next: string): void => {
    if (next !== tab) {
      setSubTab(next)
      setFiles([])
    }
  }

  const addFiles = (incoming: FileInfo[]): void => {
    setFiles((prev) => {
      const existing = new Set(prev.map((f) => f.path))
      return [...prev, ...incoming.filter((f) => !existing.has(f.path))]
    })
  }

  const reorderFiles = (from: number, to: number): void => {
    setFiles((prev) => {
      const next = [...prev]
      const [moved] = next.splice(from, 1)
      next.splice(to, 0, moved)
      return next
    })
  }

  const acceptConfig =
    tab === 'office-to-pdf'
      ? {
          filters: [{ name: 'Office 文档', extensions: OFFICE_EXTENSIONS }],
          allowed: OFFICE_EXTENSIONS,
          hint: '支持 .docx / .doc / .xlsx / .xls / .pptx / .ppt / .rtf / .odt / .ods / .odp'
        }
      : tab === 'images-to-pdf'
        ? {
            filters: [{ name: '图片文件', extensions: IMAGES_TO_PDF_EXTENSIONS }],
            allowed: IMAGES_TO_PDF_EXTENSIONS,
            hint: '支持 PNG / JPG / WebP / BMP / TIFF / GIF / HEIC，添加后可拖拽排序'
          }
        : {
            filters: [{ name: 'PDF 文档', extensions: PDF_EXTENSIONS }],
            allowed: PDF_EXTENSIONS,
            hint: '支持单个或批量拖入 PDF 文档'
          }

  const handleSubmit = async (): Promise<void> => {
    if (files.length === 0) return
    setSubmitting(true)
    try {
      const inputPaths = files.map((f) => f.path)
      const rangeOpt = pageRanges.trim() ? { pageRanges: pageRanges.trim() } : {}
      const title =
        files.length === 1 ? files[0].name : `${files[0].name} 等 ${files.length} 个文件`

      if (tab === 'pdf-to-word') {
        await submitTask({
          type: 'pdf-to-word',
          title,
          inputPaths,
          options: { mode: wordMode, ...rangeOpt }
        })
      } else if (tab === 'office-to-pdf') {
        await submitTask({
          type: 'office-to-pdf',
          title,
          inputPaths,
          options: { engine: officeEngine }
        })
      } else if (tab === 'pdf-to-excel') {
        await submitTask({
          type: 'pdf-to-excel',
          title,
          inputPaths,
          options: { sheetMode, ...rangeOpt }
        })
      } else if (tab === 'pdf-to-ppt') {
        await submitTask({
          type: 'pdf-to-ppt',
          title,
          inputPaths,
          options: { dpi: pptDpi, ...rangeOpt }
        })
      } else if (tab === 'pdf-to-images') {
        await submitTask({
          type: 'pdf-to-images',
          title,
          inputPaths,
          options: { format: imgFormat, dpi: imgDpi, mode: imgMode, ...rangeOpt }
        })
      } else if (tab === 'images-to-pdf') {
        const clampedMargin = Math.min(25, Math.max(0, Math.round(marginMm)))
        await submitTask({
          type: 'images-to-pdf',
          title: `合并 ${files.length} 张图片为 PDF`,
          inputPaths,
          options: {
            pageSize,
            orientation: pageSize === 'original' ? 'auto' : orientation,
            marginMm: clampedMargin
          }
        })
      } else if (tab === 'pdf-to-txt') {
        await submitTask({
          type: 'pdf-to-txt',
          title,
          inputPaths,
          options: { includePageHeaders, ...rangeOpt }
        })
      }
    } finally {
      setSubmitting(false)
    }
  }

  const isWpsCom = envStatus?.officeCom.provider === 'wps'

  return (
    <div className="mx-auto max-w-[1120px] pb-8">
      <PageHeader
        title="PDF 转换中心"
        subtitle="高精度离线互转，保留排版、表格与中文字符"
        badge="Python 文档引擎"
      />

      <SubTabs tabs={TABS} activeId={tab} onChange={handleTabChange} />

      <div className="space-y-4">
        <DropZone
          compact={files.length > 0}
          onFilesAdded={addFiles}
          acceptFilters={acceptConfig.filters}
          allowedExtensions={acceptConfig.allowed}
          multiple
          title={
            tab === 'office-to-pdf'
              ? '拖入 Office 文档（Word / Excel / PPT）'
              : tab === 'images-to-pdf'
                ? '拖入要合成 PDF 的图片'
                : '拖入 PDF 文档'
          }
          hint={acceptConfig.hint}
        />

        <FileListBar
          files={files}
          onRemove={(i) => setFiles((prev) => prev.filter((_, idx) => idx !== i))}
          onClear={() => setFiles([])}
          onReorder={tab === 'images-to-pdf' ? reorderFiles : undefined}
        />

        {/* Tab-specific options */}
        <SectionCard title="转换参数">
          {tab === 'pdf-to-word' && (
            <div className="space-y-4">
              <div>
                <label className={labelClass}>转换模式</label>
                <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                  {WORD_MODE_OPTIONS.map((opt) => {
                    const Icon = opt.icon
                    const active = wordMode === opt.id
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setWordMode(opt.id)}
                        className={`rounded-xl border p-3.5 text-left transition-all ${
                          active
                            ? 'border-blue-500 bg-blue-50/70 ring-1 ring-blue-500/20 dark:border-blue-400 dark:bg-blue-950/40'
                            : 'border-slate-200 hover:border-blue-300 dark:border-slate-700 dark:hover:border-slate-600'
                        }`}
                      >
                        <div className="flex items-center gap-2">
                          <Icon
                            className={`h-3.5 w-3.5 shrink-0 ${
                              active
                                ? 'text-blue-600 dark:text-blue-400'
                                : 'text-slate-400 dark:text-slate-500'
                            }`}
                          />
                          <span className="text-xs font-bold text-slate-800 dark:text-slate-100">
                            {opt.title}
                          </span>
                        </div>
                        <p className="mt-1.5 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
                          {opt.desc}
                        </p>
                      </button>
                    )
                  })}
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-blue-200/80 bg-blue-50/60 px-3.5 py-2 text-[11px] text-blue-800 dark:border-blue-500/25 dark:bg-blue-950/30 dark:text-blue-300">
                <span className="flex items-start gap-2">
                  <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-blue-600 dark:text-blue-400" />
                  <span>
                    若学术论文（如 arXiv/双栏含公式）在流式模式下出现错位，请切换「高保真版面」模式。
                  </span>
                </span>
                {wordMode !== 'layout' && (
                  <button
                    type="button"
                    onClick={() => setWordMode('layout')}
                    className="shrink-0 rounded-lg border border-blue-300/80 bg-white/80 px-2.5 py-0.5 text-[11px] font-semibold text-blue-700 transition-colors hover:bg-blue-100/70 dark:border-blue-400/30 dark:bg-blue-900/40 dark:text-blue-200 dark:hover:bg-blue-900/70"
                  >
                    切换高保真版面
                  </button>
                )}
              </div>

              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div>
                  <label className={labelClass}>页码范围（可选）</label>
                  <input
                    type="text"
                    value={pageRanges}
                    onChange={(e) => setPageRanges(e.target.value)}
                    placeholder="留空转换全部，如 1-3, 5"
                    className={inputClass}
                  />
                </div>
                <div className="flex items-end pb-1 text-[11px] text-slate-500 dark:text-slate-400">
                  自动映射中英文与学术字体，批量文件将自动并发输出为 .docx，全程离线不上传云端。
                </div>
              </div>
            </div>
          )}

          {tab === 'office-to-pdf' && (
            <div className="space-y-3">
              <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                {[
                  { id: 'auto', title: '自动优选（推荐）', desc: '优先 LibreOffice 静默无弹窗渲染' },
                  { id: 'libreoffice', title: '强制 LibreOffice', desc: '跨平台可靠，适合批量无头转换' },
                  { id: 'com', title: 'Office / WPS COM', desc: '原生接口，适合复杂排版文档' }
                ].map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setOfficeEngine(opt.id as 'auto' | 'libreoffice' | 'com')}
                    className={`rounded-xl border p-3 text-left transition-all ${
                      officeEngine === opt.id
                        ? 'border-blue-500 bg-blue-50/70 ring-1 ring-blue-500/20 dark:border-blue-400 dark:bg-blue-950/40'
                        : 'border-slate-200 hover:border-blue-300 dark:border-slate-700 dark:hover:border-slate-600'
                    }`}
                  >
                    <div className="text-xs font-bold text-slate-800 dark:text-slate-100">
                      {opt.title}
                    </div>
                    <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                      {opt.desc}
                    </div>
                  </button>
                ))}
              </div>
              {officeEngine === 'com' && isWpsCom && (
                <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-[11px] text-amber-800 dark:border-amber-500/30 dark:bg-amber-950/30 dark:text-amber-300">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>
                    检测到当前系统 COM 组件由 WPS Office 接管：WPS 免费版导出 PDF 可能弹出会员提示窗口。若转换超时，建议切换为「自动优选」或「强制 LibreOffice」。
                  </span>
                </div>
              )}
            </div>
          )}

          {tab === 'pdf-to-excel' && (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div>
                <label className={labelClass}>工作表模式</label>
                <div className="flex gap-2">
                  {[
                    { id: 'per-page', label: '每页一个 Sheet' },
                    { id: 'single', label: '合并到单个 Sheet' }
                  ].map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setSheetMode(m.id as 'single' | 'per-page')}
                      className={`flex-1 rounded-xl border px-3 py-2 text-xs font-semibold transition-colors ${
                        sheetMode === m.id
                          ? 'border-blue-500 bg-blue-50 text-blue-700 dark:border-blue-400 dark:bg-blue-950/40 dark:text-blue-300'
                          : 'border-slate-200 text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <label className={labelClass}>页码范围（可选）</label>
                <input
                  type="text"
                  value={pageRanges}
                  onChange={(e) => setPageRanges(e.target.value)}
                  placeholder="留空转换全部，如 1-3, 5"
                  className={inputClass}
                />
              </div>
            </div>
          )}

          {tab === 'pdf-to-ppt' && (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div>
                <label className={labelClass}>渲染清晰度 (DPI)</label>
                <div className="flex gap-2">
                  {[120, 150, 200, 300].map((d) => (
                    <button
                      key={d}
                      type="button"
                      onClick={() => setPptDpi(d)}
                      className={`flex-1 rounded-xl border px-3 py-2 text-xs font-semibold transition-colors ${
                        pptDpi === d
                          ? 'border-blue-500 bg-blue-50 text-blue-700 dark:border-blue-400 dark:bg-blue-950/40 dark:text-blue-300'
                          : 'border-slate-200 text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800'
                      }`}
                    >
                      {d}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <label className={labelClass}>页码范围（可选）</label>
                <input
                  type="text"
                  value={pageRanges}
                  onChange={(e) => setPageRanges(e.target.value)}
                  placeholder="留空转换全部，如 1-5"
                  className={inputClass}
                />
              </div>
            </div>
          )}

          {tab === 'pdf-to-images' && (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-4">
              <div>
                <label className={labelClass}>输出格式</label>
                <select
                  value={imgFormat}
                  onChange={(e) => setImgFormat(e.target.value as 'png' | 'jpg' | 'webp')}
                  className={inputClass}
                >
                  <option value="png">PNG（无损清晰）</option>
                  <option value="jpg">JPG（体积更小）</option>
                  <option value="webp">WebP（现代高压缩）</option>
                </select>
              </div>
              <div>
                <label className={labelClass}>清晰度 (DPI)</label>
                <select
                  value={imgDpi}
                  onChange={(e) => setImgDpi(Number(e.target.value))}
                  className={inputClass}
                >
                  <option value={72}>72 DPI（屏幕预览）</option>
                  <option value={150}>150 DPI（均衡推荐）</option>
                  <option value={300}>300 DPI（高清印刷）</option>
                </select>
              </div>
              <div>
                <label className={labelClass}>导出模式</label>
                <select
                  value={imgMode}
                  onChange={(e) => setImgMode(e.target.value as 'pages' | 'long-image')}
                  className={inputClass}
                >
                  <option value="pages">逐页输出多张图片</option>
                  <option value="long-image">拼接为一张长图</option>
                </select>
              </div>
              <div>
                <label className={labelClass}>页码范围（可选）</label>
                <input
                  type="text"
                  value={pageRanges}
                  onChange={(e) => setPageRanges(e.target.value)}
                  placeholder="全部页面"
                  className={inputClass}
                />
              </div>
            </div>
          )}

          {tab === 'images-to-pdf' && (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              <div>
                <label className={labelClass}>纸张尺寸</label>
                <select
                  value={pageSize}
                  onChange={(e) => setPageSize(e.target.value as 'a4' | 'original' | 'letter')}
                  className={inputClass}
                >
                  <option value="a4">A4 标准纸张</option>
                  <option value="original">适应图片原始尺寸</option>
                  <option value="letter">Letter 美标信纸</option>
                </select>
              </div>
              <div>
                <label className={labelClass}>页面方向</label>
                <select
                  value={pageSize === 'original' ? 'auto' : orientation}
                  disabled={pageSize === 'original'}
                  onChange={(e) =>
                    setOrientation(e.target.value as 'auto' | 'portrait' | 'landscape')
                  }
                  className={`${inputClass} disabled:cursor-not-allowed disabled:opacity-50`}
                >
                  <option value="auto">自动适配图片方向</option>
                  <option value="portrait">纵向（Portrait）</option>
                  <option value="landscape">横向（Landscape）</option>
                </select>
                {pageSize === 'original' && (
                  <p className="mt-1 text-[11px] text-slate-400 dark:text-slate-500">
                    按原图尺寸时自动保持每张图片原有方向
                  </p>
                )}
              </div>
              <div>
                <label className={labelClass}>页边距 ({marginMm} mm)</label>
                <input
                  type="range"
                  min={0}
                  max={25}
                  step={1}
                  value={marginMm}
                  onChange={(e) => setMarginMm(Number(e.target.value))}
                  className="mt-2.5 w-full accent-blue-600"
                />
              </div>
            </div>
          )}

          {tab === 'pdf-to-txt' && (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div>
                <label className={labelClass}>页码范围（可选）</label>
                <input
                  type="text"
                  value={pageRanges}
                  onChange={(e) => setPageRanges(e.target.value)}
                  placeholder="留空提取全部页面"
                  className={inputClass}
                />
              </div>
              <div className="flex items-end pb-1.5">
                <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300">
                  <input
                    type="checkbox"
                    checked={includePageHeaders}
                    onChange={(e) => setIncludePageHeaders(e.target.checked)}
                    className="h-4 w-4 rounded accent-blue-600"
                  />
                  每页前插入页码分隔标记（如 `--- 第 1 页 ---`）
                </label>
              </div>
            </div>
          )}
        </SectionCard>

        <ActionFooter
          summary={
            files.length === 0
              ? '请先拖入或选择待转换文件'
              : tab === 'pdf-to-word'
                ? `已就绪 ${files.length} 个文件 · 当前模式：${
                    WORD_MODE_OPTIONS.find((m) => m.id === wordMode)?.title ?? '智能流式（推荐）'
                  }`
                : `已就绪 ${files.length} 个文件 · 队列将自动并发输出`
          }
          disabled={files.length === 0}
          loading={submitting}
          onSubmit={() => void handleSubmit()}
        />
      </div>
    </div>
  )
}
