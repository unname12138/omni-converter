import React from 'react'
import { File, GripVertical, Trash2, X } from 'lucide-react'
import type { FileInfo } from '@shared/types'
import { formatBytes } from '@/utils/format'

interface FileListBarProps {
  files: FileInfo[]
  onRemove: (index: number) => void
  onClear: () => void
  onReorder?: (fromIndex: number, toIndex: number) => void
  renderExtra?: (file: FileInfo, index: number) => React.ReactNode
  maxHeightClass?: string
}

export const FileListBar: React.FC<FileListBarProps> = ({
  files,
  onRemove,
  onClear,
  onReorder,
  renderExtra,
  maxHeightClass = 'max-h-[240px]'
}) => {
  const [dragIdx, setDragIdx] = React.useState<number | null>(null)
  const [overIdx, setOverIdx] = React.useState<number | null>(null)

  if (files.length === 0) return null

  const totalBytes = files.reduce((sum, f) => sum + (f.sizeBytes || 0), 0)

  return (
    <div className="overflow-hidden rounded-2xl border border-slate-200/90 bg-white dark:border-slate-800 dark:bg-slate-900">
      <div className="flex items-center justify-between border-b border-slate-100 px-4 py-2.5 text-xs dark:border-slate-800">
        <span className="font-semibold text-slate-700 dark:text-slate-200">
          已选 {files.length} 个文件
          <span className="ml-2 font-normal text-slate-400 dark:text-slate-500">
            总大小 {formatBytes(totalBytes)}
            {onReorder ? ' · 支持拖拽调整顺序' : ''}
          </span>
        </span>
        <button
          type="button"
          onClick={onClear}
          className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-slate-500 hover:bg-rose-50 hover:text-rose-600 dark:text-slate-400 dark:hover:bg-rose-950/40 dark:hover:text-rose-300"
        >
          <Trash2 className="h-3 w-3" />
          清空列表
        </button>
      </div>
      <div className={`divide-y divide-slate-100 overflow-y-auto dark:divide-slate-800/80 ${maxHeightClass}`}>
        {files.map((file, idx) => (
          <div
            key={`${file.path}-${idx}`}
            draggable={Boolean(onReorder)}
            onDragStart={() => onReorder && setDragIdx(idx)}
            onDragOver={(e) => {
              if (!onReorder) return
              e.preventDefault()
              setOverIdx(idx)
            }}
            onDragLeave={() => {
              if (overIdx === idx) setOverIdx(null)
            }}
            onDrop={(e) => {
              if (!onReorder || dragIdx === null) return
              e.preventDefault()
              if (dragIdx !== idx) onReorder(dragIdx, idx)
              setDragIdx(null)
              setOverIdx(null)
            }}
            onDragEnd={() => {
              setDragIdx(null)
              setOverIdx(null)
            }}
            className={`flex items-center gap-3 px-4 py-2.5 text-xs transition-colors ${
              overIdx === idx && dragIdx !== idx
                ? 'bg-blue-50/70 dark:bg-blue-950/40'
                : 'hover:bg-slate-50/70 dark:hover:bg-slate-800/40'
            } ${onReorder ? 'cursor-grab active:cursor-grabbing' : ''}`}
          >
            {onReorder && (
              <GripVertical className="h-3.5 w-3.5 shrink-0 text-slate-300 dark:text-slate-600" />
            )}
            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400">
              <File className="h-3.5 w-3.5" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="truncate font-medium text-slate-800 dark:text-slate-100" title={file.path}>
                {file.name}
              </div>
              <div className="truncate text-[11px] text-slate-400 dark:text-slate-500">
                {file.ext.replace(/^\./, '').toUpperCase() || 'FILE'} · {formatBytes(file.sizeBytes)}
              </div>
            </div>
            {renderExtra && (
              <div className="shrink-0">{renderExtra(file, idx)}</div>
            )}
            <button
              type="button"
              onClick={() => onRemove(idx)}
              className="shrink-0 rounded-md p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/40 dark:hover:text-rose-300"
              title="移除"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        ))}
      </div>
    </div>
  )
}
