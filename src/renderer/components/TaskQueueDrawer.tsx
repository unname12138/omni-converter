import React from 'react'
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  ExternalLink,
  FolderOpen,
  Loader2,
  RotateCcw,
  Trash2,
  X,
  XCircle
} from 'lucide-react'
import { useTaskStore } from '@/stores/useTaskStore'
import type { TaskItem, TaskStatus } from '@shared/types'
import {
  TASK_TYPE_LABELS,
  formatBytes,
  formatRelativeTime,
  formatSavings
} from '@/utils/format'

const STATUS_META: Record<
  TaskStatus,
  { label: string; className: string; icon: React.ComponentType<{ className?: string }> }
> = {
  queued: {
    label: '排队中',
    className:
      'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300',
    icon: Clock
  },
  running: {
    label: '处理中',
    className:
      'bg-blue-50 text-blue-700 dark:bg-blue-500/15 dark:text-blue-300',
    icon: Loader2
  },
  completed: {
    label: '已完成',
    className:
      'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300',
    icon: CheckCircle2
  },
  failed: {
    label: '失败',
    className:
      'bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300',
    icon: AlertCircle
  },
  cancelled: {
    label: '已取消',
    className:
      'bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300',
    icon: XCircle
  }
}

const TaskRow: React.FC<{ task: TaskItem }> = ({ task }) => {
  const cancelTask = useTaskStore((s) => s.cancelTask)
  const retryTask = useTaskStore((s) => s.retryTask)
  const meta = STATUS_META[task.status]
  const Icon = meta.icon
  const savings =
    task.status === 'completed'
      ? formatSavings(task.inputSizeBytes, task.outputSizeBytes)
      : null
  const primaryOutput = task.outputPaths[0]

  return (
    <div className="flex items-center gap-4 border-b border-slate-100 px-4 py-3 last:border-b-0 hover:bg-slate-50/70 dark:border-slate-800/70 dark:hover:bg-slate-800/40">
      {/* Status icon & info */}
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span
            className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ${meta.className}`}
          >
            <Icon
              className={`h-3 w-3 ${task.status === 'running' ? 'animate-spin' : ''}`}
            />
            {meta.label}
          </span>
          <span className="truncate text-[13px] font-semibold text-slate-800 dark:text-slate-100">
            {task.title || TASK_TYPE_LABELS[task.type]}
          </span>
          <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-500 dark:bg-slate-800 dark:text-slate-400">
            {TASK_TYPE_LABELS[task.type]}
          </span>
          <span className="shrink-0 text-[11px] text-slate-400 dark:text-slate-500">
            {formatRelativeTime(task.createdAt)}
          </span>
        </div>

        {/* Progress / size / error line */}
        <div className="mt-1.5 flex items-center gap-3">
          {(task.status === 'running' || task.status === 'queued') && (
            <>
              <div className="h-1.5 flex-1 max-w-[260px] overflow-hidden rounded-full bg-slate-200 dark:bg-slate-700">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-blue-500 to-indigo-500 transition-all duration-300"
                  style={{ width: `${Math.min(100, Math.max(0, task.progress))}%` }}
                />
              </div>
              <span className="text-[11px] font-semibold tabular-nums text-blue-600 dark:text-blue-400">
                {Math.round(task.progress)}%
              </span>
              {task.stage && (
                <span className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                  {task.stage}
                </span>
              )}
            </>
          )}

          {task.status === 'completed' && (
            <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400">
              <span>
                {formatBytes(task.inputSizeBytes)}
                {task.outputSizeBytes !== undefined && (
                  <>
                    {' '}
                    →{' '}
                    <strong className="font-semibold text-slate-700 dark:text-slate-200">
                      {formatBytes(task.outputSizeBytes)}
                    </strong>
                  </>
                )}
              </span>
              {savings && (
                <span
                  className={`rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${
                    savings.isSmaller
                      ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300'
                      : 'bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300'
                  }`}
                >
                  {savings.isSmaller
                    ? `节省 ${Math.abs(savings.pct).toFixed(1)}%`
                    : `${savings.label}`}
                </span>
              )}
              {task.outputPaths.length > 1 && (
                <span className="text-slate-400 dark:text-slate-500">
                  共 {task.outputPaths.length} 个输出文件
                </span>
              )}
            </div>
          )}

          {task.status === 'failed' && (
            <span
              className="truncate text-[11px] text-rose-600 dark:text-rose-400"
              title={task.error}
            >
              {task.error || '执行失败，请重试'}
            </span>
          )}

          {task.status === 'cancelled' && (
            <span className="text-[11px] text-slate-400 dark:text-slate-500">
              任务已被手动取消
            </span>
          )}
        </div>
      </div>

      {/* Actions */}
      <div className="flex shrink-0 items-center gap-1.5">
        {(task.status === 'queued' || task.status === 'running') && (
          <button
            type="button"
            onClick={() => void cancelTask(task.id)}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-[11px] font-medium text-slate-600 hover:border-rose-300 hover:bg-rose-50 hover:text-rose-600 dark:border-slate-700 dark:text-slate-300 dark:hover:border-rose-500/50 dark:hover:bg-rose-950/40 dark:hover:text-rose-300"
          >
            <X className="h-3.5 w-3.5" />
            取消
          </button>
        )}

        {(task.status === 'failed' || task.status === 'cancelled') && (
          <button
            type="button"
            onClick={() => void retryTask(task.id)}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-[11px] font-medium text-slate-700 hover:border-blue-300 hover:bg-blue-50 hover:text-blue-600 dark:border-slate-700 dark:text-slate-200 dark:hover:border-blue-500/50 dark:hover:bg-blue-950/40 dark:hover:text-blue-300"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            重试
          </button>
        )}

        {task.status === 'completed' && primaryOutput && (
          <>
            <button
              type="button"
              onClick={() => void window.api.openPath(primaryOutput)}
              title="打开输出文件"
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-slate-700 hover:border-blue-300 hover:bg-blue-50 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:border-blue-500/50 dark:hover:bg-blue-950/40 dark:hover:text-blue-300"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              打开
            </button>
            <button
              type="button"
              onClick={() => void window.api.showItemInFolder(primaryOutput)}
              title="在文件夹中显示"
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-slate-700 hover:border-blue-300 hover:bg-blue-50 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:border-blue-500/50 dark:hover:bg-blue-950/40 dark:hover:text-blue-300"
            >
              <FolderOpen className="h-3.5 w-3.5" />
              目录
            </button>
          </>
        )}
      </div>
    </div>
  )
}

export const TaskQueueDrawer: React.FC = () => {
  const tasks = useTaskStore((s) => s.tasks)
  const open = useTaskStore((s) => s.queueDrawerOpen)
  const toggleOpen = useTaskStore((s) => s.toggleQueueDrawer)
  const clearCompleted = useTaskStore((s) => s.clearCompleted)

  const runningCount = tasks.filter((t) => t.status === 'running').length
  const queuedCount = tasks.filter((t) => t.status === 'queued').length
  const completedCount = tasks.filter((t) => t.status === 'completed').length
  const failedCount = tasks.filter((t) => t.status === 'failed').length
  const canClear = tasks.some(
    (t) =>
      t.status === 'completed' ||
      t.status === 'failed' ||
      t.status === 'cancelled'
  )

  return (
    <div className="shrink-0 border-t border-slate-200/90 bg-white/95 backdrop-blur dark:border-slate-800 dark:bg-slate-900/95">
      {/* Compact bar */}
      <div
        role="button"
        tabIndex={0}
        onClick={toggleOpen}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            toggleOpen()
          }
        }}
        className="flex h-10 cursor-pointer items-center justify-between px-4 text-xs hover:bg-slate-50 dark:hover:bg-slate-800/50 select-none"
      >
        <div className="flex items-center gap-3">
          <span className="flex items-center gap-1.5 font-semibold text-slate-700 dark:text-slate-200">
            {runningCount > 0 && (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-600 dark:text-blue-400" />
            )}
            任务队列
          </span>
          <div className="flex items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400">
            {runningCount > 0 && (
              <span className="text-blue-600 font-medium dark:text-blue-400">
                处理中 {runningCount}
              </span>
            )}
            {queuedCount > 0 && <span>排队 {queuedCount}</span>}
            {completedCount > 0 && (
              <span className="text-emerald-600 dark:text-emerald-400">
                已完成 {completedCount}
              </span>
            )}
            {failedCount > 0 && (
              <span className="text-rose-600 dark:text-rose-400">
                失败 {failedCount}
              </span>
            )}
            {tasks.length === 0 && <span>暂无任务</span>}
          </div>
        </div>

        <div className="flex items-center gap-2">
          {open && canClear && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                void clearCompleted()
              }}
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-slate-500 hover:bg-slate-100 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
            >
              <Trash2 className="h-3 w-3" />
              清除已结束
            </button>
          )}
          <span className="text-slate-400 dark:text-slate-500">
            {open ? (
              <ChevronDown className="h-4 w-4" />
            ) : (
              <ChevronUp className="h-4 w-4" />
            )}
          </span>
        </div>
      </div>

      {/* Expandable list */}
      {open && (
        <div className="max-h-[260px] overflow-y-auto border-t border-slate-100 dark:border-slate-800">
          {tasks.length === 0 ? (
            <div className="py-8 text-center text-xs text-slate-400 dark:text-slate-500">
              当前队列为空，选择任意功能并点击「开始处理」即可在此查看实时进度
            </div>
          ) : (
            tasks.map((task) => <TaskRow key={task.id} task={task} />)
          )}
        </div>
      )}
    </div>
  )
}
