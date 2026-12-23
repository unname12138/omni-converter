import { create } from 'zustand'
import type {
  AppSettings,
  EnvStatus,
  FileInfo,
  SubmitTaskRequest,
  TaskItem,
  TaskStatus
} from '@shared/types'
import type { RouteId } from '@/utils/format'
import { TASK_TYPE_LABELS } from '@/utils/format'

export interface ToastMessage {
  id: string
  kind: 'info' | 'success' | 'warning' | 'error'
  title: string
  detail?: string
}

interface TaskStoreState {
  activeRoute: RouteId
  activeSubTab: string
  stagedFiles: FileInfo[]
  navParams: Record<string, string> | null
  tasks: TaskItem[]
  settings: AppSettings | null
  envStatus: EnvStatus | null
  envLoading: boolean
  queueDrawerOpen: boolean
  themeResolved: 'light' | 'dark'
  toasts: ToastMessage[]
  initialized: boolean

  init: () => Promise<() => void>
  navigate: (
    route: RouteId,
    subTab?: string,
    files?: FileInfo[],
    params?: Record<string, string>
  ) => void
  setSubTab: (subTab: string) => void
  consumeStagedFiles: () => FileInfo[]
  consumeNavParams: () => Record<string, string> | null
  setQueueDrawerOpen: (open: boolean) => void
  toggleQueueDrawer: () => void

  submitTask: (req: SubmitTaskRequest) => Promise<TaskItem | null>
  cancelTask: (taskId: string) => Promise<void>
  retryTask: (taskId: string) => Promise<void>
  clearCompleted: () => Promise<void>
  updateSettings: (partial: Partial<AppSettings>) => Promise<void>
  refreshEnv: (force?: boolean) => Promise<void>
  toggleTheme: () => Promise<void>

  pushToast: (toast: Omit<ToastMessage, 'id'>) => void
  addToast: (kind: ToastMessage['kind'], title: string, detail?: string) => void
  dismissToast: (id: string) => void
}

const TERMINAL_STATUSES: ReadonlySet<TaskStatus> = new Set([
  'completed',
  'failed',
  'cancelled'
])

function isTerminalStatus(status: TaskStatus): boolean {
  return TERMINAL_STATUSES.has(status)
}

/**
 * Safely merge an incoming TaskItem snapshot over an existing one so stale
 * `queued` / `running` snapshots never overwrite a terminal state from the
 * same attempt, while still allowing legitimate retry transitions from
 * authoritative IPC updates.
 */
function mergeTask(
  existing: TaskItem | undefined,
  incoming: TaskItem,
  allowRetryReset = false
): TaskItem {
  if (!existing) return incoming

  if (isTerminalStatus(existing.status) && !isTerminalStatus(incoming.status)) {
    if (!allowRetryReset) {
      return existing
    }
    // Authoritative retry reset to queued clears startedAt & finishedAt
    if (
      incoming.status === 'queued' &&
      incoming.startedAt === undefined &&
      incoming.finishedAt === undefined
    ) {
      return incoming
    }
    // Authoritative retry start has a strictly newer startedAt timestamp
    if (
      incoming.status === 'running' &&
      incoming.startedAt !== undefined &&
      (existing.startedAt === undefined || incoming.startedAt > existing.startedAt)
    ) {
      return incoming
    }
    return existing
  }

  // Never downgrade an already-running attempt back to queued
  if (existing.status === 'running' && incoming.status === 'queued') {
    return existing
  }

  // Prevent out-of-order progress regressions within the same running attempt
  if (
    existing.status === 'running' &&
    incoming.status === 'running' &&
    existing.startedAt !== undefined &&
    incoming.startedAt === existing.startedAt &&
    incoming.progress < existing.progress
  ) {
    return existing
  }

  return incoming
}

function upsertTask(
  tasks: TaskItem[],
  incoming: TaskItem,
  allowRetryReset = false
): TaskItem[] {
  const existing = tasks.find((t) => t.id === incoming.id)
  if (!existing) {
    return sortTasks([incoming, ...tasks])
  }
  const merged = mergeTask(existing, incoming, allowRetryReset)
  if (merged === existing) {
    return tasks
  }
  return sortTasks(tasks.map((t) => (t.id === incoming.id ? merged : t)))
}

