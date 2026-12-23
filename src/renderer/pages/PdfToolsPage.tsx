import React, { useEffect, useState } from 'react'
import {
  FileText,
  FolderOpen,
  LayoutGrid,
  Lock,
  Merge,
  Minimize2,
  Scissors,
  ShieldCheck,
  Stamp,
  Trash2,
  Unlock
} from 'lucide-react'
import type { FileInfo } from '@shared/types'
import { DropZone } from '@/components/DropZone'
import { FileListBar } from '@/components/FileListBar'
import { PdfPageGrid, type OrganizedPage } from '@/components/PdfPageGrid'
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
import { PDF_EXTENSIONS, clampNumericInput, formatBytes } from '@/utils/format'

const PDF_WATERMARK_IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp', 'bmp']

const TABS: TabOption[] = [
  { id: 'pdf-merge', label: 'PDF 合并', icon: Merge },
  { id: 'pdf-split', label: 'PDF 切割', icon: Scissors },
  { id: 'pdf-organize', label: '页面整理', icon: LayoutGrid },
  { id: 'pdf-compress', label: 'PDF 压缩', icon: Minimize2 },
  { id: 'pdf-watermark', label: '水印', icon: Stamp },
  { id: 'pdf-security', label: '加密/解密', icon: ShieldCheck }
]

