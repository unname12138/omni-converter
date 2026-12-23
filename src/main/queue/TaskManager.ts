import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type {
  AppSettings,
  SubmitTaskRequest,
  TaskItem,
  TaskType
} from '../../shared/types'

export type TaskDomain = 'image' | 'media' | 'doc'

export interface TaskRunnerResult {
  outputPaths: string[]
  outputSizeBytes: number
}

export interface TaskRunnerContext {
  task: TaskItem
  signal: AbortSignal
  settings: AppSettings
  onProgress: (progress: number, stage?: string) => void
}

export type TaskRunner = (ctx: TaskRunnerContext) => Promise<TaskRunnerResult>

export interface TaskRunners {
  image: TaskRunner
  media: TaskRunner
  doc: TaskRunner
}

export interface TaskManagerOptions {
  settingsPath: string
  runners: TaskRunners
  getFileSize?: (filePath: string) => number
}

export const DEFAULT_APP_SETTINGS: AppSettings = {
  outputMode: 'same-dir',
  customOutputDir: '',
  theme: 'system',
  officeEngine: 'auto',
  useHwAccel: true,
  maxImageConcurrency: 4,
  maxMediaConcurrency: 1,
  maxDocConcurrency: 2
}

const IMAGE_TASK_TYPES = new Set<TaskType>(['image-convert', 'image-compress', 'image-edit'])
const MEDIA_TASK_TYPES = new Set<TaskType>([
  'video-compress',
  'video-convert',
  'video-extract-audio',
  'audio-convert'
])

export function classifyTaskDomain(type: TaskType): TaskDomain {
  if (IMAGE_TASK_TYPES.has(type)) return 'image'
  if (MEDIA_TASK_TYPES.has(type)) return 'media'
  return 'doc'
}

function defaultGetFileSize(filePath: string): number {
  try {
    return fs.statSync(filePath).size
  } catch {
    return 0
  }
}

function clampConcurrency(value: unknown, fallback: number): number {
  const num = Number(value)
  if (!Number.isFinite(num)) return fallback
  return Math.max(1, Math.min(16, Math.round(num)))
}

function sanitizeSettings(raw: Partial<AppSettings>, base: AppSettings): AppSettings {
  const outputMode =
    raw.outputMode === 'custom-dir' || raw.outputMode === 'same-dir'
      ? raw.outputMode
      : base.outputMode

  const theme =
    raw.theme === 'light' || raw.theme === 'dark' || raw.theme === 'system'
      ? raw.theme
      : base.theme

  const officeEngine =
    raw.officeEngine === 'auto' || raw.officeEngine === 'libreoffice' || raw.officeEngine === 'com'
      ? raw.officeEngine
      : base.officeEngine

  return {
    outputMode,
    customOutputDir:
      typeof raw.customOutputDir === 'string' ? raw.customOutputDir : base.customOutputDir,
    theme,
    officeEngine,
    useHwAccel: typeof raw.useHwAccel === 'boolean' ? raw.useHwAccel : base.useHwAccel,
    maxImageConcurrency: clampConcurrency(
      raw.maxImageConcurrency ?? base.maxImageConcurrency,
      DEFAULT_APP_SETTINGS.maxImageConcurrency
    ),
    maxMediaConcurrency: clampConcurrency(
      raw.maxMediaConcurrency ?? base.maxMediaConcurrency,
      DEFAULT_APP_SETTINGS.maxMediaConcurrency
    ),
    maxDocConcurrency: clampConcurrency(
      raw.maxDocConcurrency ?? base.maxDocConcurrency,
      DEFAULT_APP_SETTINGS.maxDocConcurrency
    )
  }
}

function cloneTask(task: TaskItem): TaskItem {
  return {
    ...task,
    inputPaths: [...task.inputPaths],
    outputPaths: [...task.outputPaths],
    options: { ...task.options }
  }
}

function buildDefaultTitle(req: SubmitTaskRequest): string {
  if (req.title && req.title.trim().length > 0) {
    return req.title.trim()
  }
  const first = path.basename(req.inputPaths[0] ?? '未命名任务')
  if (req.inputPaths.length <= 1) {
    return first
  }
  return `${first} 等 ${req.inputPaths.length} 个文件`
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError'
}

export class TaskManager {
  private readonly settingsPath: string
  private readonly runners: TaskRunners
  private readonly getFileSize: (filePath: string) => number

