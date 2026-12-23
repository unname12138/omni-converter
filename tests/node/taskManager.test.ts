import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { TaskItem } from '../../src/shared/types'
import {
  DEFAULT_APP_SETTINGS,
  TaskManager,
  classifyTaskDomain,
  type TaskRunnerContext,
  type TaskRunnerResult
} from '../../src/main/queue/TaskManager'

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (err: unknown) => void
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (err: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const start = Date.now()
  return new Promise((resolve, reject) => {
    const tick = (): void => {
      if (predicate()) {
        resolve()
        return
      }
      if (Date.now() - start > timeoutMs) {
        reject(new Error('waitFor timed out'))
        return
      }
      setTimeout(tick, 10)
    }
    tick()
  })
}

describe('TaskManager', () => {
  let tempDir: string
  let settingsPath: string

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-tm-test-'))
    settingsPath = path.join(tempDir, 'settings.json')
  })

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true })
  })

  it('classifies task domains correctly', () => {
    expect(classifyTaskDomain('image-convert')).toBe('image')
    expect(classifyTaskDomain('image-compress')).toBe('image')
    expect(classifyTaskDomain('image-edit')).toBe('image')
    expect(classifyTaskDomain('video-compress')).toBe('media')
    expect(classifyTaskDomain('video-convert')).toBe('media')
    expect(classifyTaskDomain('video-extract-audio')).toBe('media')
    expect(classifyTaskDomain('audio-convert')).toBe('media')
    expect(classifyTaskDomain('pdf-to-word')).toBe('doc')
    expect(classifyTaskDomain('office-to-pdf')).toBe('doc')
    expect(classifyTaskDomain('pdf-encrypt')).toBe('doc')
  })

  it('enforces domain-partitioned concurrency limits independently', async () => {
    const active = { image: 0, media: 0, doc: 0 }
    const peak = { image: 0, media: 0, doc: 0 }
    const pending: Record<'image' | 'media' | 'doc', Deferred<TaskRunnerResult>[]> = {
      image: [],
      media: [],
      doc: []
    }

    const makeRunner = (domain: 'image' | 'media' | 'doc') => async (): Promise<TaskRunnerResult> => {
      active[domain] += 1
      peak[domain] = Math.max(peak[domain], active[domain])
      const d = createDeferred<TaskRunnerResult>()
      pending[domain].push(d)
      try {
        return await d.promise
      } finally {
        active[domain] -= 1
      }
    }

    const tm = new TaskManager({
      settingsPath,
      runners: {
        image: makeRunner('image'),
        media: makeRunner('media'),
        doc: makeRunner('doc')
      },
      getFileSize: () => 100
    })

    tm.saveSettings({
      maxImageConcurrency: 2,
      maxMediaConcurrency: 1,
      maxDocConcurrency: 2
    })

    // Submit 4 image, 2 media, 3 doc tasks
    for (let i = 0; i < 4; i++) {
      tm.submitTask({ type: 'image-convert', inputPaths: [`C:\\in\\img${i}.png`], options: {} })
    }
    for (let i = 0; i < 2; i++) {
      tm.submitTask({ type: 'video-compress', inputPaths: [`C:\\in\\vid${i}.mp4`], options: {} })
    }
    for (let i = 0; i < 3; i++) {
      tm.submitTask({ type: 'pdf-to-word', inputPaths: [`C:\\in\\doc${i}.pdf`], options: {} })
    }

    await waitFor(
      () => active.image === 2 && active.media === 1 && active.doc === 2
    )

    expect(peak.image).toBe(2)
    expect(peak.media).toBe(1)
    expect(peak.doc).toBe(2)

    // Complete all batches cleanly
    while (tm.getTasks().some((t) => t.status === 'queued' || t.status === 'running')) {
      for (const domain of ['image', 'media', 'doc'] as const) {
        while (pending[domain].length > 0) {
          const d = pending[domain].shift()!
          d.resolve({ outputPaths: ['C:\\out\\done'], outputSizeBytes: 50 })
        }
      }
      await new Promise((r) => setTimeout(r, 15))
    }

    expect(peak.image).toBe(2)
    expect(peak.media).toBe(1)
    expect(peak.doc).toBe(2)
    expect(tm.getTasks().every((t) => t.status === 'completed')).toBe(true)
  })

  it('resolves outputDir for same-dir, custom-dir, and explicit override, and aggregates input size', () => {
    const fileSizes = new Map<string, number>([
      [path.join(tempDir, 'a.pdf'), 1200],
      [path.join(tempDir, 'b.pdf'), 800]
    ])

    const tm = new TaskManager({
      settingsPath,
      runners: {
        image: async () => ({ outputPaths: [], outputSizeBytes: 0 }),
        media: async () => ({ outputPaths: [], outputSizeBytes: 0 }),
        doc: async () => ({ outputPaths: [], outputSizeBytes: 0 })
      },
      getFileSize: (p) => fileSizes.get(p) ?? 0
    })

    const fileA = path.join(tempDir, 'a.pdf')
    const fileB = path.join(tempDir, 'b.pdf')
    const customDir = path.join(tempDir, 'custom-out')
    const explicitDir = path.join(tempDir, 'explicit-out')

    // same-dir (default)
    const t1 = tm.submitTask({
      type: 'pdf-merge',
      inputPaths: [fileA, fileB],
      options: {}
    })
    expect(t1.outputDir).toBe(tempDir)
    expect(t1.inputSizeBytes).toBe(2000)

    // custom-dir
    tm.saveSettings({ outputMode: 'custom-dir', customOutputDir: customDir })
    const t2 = tm.submitTask({
      type: 'office-to-pdf',
      inputPaths: [fileA],
      options: {}
    })
    expect(t2.outputDir).toBe(customDir)
    expect(t2.options.engine).toBe(DEFAULT_APP_SETTINGS.officeEngine)

    // explicit override + explicit office engine preserved
    const t3 = tm.submitTask({
      type: 'office-to-pdf',
      inputPaths: [fileA],
      outputDir: explicitDir,
      options: { engine: 'libreoffice' }
    })
    expect(t3.outputDir).toBe(explicitDir)
    expect(t3.options.engine).toBe('libreoffice')
  })

  it('supports cancelling queued and running tasks, retrying failed tasks, and clearing completed tasks', async () => {
    let attempts = 0
    const firstRunStarted = createDeferred<void>()
    const updates: TaskItem[] = []

    const tm = new TaskManager({
      settingsPath,
      runners: {
        image: async ({ task, signal, onProgress }: TaskRunnerContext) => {
          attempts += 1
          if (task.title === 'will-cancel') {
            firstRunStarted.resolve()
            return new Promise<TaskRunnerResult>((_resolve, reject) => {
              signal.addEventListener('abort', () => {
                const err = new Error('Task cancelled')
                err.name = 'AbortError'
                reject(err)
              })
            })
          }
          if (task.title === 'flaky' && attempts <= 2) {
            throw new Error('transient error')
          }
          onProgress(50, 'halfway')
          return { outputPaths: [path.join(tempDir, 'ok.png')], outputSizeBytes: 42 }
        },
        media: async () => ({ outputPaths: [], outputSizeBytes: 0 }),
        doc: async () => ({ outputPaths: [], outputSizeBytes: 0 })
      },
      getFileSize: () => 100
    })

    tm.onUpdate((t) => updates.push(t))
    tm.saveSettings({ maxImageConcurrency: 1 })

    const tCancel = tm.submitTask({
      type: 'image-convert',
      title: 'will-cancel',
      inputPaths: ['C:\\in\\1.png'],
      options: {}
    })
    const tQueuedCancel = tm.submitTask({
      type: 'image-convert',
      title: 'queued-cancel',
      inputPaths: ['C:\\in\\2.png'],
      options: {}
    })
    const tFlaky = tm.submitTask({
      type: 'image-convert',
      title: 'flaky',
      inputPaths: ['C:\\in\\3.png'],
      options: {}
    })

    // Cancel queued task before it starts
    expect(tm.cancelTask(tQueuedCancel.id)).toBe(true)

    await firstRunStarted.promise
    // Cancel running task
    expect(tm.cancelTask(tCancel.id)).toBe(true)

    await waitFor(() => {
      const tasks = tm.getTasks()
      const flaky = tasks.find((t) => t.id === tFlaky.id)
      const running = tasks.find((t) => t.id === tCancel.id)
      return running?.status === 'cancelled' && flaky?.status === 'failed'
    })

    expect(tm.getTasks().find((t) => t.id === tQueuedCancel.id)?.status).toBe('cancelled')
    expect(tm.getTasks().find((t) => t.id === tFlaky.id)?.error).toBe('transient error')

    // Retry flaky task -> succeeds
    tm.retryTask(tFlaky.id)
    await waitFor(() => tm.getTasks().find((t) => t.id === tFlaky.id)?.status === 'completed')

    const completed = tm.getTasks().find((t) => t.id === tFlaky.id)!
    expect(completed.progress).toBe(100)
    expect(completed.outputSizeBytes).toBe(42)

    // Verify clearCompletedTasks clears all non-active tasks
    tm.clearCompletedTasks()
    expect(tm.getTasks()).toHaveLength(0)
    expect(updates.length).toBeGreaterThan(0)
  })

  it('persists AppSettings to disk and reloads them cleanly', () => {
    const tm1 = new TaskManager({
      settingsPath,
      runners: {
        image: async () => ({ outputPaths: [], outputSizeBytes: 0 }),
        media: async () => ({ outputPaths: [], outputSizeBytes: 0 }),
        doc: async () => ({ outputPaths: [], outputSizeBytes: 0 })
      }
    })

    expect(tm1.getSettings()).toEqual(DEFAULT_APP_SETTINGS)

    tm1.saveSettings({
      outputMode: 'custom-dir',
      customOutputDir: 'D:\\Exports',
      theme: 'dark',
      officeEngine: 'libreoffice',
      useHwAccel: false,
      maxImageConcurrency: 6,
      maxMediaConcurrency: 2,
      maxDocConcurrency: 3
    })

    expect(fs.existsSync(settingsPath)).toBe(true)

    const tm2 = new TaskManager({
      settingsPath,
      runners: {
        image: async () => ({ outputPaths: [], outputSizeBytes: 0 }),
        media: async () => ({ outputPaths: [], outputSizeBytes: 0 }),
        doc: async () => ({ outputPaths: [], outputSizeBytes: 0 })
      }
    })

    expect(tm2.getSettings()).toEqual({
      outputMode: 'custom-dir',
      customOutputDir: 'D:\\Exports',
      theme: 'dark',
      officeEngine: 'libreoffice',
      useHwAccel: false,
      maxImageConcurrency: 6,
      maxMediaConcurrency: 2,
      maxDocConcurrency: 3
    })
  })

  it('re-reads updated settings.officeEngine when retrying office-to-pdf tasks without an explicit override', async () => {
    const observedEngines: Record<string, unknown[]> = {}
    let shouldFail = true

    const tm = new TaskManager({
      settingsPath,
      runners: {
        image: async () => ({ outputPaths: [], outputSizeBytes: 0 }),
        media: async () => ({ outputPaths: [], outputSizeBytes: 0 }),
        doc: async ({ task }) => {
          const list = observedEngines[task.title] ?? []
          list.push(task.options.engine)
          observedEngines[task.title] = list
          if (shouldFail) {
            throw new Error('office engine failed')
          }
          return { outputPaths: [path.join(tempDir, `${task.title}.pdf`)], outputSizeBytes: 128 }
        }
      },
      getFileSize: () => 100
    })

    // Default officeEngine is 'auto'
    const tDefaultOmitted = tm.submitTask({
      type: 'office-to-pdf',
      title: 'omitted-engine',
      inputPaths: ['C:\\in\\a.docx'],
      options: {}
    })
    const tAuto = tm.submitTask({
      type: 'office-to-pdf',
      title: 'auto-engine',
      inputPaths: ['C:\\in\\b.docx'],
      options: { engine: 'auto' }
    })
    const tExplicit = tm.submitTask({
      type: 'office-to-pdf',
      title: 'explicit-com',
      inputPaths: ['C:\\in\\c.docx'],
      options: { engine: 'com' }
    })

    await waitFor(() =>
      [tDefaultOmitted.id, tAuto.id, tExplicit.id].every(
        (id) => tm.getTasks().find((t) => t.id === id)?.status === 'failed'
      )
    )

    expect(observedEngines['omitted-engine']).toEqual(['auto'])
    expect(observedEngines['auto-engine']).toEqual(['auto'])
    expect(observedEngines['explicit-com']).toEqual(['com'])

    // User changes global officeEngine setting to 'libreoffice' and retries all three
    shouldFail = false
    tm.saveSettings({ officeEngine: 'libreoffice' })

    const retriedOmitted = tm.retryTask(tDefaultOmitted.id)
    const retriedAuto = tm.retryTask(tAuto.id)
    const retriedExplicit = tm.retryTask(tExplicit.id)

    expect(retriedOmitted.options.engine).toBe('libreoffice')
    expect(retriedAuto.options.engine).toBe('libreoffice')
    expect(retriedExplicit.options.engine).toBe('com')

    await waitFor(() =>
      [tDefaultOmitted.id, tAuto.id, tExplicit.id].every(
        (id) => tm.getTasks().find((t) => t.id === id)?.status === 'completed'
      )
    )

    expect(observedEngines['omitted-engine']).toEqual(['auto', 'libreoffice'])
    expect(observedEngines['auto-engine']).toEqual(['auto', 'libreoffice'])
    expect(observedEngines['explicit-com']).toEqual(['com', 'com'])
  })
})
