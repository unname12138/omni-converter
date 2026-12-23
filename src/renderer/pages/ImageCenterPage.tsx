import React, { useEffect, useState } from 'react'
import { Crop, Minimize2, RefreshCw } from 'lucide-react'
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
import { IMAGE_EXTENSIONS, clampNumericInput } from '@/utils/format'

const TABS: TabOption[] = [
  { id: 'image-convert', label: '格式互转', icon: RefreshCw },
  { id: 'image-compress', label: '智能压缩', icon: Minimize2 },
  { id: 'image-edit', label: '编辑与拼长图', icon: Crop }
]

const FORMAT_LIST = [
  { id: 'jpg', label: 'JPG' },
  { id: 'png', label: 'PNG' },
  { id: 'webp', label: 'WebP' },
  { id: 'avif', label: 'AVIF' },
  { id: 'bmp', label: 'BMP' },
  { id: 'tiff', label: 'TIFF' },
  { id: 'ico', label: 'ICO 图标' },
  { id: 'gif', label: 'GIF' }
]

const LOSSY_CONVERT_FORMATS = new Set(['jpg', 'webp', 'avif', 'tiff'])
const ICO_ALL_SIZES = [16, 32, 48, 64, 128, 256]

export const ImageCenterPage: React.FC = () => {
  const activeSubTab = useTaskStore((s) => s.activeSubTab) || 'image-convert'
  const setSubTab = useTaskStore((s) => s.setSubTab)
  const stagedFiles = useTaskStore((s) => s.stagedFiles)
  const consumeStagedFiles = useTaskStore((s) => s.consumeStagedFiles)
  const submitTask = useTaskStore((s) => s.submitTask)

  const tab = TABS.some((t) => t.id === activeSubTab) ? activeSubTab : 'image-convert'

  const [files, setFiles] = useState<FileInfo[]>([])
  const [submitting, setSubmitting] = useState(false)

  // Convert options
  const [format, setFormat] = useState('webp')
  const [quality, setQuality] = useState(88)
  const [stripMetadata, setStripMetadata] = useState(false)
  const [icoSizes, setIcoSizes] = useState<number[]>([16, 32, 48, 64, 128, 256])

  // Compress options
  const [compressMode, setCompressMode] = useState<'quality' | 'target-size'>('quality')
  const [compressQuality, setCompressQuality] = useState(75)
  const [targetSizeKBInput, setTargetSizeKBInput] = useState('300')
  const [pngPalette, setPngPalette] = useState(true)
  const [compressStripMeta, setCompressStripMeta] = useState(true)

  // Edit / Stitch options
  const [editMode, setEditMode] = useState<'transform' | 'stitch'>('transform')
  const [resizeMode, setResizeMode] = useState<'none' | 'width' | 'height' | 'max-edge' | 'percent'>('none')
  const [resizeWidthInput, setResizeWidthInput] = useState('1920')
  const [resizeHeightInput, setResizeHeightInput] = useState('1080')
  const [resizeMaxEdgeInput, setResizeMaxEdgeInput] = useState('1600')
  const [resizePercent, setResizePercent] = useState(50)
  const [rotate, setRotate] = useState<0 | 90 | 180 | 270>(0)
  const [flipH, setFlipH] = useState(false)
  const [flipV, setFlipV] = useState(false)
  const [wmText, setWmText] = useState('')
  const [wmColor, setWmColor] = useState('#ffffff')
  const [wmOpacity, setWmOpacity] = useState(0.6)
  const [wmSize, setWmSize] = useState(28)
  const [wmPosition, setWmPosition] = useState<'center' | 'bottom-right' | 'tile'>('bottom-right')
  const [wmImagePath, setWmImagePath] = useState('')
  const [stitchDirection, setStitchDirection] = useState<'vertical' | 'horizontal'>('vertical')
  const [stitchGapInput, setStitchGapInput] = useState('0')
  const [stitchAlign, setStitchAlign] = useState(true)
  const [stitchBg, setStitchBg] = useState('#ffffff')
  const [editFormat, setEditFormat] = useState<'png' | 'jpg' | 'webp'>('png')

  useEffect(() => {
    if (stagedFiles.length > 0) {
      const incoming = consumeStagedFiles()
      if (incoming.length > 0) setFiles(incoming)
    }
  }, [stagedFiles, consumeStagedFiles])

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

  const toggleIcoSize = (size: number): void => {
    setIcoSizes((prev) => {
      if (prev.includes(size)) {
        return prev.length > 1 ? prev.filter((s) => s !== size) : prev
      }
      return [...prev, size].sort((a, b) => a - b)
    })
  }

  const pickWatermarkImage = async (): Promise<void> => {
    const picked = await window.api.selectFiles({
      multiple: false,
      filters: [{ name: '水印图片', extensions: IMAGE_EXTENSIONS }]
    })
    if (picked[0]) setWmImagePath(picked[0].path)
  }

  const handleSubmit = async (): Promise<void> => {
    if (files.length === 0) return
    setSubmitting(true)
    try {
      const inputPaths = files.map((f) => f.path)
      const title =
        files.length === 1 ? files[0].name : `${files[0].name} 等 ${files.length} 张图片`

      if (tab === 'image-convert') {
        await submitTask({
          type: 'image-convert',
          title,
          inputPaths,
          options: {
            format,
            ...(LOSSY_CONVERT_FORMATS.has(format) ? { quality } : {}),
            stripMetadata,
            ...(format === 'ico' ? { icoSizes } : {})
          }
        })
      } else if (tab === 'image-compress') {
        const clampedTargetKB = clampNumericInput(targetSizeKBInput, 20, 10240, 300)
        setTargetSizeKBInput(String(clampedTargetKB))
        await submitTask({
          type: 'image-compress',
          title,
          inputPaths,
          options: {
            mode: compressMode,
            quality: compressQuality,
            targetSizeKB: clampedTargetKB,
            pngPalette,
            stripMetadata: compressStripMeta,
            keepFormat: true
          }
        })
      } else if (tab === 'image-edit') {
        if (editMode === 'transform') {
          const clampedWidth = clampNumericInput(resizeWidthInput, 1, 20000, 1920)
          const clampedHeight = clampNumericInput(resizeHeightInput, 1, 20000, 1080)
          const clampedMaxEdge = clampNumericInput(resizeMaxEdgeInput, 1, 20000, 1600)
          const clampedPercent = Math.min(200, Math.max(10, Math.round(resizePercent)))
          const clampedWmSize = Math.min(72, Math.max(12, Math.round(wmSize)))
          setResizeWidthInput(String(clampedWidth))
          setResizeHeightInput(String(clampedHeight))
          setResizeMaxEdgeInput(String(clampedMaxEdge))
          await submitTask({
            type: 'image-edit',
            title,
            inputPaths,
            options: {
              editMode: 'transform',
              resizeMode,
              width: clampedWidth,
              height: clampedHeight,
              maxEdge: clampedMaxEdge,
              percent: clampedPercent,
              rotate,
              flipH,
              flipV,
              watermarkText: wmText.trim() || undefined,
              watermarkColor: wmColor,
              watermarkOpacity: wmOpacity,
              watermarkSize: clampedWmSize,
              watermarkPosition: wmPosition,
              watermarkImagePath: wmImagePath || undefined,
              format: editFormat,
              quality: 90
            }
          })
        } else {
          const clampedGap = clampNumericInput(stitchGapInput, 0, 100, 0)
          setStitchGapInput(String(clampedGap))
          await submitTask({
            type: 'image-edit',
            title: `拼接 ${files.length} 张图片`,
            inputPaths,
            options: {
              editMode: 'stitch',
              direction: stitchDirection,
              gap: clampedGap,
              backgroundColor: stitchBg,
              alignWidth: stitchAlign,
              format: editFormat,
              quality: 90
            }
          })
        }
      }
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="mx-auto max-w-[1120px] pb-8">
      <PageHeader
        title="图片处理中心"
        subtitle="基于 Sharp 原生 C++ 引擎，支持 HEIC/SVG/BMP/ICO 批量并发转码与目标体积压缩"
        badge="高并发引擎"
      />

      <SubTabs tabs={TABS} activeId={tab} onChange={setSubTab} />

      <div className="space-y-4">
        <DropZone
          compact={files.length > 0}
          onFilesAdded={addFiles}
          acceptFilters={[{ name: '图片文件', extensions: IMAGE_EXTENSIONS }]}
          allowedExtensions={IMAGE_EXTENSIONS}
          multiple
          title="拖入单张或多张图片"
          hint="支持 JPG / PNG / WebP / AVIF / BMP / TIFF / GIF / SVG / HEIC"
        />

        <FileListBar
          files={files}
          onRemove={(i) => setFiles((prev) => prev.filter((_, idx) => idx !== i))}
          onClear={() => setFiles([])}
          onReorder={tab === 'image-edit' && editMode === 'stitch' ? reorderFiles : undefined}
        />

        {/* Format Convert */}
        {tab === 'image-convert' && (
          <SectionCard title="目标格式与编码参数">
            <div className="mb-4 flex flex-wrap gap-2">
              {FORMAT_LIST.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setFormat(f.id)}
                  className={`rounded-xl border px-3.5 py-2 text-xs font-bold transition-all ${
                    format === f.id
                      ? 'border-blue-500 bg-blue-50 text-blue-700 ring-1 ring-blue-500/20 dark:border-blue-400 dark:bg-blue-950/40 dark:text-blue-300'
                      : 'border-slate-200 text-slate-600 hover:border-blue-300 dark:border-slate-700 dark:text-slate-300'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>

            {format === 'ico' ? (
              <div>
                <label className={labelClass}>ICO 包含尺寸（多分辨率打包）</label>
                <div className="flex flex-wrap gap-2">
                  {ICO_ALL_SIZES.map((s) => (
                    <button
                      key={s}
                      type="button"
                      onClick={() => toggleIcoSize(s)}
                      className={`rounded-lg border px-3 py-1.5 text-xs font-semibold ${
                        icoSizes.includes(s)
                          ? 'border-blue-500 bg-blue-600 text-white'
                          : 'border-slate-200 text-slate-600 dark:border-slate-700 dark:text-slate-300'
                      }`}
                    >
                      {s}×{s}
                    </button>
                  ))}
                </div>
              </div>
            ) : format === 'bmp' ? (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                BMP 为无损未压缩位图格式，无需配置输出质量与元数据参数。
              </p>
            ) : (
              <div
                className={`grid grid-cols-1 gap-4 ${
                  LOSSY_CONVERT_FORMATS.has(format) ? 'md:grid-cols-2' : ''
                }`}
              >
                {LOSSY_CONVERT_FORMATS.has(format) && (
                  <div>
                    <label className={labelClass}>输出质量 ({quality}%)</label>
                    <input
                      type="range"
                      min={10}
                      max={100}
                      value={quality}
                      onChange={(e) => setQuality(Number(e.target.value))}
                      className="mt-2 w-full accent-blue-600"
                    />
                  </div>
                )}
                <div className="flex items-end pb-1.5">
                  <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300">
                    <input
                      type="checkbox"
                      checked={stripMetadata}
                      onChange={(e) => setStripMetadata(e.target.checked)}
                      className="h-4 w-4 rounded accent-blue-600"
                    />
                    移除 EXIF 拍摄信息与元数据（更省空间、保护隐私）
                  </label>
                </div>
              </div>
            )}
          </SectionCard>
        )}

        {/* Smart Compress */}
        {tab === 'image-compress' && (
          <SectionCard title="压缩策略">
            <div className="mb-4 grid grid-cols-1 gap-3 md:grid-cols-2 max-w-[540px]">
              {[
                { id: 'quality', title: '按画质压缩', desc: '手动调节压缩质量滑块' },
                { id: 'target-size', title: '指定目标体积 (KB)', desc: '自动二分查找并缩放至目标以内' }
              ].map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setCompressMode(m.id as 'quality' | 'target-size')}
                  className={`rounded-xl border p-3 text-left ${
                    compressMode === m.id
                      ? 'border-blue-500 bg-blue-50/70 dark:border-blue-400 dark:bg-blue-950/40'
                      : 'border-slate-200 dark:border-slate-700'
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

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {compressMode === 'quality' ? (
                <div>
                  <label className={labelClass}>压缩质量 ({compressQuality}%)</label>
                  <input
                    type="range"
                    min={15}
                    max={95}
                    value={compressQuality}
                    onChange={(e) => setCompressQuality(Number(e.target.value))}
                    className="mt-2 w-full accent-blue-600"
                  />
                </div>
              ) : (
                <div>
                  <label className={labelClass}>单张目标上限 (KB)</label>
                  <input
                    type="number"
                    min={20}
                    max={10240}
                    value={targetSizeKBInput}
                    onChange={(e) => setTargetSizeKBInput(e.target.value)}
                    onBlur={() =>
                      setTargetSizeKBInput(
                        String(clampNumericInput(targetSizeKBInput, 20, 10240, 300))
                      )
                    }
                    className={inputClass}
                  />
                </div>
              )}

              <div className="flex flex-col justify-end gap-2 text-xs text-slate-700 dark:text-slate-300">
                <label className="inline-flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={pngPalette}
                    onChange={(e) => setPngPalette(e.target.checked)}
                    className="h-4 w-4 rounded accent-blue-600"
                  />
                  PNG 启用调色板量化（大幅瘦身）
                </label>
                <label className="inline-flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={compressStripMeta}
                    onChange={(e) => setCompressStripMeta(e.target.checked)}
                    className="h-4 w-4 rounded accent-blue-600"
                  />
                  自动剥离 EXIF 元数据
                </label>
              </div>
            </div>
          </SectionCard>
        )}

        {/* Edit & Stitch */}
        {tab === 'image-edit' && (
          <SectionCard title="编辑模式">
            <div className="mb-4 flex gap-2 max-w-[380px]">
              <button
                type="button"
                onClick={() => setEditMode('transform')}
                className={`flex-1 rounded-xl border px-3 py-2 text-xs font-semibold ${
                  editMode === 'transform'
                    ? 'border-blue-500 bg-blue-50 text-blue-700 dark:border-blue-400 dark:bg-blue-950/40 dark:text-blue-300'
                    : 'border-slate-200 text-slate-600 dark:border-slate-700 dark:text-slate-300'
                }`}
              >
                缩放 / 旋转 / 水印
              </button>
              <button
                type="button"
                onClick={() => setEditMode('stitch')}
                className={`flex-1 rounded-xl border px-3 py-2 text-xs font-semibold ${
                  editMode === 'stitch'
                    ? 'border-blue-500 bg-blue-50 text-blue-700 dark:border-blue-400 dark:bg-blue-950/40 dark:text-blue-300'
                    : 'border-slate-200 text-slate-600 dark:border-slate-700 dark:text-slate-300'
                }`}
              >
                多图拼接长图
              </button>
            </div>

            {editMode === 'transform' ? (
              <div className="space-y-4">
                <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                  <div>
                    <label className={labelClass}>尺寸调整</label>
                    <select
                      value={resizeMode}
                      onChange={(e) =>
                        setResizeMode(
                          e.target.value as 'none' | 'width' | 'height' | 'max-edge' | 'percent'
                        )
                      }
                      className={inputClass}
                    >
                      <option value="none">保持原始尺寸</option>
                      <option value="width">指定宽度（等比）</option>
                      <option value="height">指定高度（等比）</option>
                      <option value="max-edge">限制最长边</option>
                      <option value="percent">按百分比缩放</option>
                    </select>
                  </div>
                  {resizeMode === 'width' && (
                    <div>
                      <label className={labelClass}>目标宽度 (px)</label>
                      <input
                        type="number"
                        min={1}
                        max={20000}
                        value={resizeWidthInput}
                        onChange={(e) => setResizeWidthInput(e.target.value)}
                        onBlur={() =>
                          setResizeWidthInput(
                            String(clampNumericInput(resizeWidthInput, 1, 20000, 1920))
                          )
                        }
                        className={inputClass}
                      />
                    </div>
                  )}
                  {resizeMode === 'height' && (
                    <div>
                      <label className={labelClass}>目标高度 (px)</label>
                      <input
                        type="number"
                        min={1}
                        max={20000}
                        value={resizeHeightInput}
                        onChange={(e) => setResizeHeightInput(e.target.value)}
                        onBlur={() =>
                          setResizeHeightInput(
                            String(clampNumericInput(resizeHeightInput, 1, 20000, 1080))
                          )
                        }
                        className={inputClass}
                      />
                    </div>
                  )}
                  {resizeMode === 'max-edge' && (
                    <div>
                      <label className={labelClass}>最长边像素 (px)</label>
                      <input
                        type="number"
                        min={1}
                        max={20000}
                        value={resizeMaxEdgeInput}
                        onChange={(e) => setResizeMaxEdgeInput(e.target.value)}
                        onBlur={() =>
                          setResizeMaxEdgeInput(
                            String(clampNumericInput(resizeMaxEdgeInput, 1, 20000, 1600))
                          )
                        }
                        className={inputClass}
                      />
                    </div>
                  )}
                  {resizeMode === 'percent' && (
                    <div>
                      <label className={labelClass}>缩放比例 ({resizePercent}%)</label>
                      <input
                        type="range"
                        min={10}
                        max={200}
                        value={resizePercent}
                        onChange={(e) => setResizePercent(Number(e.target.value))}
                        className="mt-2 w-full accent-blue-600"
                      />
                    </div>
                  )}
                  <div>
                    <label className={labelClass}>旋转 / 翻转</label>
                    <div className="flex gap-1.5">
                      <select
                        value={rotate}
                        onChange={(e) => setRotate(Number(e.target.value) as 0 | 90 | 180 | 270)}
                        className={inputClass}
                      >
                        <option value={0}>0°</option>
                        <option value={90}>90°</option>
                        <option value={180}>180°</option>
                        <option value={270}>270°</option>
                      </select>
                      <button
                        type="button"
                        onClick={() => setFlipH((v) => !v)}
                        className={`shrink-0 rounded-xl border px-2.5 text-[11px] font-semibold ${
                          flipH
                            ? 'border-blue-500 bg-blue-50 text-blue-700 dark:bg-blue-950/40 dark:text-blue-300'
                            : 'border-slate-200 text-slate-600 dark:border-slate-700 dark:text-slate-300'
                        }`}
                      >
                        水平
                      </button>
                      <button
                        type="button"
                        onClick={() => setFlipV((v) => !v)}
                        className={`shrink-0 rounded-xl border px-2.5 text-[11px] font-semibold ${
                          flipV
                            ? 'border-blue-500 bg-blue-50 text-blue-700 dark:bg-blue-950/40 dark:text-blue-300'
                            : 'border-slate-200 text-slate-600 dark:border-slate-700 dark:text-slate-300'
                        }`}
                      >
                        垂直
                      </button>
                    </div>
                  </div>
                </div>

                {/* Optional watermark */}
                <div className="border-t border-slate-100 pt-4 dark:border-slate-800">
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
                    <div className="md:col-span-2">
                      <label className={labelClass}>文字水印（可选，支持中文）</label>
                      <input
                        type="text"
                        value={wmText}
                        onChange={(e) => setWmText(e.target.value)}
                        placeholder="留空不添加水印"
                        className={inputClass}
                      />
                    </div>
                    <div>
                      <label className={labelClass}>位置</label>
                      <select
                        value={wmPosition}
                        onChange={(e) =>
                          setWmPosition(e.target.value as 'center' | 'bottom-right' | 'tile')
                        }
                        className={inputClass}
                      >
                        <option value="bottom-right">右下角</option>
                        <option value="center">正中央</option>
                        <option value="tile">全图平铺</option>
                      </select>
                    </div>
                    <div>
                      <label className={labelClass}>输出格式</label>
                      <select
                        value={editFormat}
                        onChange={(e) => setEditFormat(e.target.value as 'png' | 'jpg' | 'webp')}
                        className={inputClass}
                      >
                        <option value="png">PNG</option>
                        <option value="jpg">JPG</option>
                        <option value="webp">WebP</option>
                      </select>
                    </div>
                  </div>
                  <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-4">
                    <div>
                      <label className={labelClass}>字号 ({wmSize}px)</label>
                      <input
                        type="range"
                        min={12}
                        max={72}
                        value={wmSize}
                        onChange={(e) => setWmSize(Number(e.target.value))}
                        className="mt-2 w-full accent-blue-600"
                      />
                    </div>
                    <div>
                      <label className={labelClass}>透明度 ({Math.round(wmOpacity * 100)}%)</label>
                      <input
                        type="range"
                        min={0.1}
                        max={1}
                        step={0.05}
                        value={wmOpacity}
                        onChange={(e) => setWmOpacity(Number(e.target.value))}
                        className="mt-2 w-full accent-blue-600"
                      />
                    </div>
                    <div>
                      <label className={labelClass}>文字颜色</label>
                      <input
                        type="color"
                        value={wmColor}
                        onChange={(e) => setWmColor(e.target.value)}
                        className="h-8 w-full cursor-pointer rounded-lg border border-slate-200 bg-transparent p-0.5 dark:border-slate-700"
                      />
                    </div>
                    <div>
                      <label className={labelClass}>图片水印（可选）</label>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => void pickWatermarkImage()}
                          title={wmImagePath || '选择 Logo 图片'}
                          className="min-w-0 flex-1 truncate rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
                        >
                          {wmImagePath ? wmImagePath.split(/[\\/]/).pop() : '选择 Logo 图片'}
                        </button>
                        {wmImagePath && (
                          <button
                            type="button"
                            onClick={() => setWmImagePath('')}
                            className="shrink-0 rounded-xl border border-slate-200 px-2.5 py-2 text-xs font-medium text-slate-500 hover:border-rose-300 hover:bg-rose-50 hover:text-rose-600 dark:border-slate-700 dark:text-slate-400 dark:hover:border-rose-500/40 dark:hover:bg-rose-950/40 dark:hover:text-rose-300"
                          >
                            清除
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-4">
                <div>
                  <label className={labelClass}>拼接方向</label>
                  <select
                    value={stitchDirection}
                    onChange={(e) =>
                      setStitchDirection(e.target.value as 'vertical' | 'horizontal')
                    }
                    className={inputClass}
                  >
                    <option value="vertical">纵向长图</option>
                    <option value="horizontal">横向拼接</option>
                  </select>
                </div>
                <div>
                  <label className={labelClass}>
                    间距 ({clampNumericInput(stitchGapInput, 0, 100, 0)}px)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    value={stitchGapInput}
                    onChange={(e) => setStitchGapInput(e.target.value)}
                    onBlur={() =>
                      setStitchGapInput(String(clampNumericInput(stitchGapInput, 0, 100, 0)))
                    }
                    className={inputClass}
                  />
                </div>
                <div>
                  <label className={labelClass}>背景色 & 格式</label>
                  <div className="flex gap-2">
                    <input
                      type="color"
                      value={stitchBg}
                      onChange={(e) => setStitchBg(e.target.value)}
                      className="h-8 w-10 shrink-0 cursor-pointer rounded-lg border border-slate-200 bg-transparent p-0.5 dark:border-slate-700"
                    />
                    <select
                      value={editFormat}
                      onChange={(e) => setEditFormat(e.target.value as 'png' | 'jpg' | 'webp')}
                      className={inputClass}
                    >
                      <option value="png">PNG</option>
                      <option value="jpg">JPG</option>
                      <option value="webp">WebP</option>
                    </select>
                  </div>
                </div>
                <div className="flex items-end pb-1.5">
                  <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300">
                    <input
                      type="checkbox"
                      checked={stitchAlign}
                      onChange={(e) => setStitchAlign(e.target.checked)}
                      className="h-4 w-4 rounded accent-blue-600"
                    />
                    自动等比对齐宽/高度
                  </label>
                </div>
              </div>
            )}
          </SectionCard>
        )}

        <ActionFooter
          summary={
            tab === 'image-edit' && editMode === 'stitch' && files.length < 2
              ? '拼接长图至少需要 2 张图片'
              : files.length === 0
                ? '请先拖入或选择图片'
                : `已就绪 ${files.length} 张图片`
          }
          disabled={
            files.length === 0 || (tab === 'image-edit' && editMode === 'stitch' && files.length < 2)
          }
          loading={submitting}
          onSubmit={() => void handleSubmit()}
        />
      </div>
    </div>
  )
}