  private settings: AppSettings
  private tasks: TaskItem[] = []
  private readonly runningByDomain: Record<TaskDomain, number> = {
    image: 0,
    media: 0,
    doc: 0
  }
  private readonly abortControllers = new Map<string, AbortController>()
  private readonly listeners = new Set<(task: TaskItem) => void>()
  private readonly dynamicOfficeEngineTasks = new Set<string>()

  constructor(options: TaskManagerOptions) {
    this.settingsPath = options.settingsPath
    this.runners = options.runners
    this.getFileSize = options.getFileSize ?? defaultGetFileSize
    this.settings = this.loadSettings()
  }

  private loadSettings(): AppSettings {
    try {
      if (fs.existsSync(this.settingsPath)) {
        const rawText = fs.readFileSync(this.settingsPath, 'utf8')
        const parsed = JSON.parse(rawText) as Partial<AppSettings>
        return sanitizeSettings(parsed, DEFAULT_APP_SETTINGS)
      }
    } catch {
      // Fall back to defaults on corrupt settings file
    }
    return { ...DEFAULT_APP_SETTINGS }
  }

  private persistSettings(): void {
    try {
      fs.mkdirSync(path.dirname(this.settingsPath), { recursive: true })
      fs.writeFileSync(this.settingsPath, JSON.stringify(this.settings, null, 2), 'utf8')
    } catch {
      // Persistence failure should not crash task processing
    }
  }

  getSettings(): AppSettings {
    return { ...this.settings }
  }

  saveSettings(partial: Partial<AppSettings>): AppSettings {
    this.settings = sanitizeSettings(partial, this.settings)
    this.persistSettings()
    this.pump()
    return this.getSettings()
  }

  getTasks(): TaskItem[] {
    return this.tasks.map(cloneTask)
  }

  onUpdate(cb: (task: TaskItem) => void): () => void {
    this.listeners.add(cb)
    return () => {
      this.listeners.delete(cb)
    }
  }

  private emit(task: TaskItem): void {
    const snapshot = cloneTask(task)
    for (const listener of this.listeners) {
      try {
        listener(snapshot)
      } catch {
        // Ignore listener errors
      }
    }
  }

  private getConcurrencyLimit(domain: TaskDomain): number {
    switch (domain) {
      case 'image':
        return this.settings.maxImageConcurrency
      case 'media':
        return this.settings.maxMediaConcurrency
      case 'doc':
        return this.settings.maxDocConcurrency
    }
  }

  private resolveOutputDir(req: SubmitTaskRequest): string {
    if (req.outputDir && req.outputDir.trim().length > 0) {
      return req.outputDir.trim()
    }
    if (
      this.settings.outputMode === 'custom-dir' &&
      this.settings.customOutputDir.trim().length > 0
    ) {
      return this.settings.customOutputDir.trim()
    }
    return path.dirname(req.inputPaths[0])
  }

  submitTask(req: SubmitTaskRequest): TaskItem {
    if (!Array.isArray(req.inputPaths) || req.inputPaths.length === 0) {
      throw new Error('至少需要一个输入文件')
    }

    const inputSizeBytes = req.inputPaths.reduce((sum, p) => sum + this.getFileSize(p), 0)
    const outputDir = this.resolveOutputDir(req)
    const options: Record<string, unknown> = { ...(req.options ?? {}) }

    const requestedEngine = options.engine
    const usesGlobalOfficeEngine =
      req.type === 'office-to-pdf' &&
      (requestedEngine === undefined || requestedEngine === this.settings.officeEngine)

    if (usesGlobalOfficeEngine) {
      options.engine = this.settings.officeEngine
    }

    const task: TaskItem = {
      id: crypto.randomUUID(),
      type: req.type,
      title: buildDefaultTitle(req),
      inputPaths: [...req.inputPaths],
      outputPaths: [],
      outputDir,
      status: 'queued',
      progress: 0,
      inputSizeBytes,
      createdAt: Date.now(),
      options
    }

    if (usesGlobalOfficeEngine) {
      this.dynamicOfficeEngineTasks.add(task.id)
    }

    this.tasks.push(task)
    this.emit(task)
    this.pump()
    return cloneTask(task)
  }