export const PdfToolsPage: React.FC = () => {
  const activeSubTab = useTaskStore((s) => s.activeSubTab) || 'pdf-merge'
  const setSubTab = useTaskStore((s) => s.setSubTab)
  const stagedFiles = useTaskStore((s) => s.stagedFiles)
  const consumeStagedFiles = useTaskStore((s) => s.consumeStagedFiles)
  const submitTask = useTaskStore((s) => s.submitTask)

  const tab = TABS.some((t) => t.id === activeSubTab) ? activeSubTab : 'pdf-merge'

  const [files, setFiles] = useState<FileInfo[]>([])
  const [submitting, setSubmitting] = useState(false)

  // Merge options
  const [mergeRanges, setMergeRanges] = useState<Record<string, string>>({})
  const [addBookmarks, setAddBookmarks] = useState(true)

  // Split options
  const [splitMode, setSplitMode] = useState<'ranges' | 'every-n' | 'single'>('ranges')
  const [splitRanges, setSplitRanges] = useState('1-2;3-4')
  const [splitEveryNInput, setSplitEveryNInput] = useState('1')

  // Organize state
  const [organizedPages, setOrganizedPages] = useState<OrganizedPage[]>([])
  const [organizePageCount, setOrganizePageCount] = useState<number | null>(null)

  // Compress preset
  const [compressLevel, setCompressLevel] = useState<'lossless' | 'balanced' | 'extreme'>(
    'balanced'
  )

  // Watermark options
  const [wmType, setWmType] = useState<'text' | 'image'>('text')
  const [wmText, setWmText] = useState('内部资料 · 严禁外传')
  const [wmFontSize, setWmFontSize] = useState(32)
  const [wmColor, setWmColor] = useState('#64748b')
  const [wmOpacity, setWmOpacity] = useState(0.25)
  const [wmAngle, setWmAngle] = useState(-30)
  const [wmLayout, setWmLayout] = useState<'tile' | 'center'>('tile')
  const [wmImagePath, setWmImagePath] = useState('')
  const [wmScale, setWmScale] = useState(0.35)

  // Security options
  const [secMode, setSecMode] = useState<'encrypt' | 'decrypt'>('encrypt')
  const [userPassword, setUserPassword] = useState('')
  const [ownerPassword, setOwnerPassword] = useState('')
  const [allowPrint, setAllowPrint] = useState(true)
  const [allowCopy, setAllowCopy] = useState(false)
  const [allowModify, setAllowModify] = useState(false)
  const [decryptPassword, setDecryptPassword] = useState('')

  useEffect(() => {
    if (stagedFiles.length > 0) {
      const incoming = consumeStagedFiles()
      if (incoming.length > 0) {
        setFiles(tab === 'pdf-organize' || tab === 'pdf-split' ? [incoming[0]] : incoming)
        setOrganizedPages([])
        setOrganizePageCount(null)
      }
    }
  }, [stagedFiles, consumeStagedFiles, tab])

  const handleTabChange = (next: string): void => {
    if (next !== tab) {
      setSubTab(next)
      if ((next === 'pdf-organize' || next === 'pdf-split') && files.length > 1) {
        setFiles([files[0]])
      }
      setOrganizedPages([])
      setOrganizePageCount(null)
    }
  }

  const addFiles = (incoming: FileInfo[]): void => {
    if (incoming.length === 0) return
    if (tab === 'pdf-organize' || tab === 'pdf-split') {
      setFiles([incoming[0]])
      setOrganizedPages([])
      setOrganizePageCount(null)
      return
    }
    setFiles((prev) => {
      const existing = new Set(prev.map((f) => f.path))
      return [...prev, ...incoming.filter((f) => !existing.has(f.path))]
    })
  }

  const pickOrganizeFile = async (): Promise<void> => {
    const picked = await window.api.selectFiles({
      multiple: false,
      filters: [{ name: 'PDF 文档', extensions: PDF_EXTENSIONS }]
    })
    if (picked[0]) {
      setFiles([picked[0]])
      setOrganizedPages([])
      setOrganizePageCount(null)
    }
  }

  const reorderFiles = (from: number, to: number): void => {
    setFiles((prev) => {
      const next = [...prev]
      const [moved] = next.splice(from, 1)
      next.splice(to, 0, moved)
      return next
    })
  }

  const pickWatermarkImage = async (): Promise<void> => {
    const picked = await window.api.selectFiles({
      multiple: false,
      filters: [{ name: '水印图片', extensions: PDF_WATERMARK_IMAGE_EXTENSIONS }]
    })
    if (picked[0]) setWmImagePath(picked[0].path)
  }

  const handleSubmit = async (): Promise<void> => {
    if (files.length === 0) return
    setSubmitting(true)
    try {
      const inputPaths = files.map((f) => f.path)
      if (tab === 'pdf-merge') {
        await submitTask({
          type: 'pdf-merge',
          title: `合并 ${files.length} 个 PDF`,
          inputPaths,
          options: {
            fileConfigs: files.map((f) => ({
              path: f.path,
              pageRange: mergeRanges[f.path]?.trim() || undefined
            })),
            addBookmarks
          }
        })
      } else if (tab === 'pdf-split') {
        if (splitMode === 'ranges' && splitRanges.trim().length === 0) return
        const clampedEveryN = clampNumericInput(splitEveryNInput, 1, 9999, 1)
        setSplitEveryNInput(String(clampedEveryN))
        await submitTask({
          type: 'pdf-split',
          title: files[0].name,
          inputPaths: [files[0].path],
          options:
            splitMode === 'ranges'
              ? { mode: 'ranges', ranges: splitRanges.trim() }
              : splitMode === 'every-n'
                ? { mode: 'every-n', n: clampedEveryN }
                : { mode: 'single' }
        })
      } else if (tab === 'pdf-organize') {
        if (organizedPages.length === 0) return
        await submitTask({
          type: 'pdf-organize',
          title: `整理 ${files[0].name} (${organizedPages.length} 页)`,
          inputPaths: [files[0].path],
          options: { pages: organizedPages }
        })
      } else if (tab === 'pdf-compress') {
        await submitTask({
          type: 'pdf-compress',
          title: files.length === 1 ? files[0].name : `${files[0].name} 等 ${files.length} 个文件`,
          inputPaths,
          options: { level: compressLevel }
        })
      } else if (tab === 'pdf-watermark') {
        const clampedFontSize = Math.min(72, Math.max(12, Math.round(wmFontSize)))
        await submitTask({
          type: 'pdf-watermark',
          title: files.length === 1 ? files[0].name : `${files[0].name} 等 ${files.length} 个文件`,
          inputPaths,
          options:
            wmType === 'text'
              ? {
                  watermarkType: 'text',
                  text: wmText,
                  fontSize: clampedFontSize,
                  color: wmColor,
                  opacity: wmOpacity,
                  angle: wmAngle,
                  layout: wmLayout
                }
              : {
                  watermarkType: 'image',
                  imagePath: wmImagePath,
                  opacity: wmOpacity,
                  angle: wmAngle,
                  layout: wmLayout,
                  scale: wmScale
                }
        })
      } else if (tab === 'pdf-security') {
        const batchLabel =
          files.length === 1 ? files[0].name : `${files[0].name} 等 ${files.length} 个文件`
        if (secMode === 'encrypt') {
          await submitTask({
            type: 'pdf-encrypt',
            title: `加密 ${batchLabel}`,
            inputPaths,
            options: {
              userPassword,
              ownerPassword: ownerPassword || userPassword,
              allowPrint,
              allowCopy,
              allowModify
            }
          })
        } else {
          await submitTask({
            type: 'pdf-decrypt',
            title: `解密 ${batchLabel}`,
            inputPaths,
            options: { password: decryptPassword }
          })
        }
      }
    } finally {
      setSubmitting(false)
    }
  }

  const splitRangesEmpty =
    tab === 'pdf-split' && splitMode === 'ranges' && splitRanges.trim().length === 0

  const canSubmit =
    files.length > 0 &&
    (tab === 'pdf-merge'
      ? files.length >= 2
      : tab === 'pdf-split'
        ? !splitRangesEmpty
        : tab === 'pdf-organize'
          ? organizedPages.length > 0
          : tab === 'pdf-watermark'
            ? wmType === 'text'
              ? wmText.trim().length > 0
              : Boolean(wmImagePath)
            : tab === 'pdf-security'
              ? secMode === 'encrypt'
                ? userPassword.length > 0 || ownerPassword.length > 0
                : true
              : true)

  return (
    <div className="mx-auto max-w-[1140px] pb-8">
      <PageHeader
        title="PDF 工具箱"
        subtitle="合并、切割、可视化页面整理、三档压缩、中文防盗水印与 AES-256 加密"
      />

      <SubTabs tabs={TABS} activeId={tab} onChange={handleTabChange} />

      <div className="space-y-4">
        <DropZone
          compact={files.length > 0}
          onFilesAdded={addFiles}
          acceptFilters={[{ name: 'PDF 文档', extensions: PDF_EXTENSIONS }]}
          allowedExtensions={PDF_EXTENSIONS}
          multiple={tab !== 'pdf-organize' && tab !== 'pdf-split'}
          title={
            tab === 'pdf-merge'
              ? '拖入 2 个或更多 PDF 文档进行合并'
              : tab === 'pdf-organize'
                ? '拖入要整理页面的单个 PDF 文档'
                : '拖入 PDF 文档'
          }
          hint="所有操作均在本地离线完成，不修改原文件"
        />

        {/* Merge file list with per-file range */}
        {tab === 'pdf-merge' && (
          <>
            <FileListBar
              files={files}
              onRemove={(i) => setFiles((prev) => prev.filter((_, idx) => idx !== i))}
              onClear={() => {
                setFiles([])
                setMergeRanges({})
              }}
              onReorder={reorderFiles}
              maxHeightClass="max-h-[300px]"
              renderExtra={(file) => (
                <input
                  type="text"
                  value={mergeRanges[file.path] ?? ''}
                  onChange={(e) =>
                    setMergeRanges((prev) => ({ ...prev, [file.path]: e.target.value }))
                  }
                  placeholder="页码如 1-3"
                  className="w-28 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] text-slate-700 outline-none focus:border-blue-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                />
              )}
            />
            <SectionCard title="合并选项">
              <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={addBookmarks}
                  onChange={(e) => setAddBookmarks(e.target.checked)}
                  className="h-4 w-4 rounded accent-blue-600"
                />
                自动以原文件名创建目录书签（Outline）
              </label>
            </SectionCard>
          </>
        )}

        {/* Split */}
        {tab === 'pdf-split' && (
          <>
            <FileListBar
              files={files}
              onRemove={() => setFiles([])}
              onClear={() => setFiles([])}
            />
            <SectionCard title="拆分规则">
              <div className="grid grid-cols-1 gap-3 md:grid-cols-3 mb-4">
                {[
                  { id: 'ranges', title: '按页码范围', desc: '例: 1-2;3-5 输出 2 个文件' },
                  { id: 'every-n', title: '每 N 页一份', desc: '均匀拆分为固定页数' },
                  { id: 'single', title: '逐页单页拆分', desc: '每一页保存为独立 PDF' }
                ].map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setSplitMode(m.id as 'ranges' | 'every-n' | 'single')}
                    className={`rounded-xl border p-3 text-left transition-all ${
                      splitMode === m.id
                        ? 'border-blue-500 bg-blue-50/70 dark:border-blue-400 dark:bg-blue-950/40'
                        : 'border-slate-200 hover:border-blue-300 dark:border-slate-700'
                    }`}
                  >
                    <div className="text-xs font-bold text-slate-800 dark:text-slate-100">
                      {m.title}
                    </div>
                    <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                      {m.desc}
                    </div>
                  </button>
                ))}
              </div>
              {splitMode === 'ranges' && (
                <div>
                  <label className={labelClass}>拆分范围（用分号 `;` 分隔每个输出文件）</label>
                  <input
                    type="text"
                    value={splitRanges}
                    onChange={(e) => setSplitRanges(e.target.value)}
                    placeholder="例如：1-2;3-4;5"
                    className={inputClass}
                  />
                  {splitRanges.trim().length === 0 && (
                    <p className="mt-1.5 text-[11px] text-amber-600 dark:text-amber-400">
                      请输入至少一个有效页码范围（例如：1-2;3-4）
                    </p>
                  )}
                </div>
              )}
              {splitMode === 'every-n' && (
                <div className="max-w-[200px]">
                  <label className={labelClass}>每份页数 (N)</label>
                  <input
                    type="number"
                    min={1}
                    max={9999}
                    value={splitEveryNInput}
                    onChange={(e) => setSplitEveryNInput(e.target.value)}
                    onBlur={() =>
                      setSplitEveryNInput(
                        String(clampNumericInput(splitEveryNInput, 1, 9999, 1))
                      )
                    }
                    className={inputClass}
                  />
                </div>
              )}
            </SectionCard>
          </>
        )}

        {/* Visual Page Organizer */}
        {tab === 'pdf-organize' && files[0] && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200/90 bg-white px-4 py-3 shadow-sm dark:border-slate-800 dark:bg-slate-900">
              <div className="flex min-w-0 items-center gap-3">
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-blue-600 dark:bg-blue-500/15 dark:text-blue-300">
                  <FileText className="h-4 w-4" />
                </div>
                <div className="min-w-0">
                  <div
                    className="truncate text-xs font-bold text-slate-800 dark:text-slate-100"
                    title={files[0].path}
                  >
                    {files[0].name}
                  </div>
                  <div className="mt-0.5 text-[11px] text-slate-400 dark:text-slate-500">
                    {formatBytes(files[0].sizeBytes)}
                    {organizePageCount !== null && organizePageCount > 0
                      ? ` · 共 ${organizePageCount} 页`
                      : ''}
                  </div>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  onClick={() => void pickOrganizeFile()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:border-blue-300 hover:bg-blue-50 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:border-blue-500/50 dark:hover:text-blue-300"
                >
                  <FolderOpen className="h-3.5 w-3.5" />
                  更换文件
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setFiles([])
                    setOrganizedPages([])
                    setOrganizePageCount(null)
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-500 hover:border-rose-300 hover:bg-rose-50 hover:text-rose-600 dark:border-slate-700 dark:text-slate-400 dark:hover:border-rose-500/40 dark:hover:bg-rose-950/40 dark:hover:text-rose-300"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  清空
                </button>
              </div>
            </div>

            <PdfPageGrid
              filePath={files[0].path}
              onChange={setOrganizedPages}
              onInfoLoaded={(info) =>
                setOrganizePageCount(info.isEncrypted ? null : info.pageCount)
              }
              onRequestDecrypt={() => {
                setSecMode('decrypt')
                setSubTab('pdf-security')
                setOrganizedPages([])
                setOrganizePageCount(null)
              }}
            />
          </div>
        )}

        {/* Compress */}
        {tab === 'pdf-compress' && (
          <>
            <FileListBar
              files={files}
              onRemove={(i) => setFiles((prev) => prev.filter((_, idx) => idx !== i))}
              onClear={() => setFiles([])}
            />
            <SectionCard title="选择压缩档位">
              <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                {[
                  {
                    id: 'lossless',
                    title: '无损优化',
                    badge: '画质 100%',
                    desc: '清理冗余对象与压缩流结构，完全不改变内嵌图片与矢量文字画质。',
                    ratio: '约节省 5%–20%'
                  },
                  {
                    id: 'balanced',
                    title: '均衡压缩（推荐）',
                    badge: '150 DPI / Q75',
                    desc: '保留清晰矢量文字，智能重压缩高分辨率图片，兼顾体积与观感。',
                    ratio: '约节省 40%–70%'
                  },
                  {
                    id: 'extreme',
                    title: '极限压缩',
                    badge: '100 DPI / Q52',
                    desc: '最大化缩小文件体积，适合邮件附件上传与快速移动端预览。',
                    ratio: '约节省 65%–88%'
                  }
                ].map((tier) => (
                  <button
                    key={tier.id}
                    type="button"
                    onClick={() =>
                      setCompressLevel(tier.id as 'lossless' | 'balanced' | 'extreme')
                    }
                    className={`rounded-2xl border p-4 text-left transition-all ${
                      compressLevel === tier.id
                        ? 'border-blue-500 bg-blue-50/70 ring-2 ring-blue-500/15 dark:border-blue-400 dark:bg-blue-950/40'
                        : 'border-slate-200 hover:border-blue-300 dark:border-slate-700'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[13px] font-bold text-slate-800 dark:text-slate-100">
                        {tier.title}
                      </span>
                      <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                        {tier.badge}
                      </span>
                    </div>
                    <p className="mt-2 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
                      {tier.desc}
                    </p>
                    <div className="mt-3 text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">
                      {tier.ratio}
                    </div>
                  </button>
                ))}
              </div>
            </SectionCard>
          </>
        )}

        {/* Watermark */}
        {tab === 'pdf-watermark' && (
          <>
            <FileListBar
              files={files}
              onRemove={(i) => setFiles((prev) => prev.filter((_, idx) => idx !== i))}
              onClear={() => setFiles([])}
            />
            <SectionCard title="水印设置与实时预览">
              <div className="grid grid-cols-1 gap-5 lg:grid-cols-5">
                <div className="space-y-4 lg:col-span-3">
                  <div className="flex gap-2">
                    {[
                      { id: 'text', label: '文字水印（支持中文）' },
                      { id: 'image', label: '图片水印' }
                    ].map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => setWmType(t.id as 'text' | 'image')}
                        className={`flex-1 rounded-xl border px-3 py-2 text-xs font-semibold ${
                          wmType === t.id
                            ? 'border-blue-500 bg-blue-50 text-blue-700 dark:border-blue-400 dark:bg-blue-950/40 dark:text-blue-300'
                            : 'border-slate-200 text-slate-600 dark:border-slate-700 dark:text-slate-300'
                        }`}
                      >
                        {t.label}
                      </button>
                    ))}
                  </div>

                  {wmType === 'text' ? (
                    <div className="grid grid-cols-2 gap-3">
                      <div className="col-span-2">
                        <label className={labelClass}>水印文字</label>
                        <input
                          type="text"
                          value={wmText}
                          onChange={(e) => setWmText(e.target.value)}
                          placeholder="输入中文或英文水印内容"
                          className={inputClass}
                        />
                      </div>
                      <div>
                        <label className={labelClass}>字号 ({wmFontSize}px)</label>
                        <input
                          type="range"
                          min={12}
                          max={72}
                          value={wmFontSize}
                          onChange={(e) => setWmFontSize(Number(e.target.value))}
                          className="mt-2 w-full accent-blue-600"
                        />
                      </div>
                      <div>
                        <label className={labelClass}>颜色</label>
                        <div className="flex items-center gap-2">
                          <input
                            type="color"
                            value={wmColor}
                            onChange={(e) => setWmColor(e.target.value)}
                            className="h-8 w-10 cursor-pointer rounded border border-slate-200 bg-transparent p-0.5 dark:border-slate-700"
                          />
                          <input
                            type="text"
                            value={wmColor}
                            onChange={(e) => setWmColor(e.target.value)}
                            className={inputClass}
                          />
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      <div>
                        <label className={labelClass}>选择水印图片</label>
                        <div className="flex gap-2">
                          <input
                            type="text"
                            readOnly
                            value={wmImagePath}
                            placeholder="点击右侧选择 PNG / JPG / WebP / BMP 图片"
                            className={inputClass}
                          />
                          <button
                            type="button"
                            onClick={() => void pickWatermarkImage()}
                            className="shrink-0 rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                          >
                            浏览
                          </button>
                          {wmImagePath && (
                            <button
                              type="button"
                              onClick={() => setWmImagePath('')}
                              className="shrink-0 rounded-xl border border-slate-200 px-3 py-2 text-xs font-medium text-slate-500 hover:border-rose-300 hover:bg-rose-50 hover:text-rose-600 dark:border-slate-700 dark:text-slate-400 dark:hover:border-rose-500/40 dark:hover:bg-rose-950/40 dark:hover:text-rose-300"
                            >
                              清除
                            </button>
                          )}
                        </div>
                      </div>
                      <div>
                        <label className={labelClass}>缩放比例 ({Math.round(wmScale * 100)}%)</label>
                        <input
                          type="range"
                          min={0.1}
                          max={0.9}
                          step={0.05}
                          value={wmScale}
                          onChange={(e) => setWmScale(Number(e.target.value))}
                          className="w-full accent-blue-600"
                        />
                      </div>
                    </div>
                  )}

                  <div className="grid grid-cols-3 gap-3">
                    <div>
                      <label className={labelClass}>透明度 ({Math.round(wmOpacity * 100)}%)</label>
                      <input
                        type="range"
                        min={0.05}
                        max={0.95}
                        step={0.05}
                        value={wmOpacity}
                        onChange={(e) => setWmOpacity(Number(e.target.value))}
                        className="mt-2 w-full accent-blue-600"
                      />
                    </div>
                    <div>
                      <label className={labelClass}>旋转角度 ({wmAngle}°)</label>
                      <input
                        type="range"
                        min={-90}
                        max={90}
                        step={5}
                        value={wmAngle}
                        onChange={(e) => setWmAngle(Number(e.target.value))}
                        className="mt-2 w-full accent-blue-600"
                      />
                    </div>
                    <div>
                      <label className={labelClass}>布局方式</label>
                      <select
                        value={wmLayout}
                        onChange={(e) => setWmLayout(e.target.value as 'tile' | 'center')}
                        className={inputClass}
                      >
                        <option value="tile">全页平铺</option>
                        <option value="center">单次居中</option>
                      </select>
                    </div>
                  </div>
                </div>

                {/* Live watermark preview (always rendered on white PDF paper) */}
                <div className="lg:col-span-2">
                  <div className={labelClass}>效果示意</div>
                  <div className="relative flex h-[220px] items-center justify-center overflow-hidden rounded-xl border border-slate-200 bg-white shadow-inner">
                    <div className="space-y-2.5 w-3/4 opacity-25">
                      <div className="h-2.5 w-1/2 rounded bg-slate-400" />
                      <div className="h-2 w-full rounded bg-slate-300" />
                      <div className="h-2 w-5/6 rounded bg-slate-300" />
                      <div className="h-2 w-full rounded bg-slate-300" />
                      <div className="h-2 w-2/3 rounded bg-slate-300" />
                    </div>
                    {wmType === 'text' ? (
                      wmLayout === 'tile' ? (
                        <div className="pointer-events-none absolute inset-0 grid grid-cols-2 grid-rows-3 place-items-center overflow-hidden">
                          {Array.from({ length: 6 }).map((_, i) => (
                            <span
                              key={i}
                              className="whitespace-nowrap font-bold"
                              style={{
                                color: wmColor,
                                opacity: wmOpacity,
                                fontSize: `${Math.max(10, Math.round(wmFontSize * 0.4))}px`,
                                transform: `rotate(${wmAngle}deg)`
                              }}
                            >
                              {wmText || '水印预览'}
                            </span>
                          ))}
                        </div>
                      ) : (
                        <span
                          className="pointer-events-none absolute whitespace-nowrap font-bold"
                          style={{
                            color: wmColor,
                            opacity: wmOpacity,
                            fontSize: `${Math.max(12, Math.round(wmFontSize * 0.55))}px`,
                            transform: `rotate(${wmAngle}deg)`
                          }}
                        >
                          {wmText || '水印预览'}
                        </span>
                      )
                    ) : (
                      <span
                        className="pointer-events-none absolute rounded-lg border border-dashed border-blue-400 px-3 py-1.5 text-xs font-semibold text-blue-600"
                        style={{
                          opacity: Math.max(0.25, wmOpacity),
                          transform: `rotate(${wmAngle}deg)`
                        }}
                      >
                        {wmImagePath ? wmImagePath.split(/[\\/]/).pop() : '图片水印'}
                      </span>
                    )}
                  </div>
                </div>
              </div>
            </SectionCard>
          </>
        )}

        {/* Security */}
        {tab === 'pdf-security' && (
          <>
            <FileListBar
              files={files}
              onRemove={(i) => setFiles((prev) => prev.filter((_, idx) => idx !== i))}
              onClear={() => setFiles([])}
            />
            <SectionCard title="安全操作模式">
              <div className="mb-4 flex gap-2 max-w-[360px]">
                <button
                  type="button"
                  onClick={() => setSecMode('encrypt')}
                  className={`flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold ${
                    secMode === 'encrypt'
                      ? 'border-blue-500 bg-blue-50 text-blue-700 dark:border-blue-400 dark:bg-blue-950/40 dark:text-blue-300'
                      : 'border-slate-200 text-slate-600 dark:border-slate-700 dark:text-slate-300'
                  }`}
                >
                  <Lock className="h-3.5 w-3.5" />
                  PDF 加密
                </button>
                <button
                  type="button"
                  onClick={() => setSecMode('decrypt')}
                  className={`flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold ${
                    secMode === 'decrypt'
                      ? 'border-blue-500 bg-blue-50 text-blue-700 dark:border-blue-400 dark:bg-blue-950/40 dark:text-blue-300'
                      : 'border-slate-200 text-slate-600 dark:border-slate-700 dark:text-slate-300'
                  }`}
                >
                  <Unlock className="h-3.5 w-3.5" />
                  PDF 解密
                </button>
              </div>

              {secMode === 'encrypt' ? (
                <div className="space-y-4">
                  <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                    <div>
                      <label className={labelClass}>打开密码（User Password）</label>
                      <input
                        type="password"
                        value={userPassword}
                        onChange={(e) => setUserPassword(e.target.value)}
                        placeholder="输入打开文档所需的密码"
                        className={inputClass}
                      />
                    </div>
                    <div>
                      <label className={labelClass}>权限密码（Owner Password，可选）</label>
                      <input
                        type="password"
                        value={ownerPassword}
                        onChange={(e) => setOwnerPassword(e.target.value)}
                        placeholder="留空则默认与打开密码相同"
                        className={inputClass}
                      />
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-6 text-xs text-slate-700 dark:text-slate-300">
                    <label className="inline-flex cursor-pointer items-center gap-2">
                      <input
                        type="checkbox"
                        checked={allowPrint}
                        onChange={(e) => setAllowPrint(e.target.checked)}
                        className="h-4 w-4 rounded accent-blue-600"
                      />
                      允许打印
                    </label>
                    <label className="inline-flex cursor-pointer items-center gap-2">
                      <input
                        type="checkbox"
                        checked={allowCopy}
                        onChange={(e) => setAllowCopy(e.target.checked)}
                        className="h-4 w-4 rounded accent-blue-600"
                      />
                      允许复制文字与图片
                    </label>
                    <label className="inline-flex cursor-pointer items-center gap-2">
                      <input
                        type="checkbox"
                        checked={allowModify}
                        onChange={(e) => setAllowModify(e.target.checked)}
                        className="h-4 w-4 rounded accent-blue-600"
                      />
                      允许修改内容与批注
                    </label>
                  </div>
                </div>
              ) : (
                <div className="max-w-[440px]">
                  <label className={labelClass}>文档当前密码</label>
                  <input
                    type="password"
                    value={decryptPassword}
                    onChange={(e) => setDecryptPassword(e.target.value)}
                    placeholder="留空可尝试解除仅限制打印/复制的权限锁"
                    className={inputClass}
                  />
                </div>
              )}
            </SectionCard>
          </>
        )}

        <ActionFooter
          summary={
            tab === 'pdf-merge' && files.length < 2
              ? '请至少添加 2 个 PDF 文件后再合并'
              : splitRangesEmpty && files.length > 0
                ? '请输入要拆分的页码范围'
                : tab === 'pdf-organize' && files.length > 0
                  ? `将按当前顺序输出 ${organizedPages.length} 页`
                  : files.length === 0
                    ? '请先拖入或选择 PDF 文件'
                    : `已选择 ${files.length} 个 PDF 文件`
          }
          disabled={!canSubmit}
          loading={submitting}
          onSubmit={() => void handleSubmit()}
        />
      </div>
    </div>
  )
}
