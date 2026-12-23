import React, { useRef, useState } from 'react'
import { FolderOpen, UploadCloud } from 'lucide-react'
import type { FileInfo, SelectFilesOptions } from '@shared/types'
import { useTaskStore } from '@/stores/useTaskStore'
import { normalizeExt } from '@/utils/format'

interface DropZoneProps {
  onFilesAdded: (files: FileInfo[]) => void
  acceptFilters?: SelectFilesOptions['filters']
  multiple?: boolean
  title?: string
  hint?: string
  compact?: boolean
  allowedExtensions?: string[]
  className?: string
}

export const DropZone: React.FC<DropZoneProps> = ({
  onFilesAdded,
  acceptFilters,
  multiple = true,
  title = '拖入文件到此处，或点击选择文件',
  hint = '支持批量添加 · 100% 本地离线处理',
  compact = false,
  allowedExtensions,
  className = ''
}) => {
  const addToast = useTaskStore((s) => s.addToast)
  const [dragging, setDragging] = useState(false)
  const [loading, setLoading] = useState(false)
  const dragCounter = useRef(0)

  const deliverFiles = (inspected: FileInfo[]): void => {
    if (inspected.length === 0) {
      addToast('warning', '未检测到有效文件', '暂不支持直接拖入文件夹或不可读文件')
      return
    }

    if (allowedExtensions && allowedExtensions.length > 0) {
      const allowedSet = new Set(allowedExtensions.map((ext) => normalizeExt(ext)))
      const supported: FileInfo[] = []
      const ignoredExts = new Set<string>()

      for (const f of inspected) {
        const ext = normalizeExt(f.ext)
        if (allowedSet.has(ext)) {
          supported.push(f)
        } else {
          ignoredExts.add(ext ? `.${ext}` : '无扩展名')
        }
      }

      if (ignoredExts.size > 0) {
        const extList = Array.from(ignoredExts).join('、')
        addToast(
          'warning',
          supported.length > 0 ? '已忽略部分不支持的文件格式' : '不支持当前文件格式',
          `已忽略 ${extList} 文件`
        )
      }

      if (supported.length > 0) {
        onFilesAdded(multiple ? supported : [supported[0]])
      }
      return
    }

    onFilesAdded(multiple ? inspected : [inspected[0]])
  }

  const handleSelectClick = async (): Promise<void> => {
    setLoading(true)
    try {
      const files = await window.api.selectFiles({
        filters: acceptFilters,
        multiple
      })
      if (files.length > 0) {
        deliverFiles(files)
      }
    } finally {
      setLoading(false)
    }
  }

  const handleDragEnter = (e: React.DragEvent<HTMLDivElement>): void => {
    e.preventDefault()
    e.stopPropagation()
    dragCounter.current += 1
    if (e.dataTransfer.types.includes('Files')) {
      setDragging(true)
    }
  }

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>): void => {
    e.preventDefault()
    e.stopPropagation()
    e.dataTransfer.dropEffect = 'copy'
  }

  const handleDragLeave = (e: React.DragEvent<HTMLDivElement>): void => {
    e.preventDefault()
    e.stopPropagation()
    dragCounter.current -= 1
    if (dragCounter.current <= 0) {
      dragCounter.current = 0
      setDragging(false)
    }
  }

  const handleDrop = async (e: React.DragEvent<HTMLDivElement>): Promise<void> => {
    e.preventDefault()
    e.stopPropagation()
    dragCounter.current = 0
    setDragging(false)

    const dropped = Array.from(e.dataTransfer.files)
    if (dropped.length === 0) return

    // Electron 32+: always use webUtils.getPathForFile via preload bridge
    const paths = dropped
      .map((file) => {
        try {
          return window.api.getPathForFile(file)
        } catch {
          return ''
        }
      })
      .filter(Boolean)

    if (paths.length === 0) return

    setLoading(true)
    try {
      const inspected = await window.api.inspectFiles(paths)
      deliverFiles(inspected)
    } finally {
      setLoading(false)
    }
  }

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => void handleSelectClick()}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          void handleSelectClick()
        }
      }}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={(e) => void handleDrop(e)}
      className={`group relative flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed text-center transition-all duration-200 ${
        compact ? 'px-5 py-5' : 'px-8 py-10'
      } ${
        dragging
          ? 'border-blue-500 bg-blue-50/90 shadow-lg shadow-blue-500/10 scale-[1.005] dark:border-blue-400 dark:bg-blue-950/40'
          : 'border-slate-300/90 bg-white hover:border-blue-400 hover:bg-blue-50/30 dark:border-slate-700 dark:bg-slate-900/70 dark:hover:border-blue-500/70 dark:hover:bg-slate-800/60'
      } ${className}`}
    >
      <div
        className={`flex items-center justify-center rounded-2xl transition-transform duration-200 group-hover:-translate-y-0.5 ${
          compact ? 'mb-2.5 h-10 w-10' : 'mb-3.5 h-14 w-14'
        } ${
          dragging
            ? 'bg-gradient-to-br from-blue-600 to-indigo-600 text-white shadow-md shadow-blue-500/30'
            : 'bg-blue-50 text-blue-600 dark:bg-blue-500/15 dark:text-blue-300'
        }`}
      >
        <UploadCloud className={compact ? 'h-5 w-5' : 'h-7 w-7'} />
      </div>

      <p
        className={`font-semibold text-slate-800 dark:text-slate-100 ${
          compact ? 'text-[13px]' : 'text-[15px]'
        }`}
      >
        {loading ? '正在读取文件信息...' : dragging ? '松开鼠标即可添加文件' : title}
      </p>
      <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{hint}</p>

      {!compact && (
        <span className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-blue-600 to-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-sm shadow-blue-500/25 transition-all group-hover:shadow-md group-hover:shadow-blue-500/30">
          <FolderOpen className="h-3.5 w-3.5" />
          浏览本地文件
        </span>
      )}
    </div>
  )
}