  cancelTask(taskId: string): boolean {
    const task = this.tasks.find((t) => t.id === taskId)
    if (!task) return false

    if (task.status === 'queued') {
      task.status = 'cancelled'
      task.stage = '已取消'
      task.finishedAt = Date.now()
      this.emit(task)
      return true
    }

    if (task.status === 'running') {
      const controller = this.abortControllers.get(taskId)
      if (controller && !controller.signal.aborted) {
        controller.abort()
      }
      return true
    }

    return false
  }

  cancelAllActive(): void {
    for (const task of this.tasks) {
      if (task.status === 'queued' || task.status === 'running') {
        this.cancelTask(task.id)
      }
    }
  }

  retryTask(taskId: string): TaskItem {
    const task = this.tasks.find((t) => t.id === taskId)
    if (!task) {
      throw new Error(`任务不存在: ${taskId}`)
    }
    if (task.status === 'queued' || task.status === 'running') {
      throw new Error('只能重试已失败、已取消或已完成的任务')
    }

    task.status = 'queued'
    task.progress = 0
    task.stage = undefined
    task.error = undefined
    task.outputPaths = []
    task.outputSizeBytes = undefined
    task.startedAt = undefined
    task.finishedAt = undefined
    task.inputSizeBytes = task.inputPaths.reduce((sum, p) => sum + this.getFileSize(p), 0)

    if (task.type === 'office-to-pdf' && this.dynamicOfficeEngineTasks.has(task.id)) {
      task.options.engine = this.settings.officeEngine
    }

    this.emit(task)
    this.pump()
    return cloneTask(task)
  }

  clearCompletedTasks(): void {
    const activeIds = new Set<string>()
    this.tasks = this.tasks.filter((t) => {
      const keep = t.status !== 'completed' && t.status !== 'cancelled' && t.status !== 'failed'
      if (keep) activeIds.add(t.id)
      return keep
    })
    for (const id of this.dynamicOfficeEngineTasks) {
      if (!activeIds.has(id)) {
        this.dynamicOfficeEngineTasks.delete(id)
      }
    }
  }

  private pump(): void {
    const domains: TaskDomain[] = ['image', 'media', 'doc']

    for (const domain of domains) {
      const limit = this.getConcurrencyLimit(domain)
      while (this.runningByDomain[domain] < limit) {
        const nextTask = this.tasks.find(
          (t) => t.status === 'queued' && classifyTaskDomain(t.type) === domain
        )
        if (!nextTask) break
        this.startTask(nextTask, domain)
      }
    }
  }

  private startTask(task: TaskItem, domain: TaskDomain): void {
    const controller = new AbortController()
    this.abortControllers.set(task.id, controller)
    this.runningByDomain[domain] += 1

    if (task.type === 'office-to-pdf' && this.dynamicOfficeEngineTasks.has(task.id)) {
      task.options.engine = this.settings.officeEngine
    }

    task.status = 'running'
    task.progress = 0
    task.stage = '准备中'
    task.startedAt = Date.now()
    task.finishedAt = undefined
    task.error = undefined
    this.emit(task)

    const runner = this.runners[domain]
    const settingsSnapshot = this.getSettings()

    const onProgress = (progress: number, stage?: string): void => {
      if (task.status !== 'running') return
      const clamped = Math.max(0, Math.min(100, Math.round(progress)))
      task.progress = clamped
      if (stage !== undefined) {
        task.stage = stage
      }
      this.emit(task)
    }

    Promise.resolve()
      .then(() =>
        runner({
          task: cloneTask(task),
          signal: controller.signal,
          settings: settingsSnapshot,
          onProgress
        })
      )
      .then((result) => {
        if (controller.signal.aborted) {
          task.status = 'cancelled'
          task.stage = '已取消'
        } else {
          task.status = 'completed'
          task.progress = 100
          task.stage = '已完成'
          task.outputPaths = result.outputPaths
          task.outputSizeBytes = result.outputSizeBytes
        }
        task.finishedAt = Date.now()
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted || isAbortError(err)) {
          task.status = 'cancelled'
          task.stage = '已取消'
          task.error = undefined
        } else {
          task.status = 'failed'
          task.stage = '失败'
          task.error = err instanceof Error ? err.message : String(err)
        }
        task.finishedAt = Date.now()
      })
      .finally(() => {
        this.abortControllers.delete(task.id)
        this.runningByDomain[domain] = Math.max(0, this.runningByDomain[domain] - 1)
        this.emit(task)
        this.pump()
      })
  }
}
