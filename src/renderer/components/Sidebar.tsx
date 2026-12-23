import React from 'react'
import {
  FileText,
  Film,
  Home,
  Image as ImageIcon,
  Layers,
  ListChecks,
  Loader2,
  Moon,
  Settings,
  Sun,
  Wrench
} from 'lucide-react'
import { useTaskStore } from '@/stores/useTaskStore'
import type { RouteId } from '@/utils/format'

interface NavItem {
  id: RouteId
  label: string
  subLabel: string
  icon: React.ComponentType<{ className?: string }>
}

const NAV_ITEMS: NavItem[] = [
  { id: 'home', label: '首页工作台', subLabel: '智能拖入', icon: Home },
  { id: 'pdf-convert', label: 'PDF 转换中心', subLabel: '文档互转', icon: FileText },
  { id: 'pdf-tools', label: 'PDF 工具箱', subLabel: '合并压缩', icon: Wrench },
  { id: 'image', label: '图片处理', subLabel: '转码拼图', icon: ImageIcon },
  { id: 'media', label: '音视频中心', subLabel: '压制提取', icon: Film },
  { id: 'settings', label: '系统设置', subLabel: '环境诊断', icon: Settings }
]

export const Sidebar: React.FC = () => {
  const activeRoute = useTaskStore((s) => s.activeRoute)
  const navigate = useTaskStore((s) => s.navigate)
  const tasks = useTaskStore((s) => s.tasks)
  const queueDrawerOpen = useTaskStore((s) => s.queueDrawerOpen)
  const toggleQueueDrawer = useTaskStore((s) => s.toggleQueueDrawer)
  const themeResolved = useTaskStore((s) => s.themeResolved)
  const toggleTheme = useTaskStore((s) => s.toggleTheme)

  const activeCount = tasks.filter(
    (t) => t.status === 'queued' || t.status === 'running'
  ).length
  const failedCount = tasks.filter((t) => t.status === 'failed').length

  return (
    <aside className="flex h-full w-[224px] shrink-0 flex-col border-r border-slate-200/90 bg-white/95 dark:border-slate-800 dark:bg-slate-900/95 select-none">
      {/* Brand header */}
      <div className="flex items-center gap-3 px-4 pt-5 pb-4">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-blue-600 to-indigo-600 text-white shadow-md shadow-blue-500/20">
          <Layers className="h-5 w-5" />
        </div>
        <div className="min-w-0">
          <div className="truncate text-[15px] font-bold tracking-tight text-slate-900 dark:text-white">
            OmniConvert
          </div>
          <div className="truncate text-[11px] font-medium text-slate-500 dark:text-slate-400">
            全能离线格式转换器
          </div>
        </div>
      </div>

      {/* Navigation */}
      <nav className="flex-1 space-y-1 overflow-y-auto px-3 py-2">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon
          const isActive = activeRoute === item.id
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => navigate(item.id)}
              className={`group flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-all duration-150 ${
                isActive
                  ? 'bg-gradient-to-r from-blue-600/10 to-indigo-600/10 text-blue-700 ring-1 ring-inset ring-blue-500/20 dark:from-blue-500/20 dark:to-indigo-500/15 dark:text-blue-300 dark:ring-blue-400/25'
                  : 'text-slate-600 hover:bg-slate-100/90 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800/80 dark:hover:text-slate-100'
              }`}
            >
              <div
                className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition-colors ${
                  isActive
                    ? 'bg-gradient-to-br from-blue-600 to-indigo-600 text-white shadow-sm shadow-blue-500/30'
                    : 'bg-slate-100 text-slate-500 group-hover:bg-white group-hover:text-blue-600 dark:bg-slate-800 dark:text-slate-400 dark:group-hover:bg-slate-700 dark:group-hover:text-blue-300'
                }`}
              >
                <Icon className="h-4 w-4" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="truncate text-[13px] font-semibold leading-tight">
                  {item.label}
                </div>
                <div className="truncate text-[11px] text-slate-400 dark:text-slate-500 mt-0.5">
                  {item.subLabel}
                </div>
              </div>
            </button>
          )
        })}
      </nav>

      {/* Bottom controls */}
      <div className="border-t border-slate-200/80 p-3 space-y-2 dark:border-slate-800">
        <button
          type="button"
          onClick={toggleQueueDrawer}
          className={`flex w-full items-center justify-between rounded-xl px-3 py-2.5 text-left text-xs font-medium transition-all ${
            queueDrawerOpen
              ? 'bg-blue-600 text-white shadow-sm shadow-blue-500/25'
              : 'bg-slate-100 text-slate-700 hover:bg-slate-200/80 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700'
          }`}
        >
          <span className="flex items-center gap-2">
            {activeCount > 0 ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <ListChecks className="h-4 w-4" />
            )}
            <span>任务队列</span>
          </span>
          <span className="flex items-center gap-1.5">
            {activeCount > 0 && (
              <span
                className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold leading-none ${
                  queueDrawerOpen
                    ? 'bg-white/25 text-white'
                    : 'bg-blue-600 text-white'
                }`}
              >
                {activeCount}
              </span>
            )}
            {activeCount === 0 && failedCount > 0 && (
              <span className="rounded-full bg-rose-500 px-1.5 py-0.5 text-[10px] font-bold leading-none text-white">
                {failedCount}
              </span>
            )}
            {activeCount === 0 && failedCount === 0 && (
              <span
                className={`text-[11px] ${
                  queueDrawerOpen ? 'text-white/80' : 'text-slate-400'
                }`}
              >
                {tasks.length}
              </span>
            )}
          </span>
        </button>

        <button
          type="button"
          onClick={() => void toggleTheme()}
          className="flex w-full items-center justify-between rounded-xl border border-slate-200/80 bg-white px-3 py-2 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-50 hover:text-slate-900 dark:border-slate-700/80 dark:bg-slate-800/60 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white"
        >
          <span className="flex items-center gap-2">
            {themeResolved === 'dark' ? (
              <Moon className="h-3.5 w-3.5 text-indigo-400" />
            ) : (
              <Sun className="h-3.5 w-3.5 text-amber-500" />
            )}
            <span>{themeResolved === 'dark' ? '深色模式' : '浅色模式'}</span>
          </span>
          <span className="text-[11px] text-slate-400 dark:text-slate-500">切换</span>
        </button>
      </div>
    </aside>
  )
}
