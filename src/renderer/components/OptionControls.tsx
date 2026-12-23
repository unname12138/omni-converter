import React, { useState } from 'react'
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Folder,
  FolderOpen,
  Info,
  Loader2,
  Play,
  X
} from 'lucide-react'
import { useTaskStore } from '@/stores/useTaskStore'

export const PageHeader: React.FC<{
  title: string
  subtitle: string
  badge?: string
}> = ({ title, subtitle, badge }) => (
  <div className="mb-5 flex items-end justify-between gap-4">
    <div>
      <div className="flex items-center gap-2.5">
        <h1 className="text-[22px] font-bold tracking-tight text-slate-900 dark:text-white">
          {title}
        </h1>
        {badge && (
          <span className="rounded-full bg-blue-50 px-2.5 py-0.5 text-[11px] font-semibold text-blue-700 ring-1 ring-inset ring-blue-500/20 dark:bg-blue-500/15 dark:text-blue-300">
            {badge}
          </span>
        )}
      </div>
      <p className="mt-1 text-[13px] text-slate-500 dark:text-slate-400">
        {subtitle}
      </p>
    </div>
  </div>
)

export interface TabOption {
  id: string
  label: string
  icon?: React.ComponentType<{ className?: string }>
}

export const SubTabs: React.FC<{
  tabs: TabOption[]
  activeId: string
  onChange: (id: string) => void
}> = ({ tabs, activeId, onChange }) => (
  <div className="mb-5 inline-flex flex-wrap gap-1 rounded-2xl border border-slate-200/90 bg-white p-1.5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
    {tabs.map((tab) => {
      const Icon = tab.icon
      const active = tab.id === activeId
      return (
        <button
          key={tab.id}
          type="button"
          onClick={() => onChange(tab.id)}
          className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition-all ${
            active
              ? 'bg-gradient-to-r from-blue-600 to-indigo-600 text-white shadow-sm shadow-blue-500/25'
              : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100'
          }`}
        >
          {Icon && <Icon className="h-3.5 w-3.5" />}
          {tab.label}
        </button>
      )
    })}
  </div>
)

export const SectionCard: React.FC<{
  title?: string
  description?: string
  children: React.ReactNode
  className?: string
}> = ({ title, description, children, className = '' }) => (
  <div
    className={`rounded-2xl border border-slate-200/90 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900 ${className}`}
  >
    {(title || description) && (
      <div className="mb-4">
        {title && (
          <h3 className="text-[13px] font-bold text-slate-800 dark:text-slate-100">
            {title}
          </h3>
        )}
        {description && (
          <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
            {description}
          </p>
        )}
      </div>
    )}
    {children}
  </div>
)

export const OutputDirBar: React.FC = () => {
  const settings = useTaskStore((s) => s.settings)
  const updateSettings = useTaskStore((s) => s.updateSettings)
  const [picking, setPicking] = useState(false)

  const customDir = settings?.customOutputDir?.trim() ?? ''
  const isCustom = settings?.outputMode === 'custom-dir' && customDir.length > 0

  const handlePickDir = async (): Promise<void> => {
    if (picking) return
    setPicking(true)
    try {
      const dir = await window.api.selectDirectory()
      if (dir && dir.trim().length > 0) {
        await updateSettings({ outputMode: 'custom-dir', customOutputDir: dir.trim() })
      }
    } finally {
      setPicking(false)
    }
  }

  const handleSelectSameDir = (): void => {
    if (settings?.outputMode !== 'same-dir') {
      void updateSettings({ outputMode: 'same-dir' })
    }
  }

  const handleSelectCustomDir = (): void => {
    if (customDir.length > 0) {
      if (settings?.outputMode !== 'custom-dir') {
        void updateSettings({ outputMode: 'custom-dir' })
      }
    } else {
      void handlePickDir()
    }
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-slate-100 bg-slate-50/75 px-5 py-2.5 dark:border-slate-800 dark:bg-slate-800/40">
      <div className="flex shrink-0 items-center gap-2.5">
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200">
          <Folder className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
          输出位置
        </span>

        <div
          role="group"
          aria-label="输出位置模式"
          className="inline-flex rounded-lg border border-slate-200/90 bg-slate-100/90 p-0.5 dark:border-slate-700 dark:bg-slate-900/80"
        >
          <button
            type="button"
            onClick={handleSelectSameDir}
            className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition-all ${
              !isCustom
                ? 'bg-white text-blue-600 shadow-sm dark:bg-slate-800 dark:text-blue-300'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
            }`}
          >
            原文件同目录
          </button>
          <button
            type="button"
            disabled={picking}
            onClick={handleSelectCustomDir}
            className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition-all disabled:opacity-60 ${
              isCustom
                ? 'bg-white text-blue-600 shadow-sm dark:bg-slate-800 dark:text-blue-300'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
            }`}
          >
            自定义目录
          </button>
        </div>
      </div>

      <div className="flex min-w-[240px] max-w-full flex-1 items-center justify-end gap-2">
        {!isCustom ? (
          <>
            <span
              className="min-w-0 flex-1 truncate text-[11px] text-slate-500 dark:text-slate-400"
              title="保存在原文件所在目录（自动重命名防覆盖）"
            >
              保存在原文件所在目录（自动重命名防覆盖）
            </span>
            <button
              type="button"
              disabled={picking}
              onClick={() => void handlePickDir()}
              className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 transition-colors hover:border-blue-300 hover:bg-blue-50 hover:text-blue-600 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:border-blue-500/50 dark:hover:bg-blue-950/40 dark:hover:text-blue-300"
            >
              <FolderOpen className="h-3.5 w-3.5" />
              选择目录...
            </button>
          </>
        ) : (
          <>
            <div
              className="min-w-0 flex-1 truncate rounded-lg border border-slate-200/80 bg-white/90 px-2.5 py-1 text-[11px] font-medium text-slate-700 dark:border-slate-700/80 dark:bg-slate-900/70 dark:text-slate-200"
              title={customDir}
            >
              {customDir}
            </div>
            <button
              type="button"
              disabled={picking}
              onClick={() => void handlePickDir()}
              className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 transition-colors hover:border-blue-300 hover:bg-blue-50 hover:text-blue-600 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:border-blue-500/50 dark:hover:bg-blue-950/40 dark:hover:text-blue-300"
            >
              <FolderOpen className="h-3.5 w-3.5" />
              更改目录
            </button>
            <button
              type="button"
              onClick={() => void window.api.openPath(customDir)}
              title={`打开目录：${customDir}`}
              aria-label="打开输出目录"
              className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 transition-colors hover:border-blue-300 hover:bg-blue-50 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:border-blue-500/50 dark:hover:bg-blue-950/40 dark:hover:text-blue-300"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              打开
            </button>
          </>
        )}
      </div>
    </div>
  )
}

export const ActionFooter: React.FC<{
  summary: string
  buttonText?: string
  disabled?: boolean
  loading?: boolean
  onSubmit: () => void
  extra?: React.ReactNode
  hideOutputPicker?: boolean
}> = ({
  summary,
  buttonText = '开始处理',
  disabled = false,
  loading = false,
  onSubmit,
  extra,
  hideOutputPicker = false
}) => (
  <div className="mt-4 overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
    {!hideOutputPicker && <OutputDirBar />}
    <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
      <div className="min-w-0 text-xs text-slate-500 dark:text-slate-400">{summary}</div>
      <div className="flex shrink-0 items-center gap-3">
        {extra}
        <button
          type="button"
          disabled={disabled || loading}
          onClick={onSubmit}
          className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 px-6 py-2.5 text-[13px] font-semibold text-white shadow-md shadow-blue-500/25 transition-all hover:shadow-lg hover:shadow-blue-500/30 disabled:cursor-not-allowed disabled:opacity-45 disabled:shadow-none"
        >
          {loading ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Play className="h-4 w-4 fill-current" />
          )}
          {buttonText}
        </button>
      </div>
    </div>
  </div>
)

export const inputClass =
  'w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2 text-xs text-slate-800 outline-none transition-colors focus:border-blue-500 focus:bg-white focus:ring-2 focus:ring-blue-500/15 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-100 dark:focus:border-blue-400 dark:focus:bg-slate-800'

export const labelClass =
  'mb-1.5 block text-xs font-semibold text-slate-700 dark:text-slate-300'

export const ToastContainer: React.FC = () => {
  const toasts = useTaskStore((s) => s.toasts)
  const dismiss = useTaskStore((s) => s.dismissToast)

  if (toasts.length === 0) return null

  return (
    <div className="pointer-events-none fixed right-5 top-4 z-50 flex w-[340px] flex-col gap-2">
      {toasts.map((t) => {
        const icon =
          t.kind === 'success' ? (
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" />
          ) : t.kind === 'error' ? (
            <AlertCircle className="h-4 w-4 shrink-0 text-rose-500" />
          ) : t.kind === 'warning' ? (
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-500" />
          ) : (
            <Info className="h-4 w-4 shrink-0 text-blue-500" />
          )
        return (
          <div
            key={t.id}
            className="pointer-events-auto flex items-start gap-2.5 rounded-xl border border-slate-200/90 bg-white/95 p-3 shadow-lg backdrop-blur dark:border-slate-700 dark:bg-slate-900/95"
          >
            <div className="mt-0.5">{icon}</div>
            <div className="min-w-0 flex-1">
              <div className="text-xs font-semibold text-slate-800 dark:text-slate-100">
                {t.title}
              </div>
              {t.detail && (
                <div className="mt-0.5 truncate text-[11px] text-slate-500 dark:text-slate-400">
                  {t.detail}
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={() => dismiss(t.id)}
              className="rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )
      })}
    </div>
  )
}