function resolveTheme(pref: AppSettings['theme']): 'light' | 'dark' {
  if (pref === 'dark') return 'dark'
  if (pref === 'light') return 'light'
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

function applyThemeClass(resolved: 'light' | 'dark'): void {
  const root = document.documentElement
  if (resolved === 'dark') {
    root.classList.add('dark')
  } else {
    root.classList.remove('dark')
  }
}

function sortTasks(tasks: TaskItem[]): TaskItem[] {
  return [...tasks].sort((a, b) => b.createdAt - a.createdAt)
}

const DEFAULT_SUB_TAB: Partial<Record<RouteId, string>> = {
  'pdf-convert': 'pdf-to-word',
  'pdf-tools': 'pdf-merge',
  image: 'image-convert',
  media: 'video-compress'
}

export const useTaskStore = create<TaskStoreState>((set, get) => ({
  activeRoute: 'home',
  activeSubTab: '',
  stagedFiles: [],
  navParams: null,
  tasks: [],
  settings: null,
  envStatus: null,
  envLoading: false,
  queueDrawerOpen: false,
  themeResolved: 'light',
  toasts: [],
  initialized: false,

  init: async () => {
    const initialResolved = resolveTheme('system')
    applyThemeClass(initialResolved)
    set({ themeResolved: initialResolved })

    const unsubscribeTasks = window.api.onTaskUpdate((updated) => {
      const prev = get().tasks.find((t) => t.id === updated.id)
      const merged = mergeTask(prev, updated, true)
      if (merged === prev) return

      set((state) => ({
        tasks: upsertTask(state.tasks, updated, true)
      }))

      if (!prev || prev.status !== updated.status) {
        if (updated.status === 'completed') {
          get().pushToast({
            kind: 'success',
            title: `${TASK_TYPE_LABELS[updated.type] ?? updated.title} 已完成`,
            detail:
              updated.outputPaths.length > 1
                ? `已生成 ${updated.outputPaths.length} 个文件`
                : updated.outputPaths[0]?.split(/[\\/]/).pop()
          })
        } else if (updated.status === 'failed') {
          get().pushToast({
            kind: 'error',
            title: `${TASK_TYPE_LABELS[updated.type] ?? updated.title} 失败`,
            detail: updated.error || '未知错误'
          })
        }
      }
    })

    const mql = window.matchMedia('(prefers-color-scheme: dark)')
    const handleMediaChange = (): void => {
      const pref = get().settings?.theme ?? 'system'
      if (pref === 'system') {
        const resolved = resolveTheme('system')
        applyThemeClass(resolved)
        set({ themeResolved: resolved })
      }
    }
    mql.addEventListener('change', handleMediaChange)

    try {
      const [tasks, settings] = await Promise.all([
        window.api.getTasks(),
        window.api.getSettings()
      ])
      const resolved = resolveTheme(settings.theme)
      applyThemeClass(resolved)
      set((state) => {
        let merged = sortTasks(tasks)
        for (const existing of state.tasks) {
          merged = upsertTask(merged, existing, false)
        }
        return {
          tasks: merged,
          settings,
          themeResolved: resolved,
          initialized: true
        }
      })
    } catch (err) {
      set({ initialized: true })
      get().pushToast({
        kind: 'error',
        title: '初始化配置失败',
        detail: err instanceof Error ? err.message : String(err)
      })
    }

    // Load environment diagnostics asynchronously without blocking UI paint
    void get().refreshEnv(false)

    return () => {
      unsubscribeTasks()
      mql.removeEventListener('change', handleMediaChange)
    }
  },

  navigate: (route, subTab, files, params) => {
    const resolvedTab = subTab ?? DEFAULT_SUB_TAB[route] ?? ''
    set((state) => ({
      activeRoute: route,
      activeSubTab: resolvedTab,
      stagedFiles: files && files.length > 0 ? files : state.stagedFiles,
      navParams: params ?? null
    }))
  },

  setSubTab: (subTab) => set({ activeSubTab: subTab }),

  consumeStagedFiles: () => {
    const current = get().stagedFiles
    if (current.length > 0) {
      set({ stagedFiles: [] })
    }
    return current
  },

  consumeNavParams: () => {
    const current = get().navParams
    if (current !== null) {
      set({ navParams: null })
    }
    return current
  },

  setQueueDrawerOpen: (open) => set({ queueDrawerOpen: open }),
  toggleQueueDrawer: () => set((s) => ({ queueDrawerOpen: !s.queueDrawerOpen })),

  submitTask: async (req) => {
    try {
      const created = await window.api.submitTask(req)
      set((state) => {
        // If TASK_UPDATE already arrived for this id, the store already holds a fresher state
        if (state.tasks.some((t) => t.id === created.id)) {
          return { queueDrawerOpen: true }
        }
        return {
          tasks: upsertTask(state.tasks, created, false),
          queueDrawerOpen: true
        }
      })
      get().pushToast({
        kind: 'info',
        title: `已加入队列：${TASK_TYPE_LABELS[req.type] ?? created.title}`,
        detail: `共 ${req.inputPaths.length} 个输入文件`
      })
      return created
    } catch (err) {
      get().pushToast({
        kind: 'error',
        title: '提交任务失败',
        detail: err instanceof Error ? err.message : String(err)
      })
      return null
    }
  },

  cancelTask: async (taskId) => {
    try {
      await window.api.cancelTask(taskId)
    } catch (err) {
      get().pushToast({
        kind: 'error',
        title: '取消任务失败',
        detail: err instanceof Error ? err.message : String(err)
      })
    }
  },

  retryTask: async (taskId) => {
    const preRetry = get().tasks.find((t) => t.id === taskId)
    const preRetryFinishedAt = preRetry?.finishedAt
    try {
      const retried = await window.api.retryTask(taskId)
      set((state) => {
        const existing = state.tasks.find((t) => t.id === retried.id)
        if (!existing) {
          return { tasks: sortTasks([retried, ...state.tasks]) }
        }
        // Only apply the IPC reply if TASK_UPDATE has not already advanced this task
        if (existing === preRetry && existing.finishedAt === preRetryFinishedAt) {
          return {
            tasks: sortTasks(
              state.tasks.map((t) => (t.id === retried.id ? retried : t))
            )
          }
        }
        return state
      })
    } catch (err) {
      get().pushToast({
        kind: 'error',
        title: '重试任务失败',
        detail: err instanceof Error ? err.message : String(err)
      })
    }
  },

  clearCompleted: async () => {
    try {
      await window.api.clearCompletedTasks()
      set((state) => ({
        tasks: state.tasks.filter(
          (t) => t.status === 'queued' || t.status === 'running'
        )
      }))
    } catch (err) {
      get().pushToast({
        kind: 'error',
        title: '清理任务失败',
        detail: err instanceof Error ? err.message : String(err)
      })
    }
  },

  updateSettings: async (partial) => {
    try {
      const saved = await window.api.saveSettings(partial)
      const resolved = resolveTheme(saved.theme)
      applyThemeClass(resolved)
      set({ settings: saved, themeResolved: resolved })
    } catch (err) {
      get().pushToast({
        kind: 'error',
        title: '保存设置失败',
        detail: err instanceof Error ? err.message : String(err)
      })
    }
  },

  refreshEnv: async (force = false) => {
    set({ envLoading: true })
    try {
      const env = await window.api.getEnvStatus(force)
      set({ envStatus: env, envLoading: false })
    } catch {
      set({ envLoading: false })
    }
  },

  toggleTheme: async () => {
    const nextTheme: AppSettings['theme'] =
      get().themeResolved === 'dark' ? 'light' : 'dark'
    await get().updateSettings({ theme: nextTheme })
  },

  pushToast: (toast) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
    set((state) => ({
      toasts: [...state.toasts.slice(-3), { ...toast, id }]
    }))
    const durationMs =
      toast.kind === 'error' ? 5200 : toast.kind === 'warning' ? 4200 : 3200
    window.setTimeout(() => {
      get().dismissToast(id)
    }, durationMs)
  },

  addToast: (kind, title, detail) => {
    get().pushToast({ kind, title, detail })
  },

  dismissToast: (id) => {
    set((state) => ({ toasts: state.toasts.filter((t) => t.id !== id) }))
  }
}))
