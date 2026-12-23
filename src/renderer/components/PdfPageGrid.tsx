import React, { useEffect, useState } from 'react'
import {
  CheckSquare,
  GripVertical,
  Loader2,
  Lock,
  RotateCcw,
  RotateCw,
  Square,
  Trash2,
  Undo2,
  Unlock
} from 'lucide-react'

export interface OrganizedPage {
  pageNumber: number
  rotation: 0 | 90 | 180 | 270
}

interface InternalPage extends OrganizedPage {
  deleted: boolean
  selected: boolean
  width: number
  height: number
}

interface PdfPageGridProps {
  filePath: string
  onChange: (pages: OrganizedPage[]) => void
  onInfoLoaded?: (info: { pageCount: number; isEncrypted: boolean }) => void
  onRequestDecrypt?: () => void
}

function isPasswordErrorMessage(message: string): boolean {
  return /password|encrypt|403|密码|加密/i.test(message)
}

export const PdfPageGrid: React.FC<PdfPageGridProps> = ({
  filePath,
  onChange,
  onInfoLoaded,
  onRequestDecrypt
}) => {
  const [pages, setPages] = useState<InternalPage[]>([])
  const [initialPages, setInitialPages] = useState<InternalPage[]>([])
  const [thumbs, setThumbs] = useState<Record<number, string>>({})
  const [loading, setLoading] = useState(false)
  const [encrypted, setEncrypted] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [dragIdx, setDragIdx] = useState<number | null>(null)
  const [overIdx, setOverIdx] = useState<number | null>(null)

  const emitActive = (list: InternalPage[]): void => {
    onChange(
      list
        .filter((p) => !p.deleted)
        .map(({ pageNumber, rotation }) => ({ pageNumber, rotation }))
    )
  }

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setEncrypted(false)
    setError(null)
    setThumbs({})
    setPages([])
    onChange([])

    const load = async (): Promise<void> => {
      try {
        const info = await window.api.getPdfInfo(filePath)
        if (cancelled) return
        onInfoLoaded?.({
          pageCount: info.pageCount,
          isEncrypted: info.isEncrypted
        })

        if (info.isEncrypted) {
          setEncrypted(true)
          onChange([])
          return
        }

        const items: InternalPage[] = info.pages.map((p) => ({
          pageNumber: p.pageNumber,
          rotation: 0,
          deleted: false,
          selected: false,
          width: p.width,
          height: p.height
        }))
        setPages(items)
        setInitialPages(items)
        emitActive(items)

        const thumbList = await window.api.getPdfThumbnails(filePath, undefined, 220)
        if (cancelled) return
        const map: Record<number, string> = {}
        for (const t of thumbList) {
          map[t.pageNumber] = t.dataUrl
        }
        setThumbs(map)
      } catch (err) {
        if (!cancelled) {
          const msg = err instanceof Error ? err.message : '无法读取 PDF 页面信息'
          if (isPasswordErrorMessage(msg)) {
            setEncrypted(true)
            onChange([])
          } else {
            setError(msg)
          }
        }
      } finally {
        if (!cancelled) setLoading(false)
      }
    }

    void load()
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filePath])

  const updatePages = (updater: (prev: InternalPage[]) => InternalPage[]): void => {
    setPages((prev) => {
      const next = updater(prev)
      emitActive(next)
      return next
    })
  }

  const rotateOne = (idx: number): void => {
    updatePages((prev) =>
      prev.map((p, i) =>
        i === idx
          ? { ...p, rotation: (((p.rotation + 90) % 360) as 0 | 90 | 180 | 270) }
          : p
      )
    )
  }

  const toggleDelete = (idx: number): void => {
    updatePages((prev) =>
      prev.map((p, i) => (i === idx ? { ...p, deleted: !p.deleted } : p))
    )
  }

  const toggleSelect = (idx: number): void => {
    setPages((prev) =>
      prev.map((p, i) => (i === idx ? { ...p, selected: !p.selected } : p))
    )
  }

  const batchRotateAll = (delta = 90): void => {
    const hasSelected = pages.some((p) => p.selected && !p.deleted)
    updatePages((prev) =>
      prev.map((p) => {
        if (p.deleted) return p
        if (hasSelected && !p.selected) return p
        const nextRot = ((p.rotation + delta + 360) % 360) as 0 | 90 | 180 | 270
        return { ...p, rotation: nextRot }
      })
    )
  }

  const selectOddEven = (odd: boolean): void => {
    setPages((prev) =>
      prev.map((p, i) => ({
        ...p,
        selected: !p.deleted && (i + 1) % 2 === (odd ? 1 : 0)
      }))
    )
  }

  const invertSelection = (): void => {
    setPages((prev) =>
      prev.map((p) => (p.deleted ? p : { ...p, selected: !p.selected }))
    )
  }

  const deleteSelected = (): void => {
    updatePages((prev) =>
      prev.map((p) => (p.selected ? { ...p, deleted: true, selected: false } : p))
    )
  }

  const resetAll = (): void => {
    const restored = initialPages.map((p) => ({
      ...p,
      rotation: 0 as const,
      deleted: false,
      selected: false
    }))
    setPages(restored)
    emitActive(restored)
  }

  const handleDrop = (targetIdx: number): void => {
    if (dragIdx === null || dragIdx === targetIdx) {
      setDragIdx(null)
      setOverIdx(null)
      return
    }
    updatePages((prev) => {
      const next = [...prev]
      const [moved] = next.splice(dragIdx, 1)
      next.splice(targetIdx, 0, moved)
      return next
    })
    setDragIdx(null)
    setOverIdx(null)
  }

  if (loading && pages.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center rounded-2xl border border-slate-200 bg-white py-14 dark:border-slate-800 dark:bg-slate-900">
        <Loader2 className="h-7 w-7 animate-spin text-blue-600 dark:text-blue-400" />
        <p className="mt-2.5 text-xs text-slate-500 dark:text-slate-400">
          正在渲染 PDF 页面缩略图...
        </p>
      </div>
    )
  }

  if (encrypted) {
    return (
      <div className="flex flex-col items-center justify-center rounded-2xl border border-amber-200 bg-amber-50/70 px-6 py-10 text-center dark:border-amber-500/30 dark:bg-amber-950/25">
        <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-amber-100 text-amber-600 dark:bg-amber-500/20 dark:text-amber-300">
          <Lock className="h-6 w-6" />
        </div>
        <div className="text-sm font-bold text-slate-800 dark:text-slate-100">
          该 PDF 已加密，无法预览页面缩略图
        </div>
        <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
          请先解除密码或权限保护，再进行页面排序、旋转与删页操作
        </p>
        {onRequestDecrypt && (
          <button
            type="button"
            onClick={onRequestDecrypt}
            className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-sm shadow-blue-500/25 transition-all hover:shadow-md hover:shadow-blue-500/30"
          >
            <Unlock className="h-3.5 w-3.5" />
            前往「加密/解密」解锁此文件
          </button>
        )}
      </div>
    )
  }

  if (error) {
    return (
      <div className="rounded-2xl border border-rose-200 bg-rose-50 px-5 py-6 text-center text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-950/30 dark:text-rose-300">
        {error}
      </div>
    )
  }

  const activeCount = pages.filter((p) => !p.deleted).length
  const selectedCount = pages.filter((p) => p.selected && !p.deleted).length

  return (
    <div className="space-y-3">
      {/* Batch toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200/90 bg-white px-3.5 py-2.5 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => batchRotateAll(90)}
            className="inline-flex items-center gap-1 rounded-lg bg-slate-100 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-blue-50 hover:text-blue-600 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-blue-950/50 dark:hover:text-blue-300"
          >
            <RotateCw className="h-3.5 w-3.5" />
            {selectedCount > 0 ? `旋转所选 (${selectedCount})` : '全部顺时针旋转'}
          </button>
          <button
            type="button"
            onClick={() => selectOddEven(true)}
            className="rounded-lg bg-slate-100 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
          >
            选奇数页
          </button>
          <button
            type="button"
            onClick={() => selectOddEven(false)}
            className="rounded-lg bg-slate-100 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
          >
            选偶数页
          </button>
          <button
            type="button"
            onClick={invertSelection}
            className="rounded-lg bg-slate-100 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
          >
            反选
          </button>
          {selectedCount > 0 && (
            <button
              type="button"
              onClick={deleteSelected}
              className="inline-flex items-center gap-1 rounded-lg bg-rose-50 px-2.5 py-1.5 text-xs font-medium text-rose-600 hover:bg-rose-100 dark:bg-rose-500/15 dark:text-rose-300 dark:hover:bg-rose-500/25"
            >
              <Trash2 className="h-3.5 w-3.5" />
              删除所选 ({selectedCount})
            </button>
          )}
          <button
            type="button"
            onClick={resetAll}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            重置顺序
          </button>
        </div>
        <div className="text-xs text-slate-500 dark:text-slate-400">
          保留 <strong className="text-slate-800 dark:text-slate-100">{activeCount}</strong> / {pages.length} 页 · 可拖拽卡片排序
        </div>
      </div>

      {/* Grid */}
      <div className="grid grid-cols-3 gap-3 sm:grid-cols-4 md:grid-cols-5 xl:grid-cols-6">
        {pages.map((page, idx) => {
          const thumb = thumbs[page.pageNumber]
          const isOver = overIdx === idx && dragIdx !== idx
          return (
            <div
              key={`${page.pageNumber}-${idx}`}
              draggable
              onDragStart={() => setDragIdx(idx)}
              onDragOver={(e) => {
                e.preventDefault()
                setOverIdx(idx)
              }}
              onDragLeave={() => {
                if (overIdx === idx) setOverIdx(null)
              }}
              onDrop={(e) => {
                e.preventDefault()
                handleDrop(idx)
              }}
              onDragEnd={() => {
                setDragIdx(null)
                setOverIdx(null)
              }}
              className={`group relative flex flex-col rounded-xl border bg-white p-2 transition-all select-none cursor-grab active:cursor-grabbing dark:bg-slate-900 ${
                page.deleted
                  ? 'opacity-45 border-rose-300 bg-rose-50/40 dark:border-rose-500/40 dark:bg-rose-950/20'
                  : page.selected
                    ? 'border-blue-500 ring-2 ring-blue-500/20 dark:border-blue-400'
                    : isOver
                      ? 'border-indigo-500 ring-2 ring-indigo-500/25 scale-[1.02]'
                      : 'border-slate-200 hover:border-blue-300 hover:shadow-sm dark:border-slate-800 dark:hover:border-slate-700'
              }`}
            >
              {/* Top row: checkbox + drag hint */}
              <div className="mb-1.5 flex items-center justify-between">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation()
                    toggleSelect(idx)
                  }}
                  className="text-slate-400 hover:text-blue-600 dark:hover:text-blue-400"
                  title="选择页面"
                >
                  {page.selected ? (
                    <CheckSquare className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                  ) : (
                    <Square className="h-4 w-4" />
                  )}
                </button>
                <span className="inline-flex items-center gap-0.5 text-[10px] font-medium text-slate-400">
                  <GripVertical className="h-3 w-3" />#{idx + 1}
                </span>
              </div>

              {/* Thumbnail preview */}
              <div className="relative flex aspect-[3/4] items-center justify-center overflow-hidden rounded-lg bg-slate-100 dark:bg-slate-800">
                {thumb ? (
                  <img
                    src={thumb}
                    alt={`第 ${page.pageNumber} 页`}
                    draggable={false}
                    className="max-h-full max-w-full object-contain shadow-sm transition-transform duration-200"
                    style={{ transform: `rotate(${page.rotation}deg)` }}
                  />
                ) : (
                  <Loader2 className="h-4 w-4 animate-spin text-slate-400" />
                )}
                {page.deleted && (
                  <div className="absolute inset-0 flex items-center justify-center bg-rose-950/35 text-[11px] font-bold text-white">
                    已删除
                  </div>
                )}
              </div>

              {/* Footer controls */}
              <div className="mt-2 flex items-center justify-between gap-1">
                <span className="truncate text-[11px] font-medium text-slate-600 dark:text-slate-300">
                  原第 {page.pageNumber} 页
                  {page.rotation !== 0 && (
                    <span className="ml-1 text-[10px] text-blue-600 dark:text-blue-400">
                      {page.rotation}°
                    </span>
                  )}
                </span>
                <div className="flex items-center gap-0.5">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation()
                      rotateOne(idx)
                    }}
                    title="顺时针旋转 90°"
                    disabled={page.deleted}
                    className="rounded p-1 text-slate-500 hover:bg-blue-50 hover:text-blue-600 disabled:opacity-30 dark:text-slate-400 dark:hover:bg-blue-950/50 dark:hover:text-blue-300"
                  >
                    <RotateCw className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation()
                      toggleDelete(idx)
                    }}
                    title={page.deleted ? '恢复此页' : '删除此页'}
                    className={`rounded p-1 ${
                      page.deleted
                        ? 'text-emerald-600 hover:bg-emerald-50 dark:text-emerald-400 dark:hover:bg-emerald-950/40'
                        : 'text-slate-500 hover:bg-rose-50 hover:text-rose-600 dark:text-slate-400 dark:hover:bg-rose-950/40 dark:hover:text-rose-300'
                    }`}
                  >
                    {page.deleted ? (
                      <Undo2 className="h-3.5 w-3.5" />
                    ) : (
                      <Trash2 className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}
