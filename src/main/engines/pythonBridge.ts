import { spawn, execFile, type ChildProcessByStdio } from 'node:child_process'
import type { Readable } from 'node:stream'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { createInterface } from 'node:readline'
import type { PdfInfoResult, PdfThumbnailItem } from '../../shared/types'

export interface PythonBridgeOptions {
  projectRoot?: string
  isPackaged?: boolean
  resourcesPath?: string
  startTimeoutMs?: number
}

export interface SidecarHealthResult {
  available: boolean
  port?: number
  version?: string
  python?: string
  libreoffice?: { available: boolean; path?: string; version?: string }
  com?: { available: boolean; provider: 'ms-office' | 'wps' | 'none' }
  error?: string
}

interface ReadyMessage {
  ready: true
  port: number
  pid?: number
}

interface NdjsonProgressEvent {
  event: 'progress'
  progress: number
  stage?: string
}

interface NdjsonDoneEvent {
  event: 'done'
  output_paths: string[]
  output_size_bytes: number
}

interface NdjsonErrorEvent {
  event: 'error'
  message?: string
  cancelled?: boolean
}

type NdjsonEvent = NdjsonProgressEvent | NdjsonDoneEvent | NdjsonErrorEvent

function createAbortError(message = 'Task cancelled'): Error {
  const err = new Error(message)
  err.name = 'AbortError'
  return err
}

function killProcessTree(pid: number | undefined): Promise<void> {
  if (!pid || pid <= 0) return Promise.resolve()
  return new Promise((resolve) => {
    if (process.platform === 'win32') {
      execFile(
        'taskkill',
        ['/PID', String(pid), '/T', '/F'],
        { windowsHide: true, timeout: 8000 },
        () => resolve()
      )
    } else {
      try {
        process.kill(pid, 'SIGKILL')
      } catch {
        // Process already exited
      }
      resolve()
    }
  })
}

export class PythonBridge {
  private readonly projectRoot: string
  private readonly isPackaged: boolean
  private readonly resourcesPath: string
  private readonly startTimeoutMs: number

  private child: ChildProcessByStdio<null, Readable, Readable> | null = null
  private childPid: number | undefined
  private port: number | null = null
  private token = ''
  private readyPromise: Promise<void> | null = null
  private stopping = false
  private stderrTail = ''
  private lastError: string | undefined

  constructor(options: PythonBridgeOptions = {}) {
    this.projectRoot = options.projectRoot ?? path.resolve(__dirname, '../..')
    this.isPackaged = options.isPackaged ?? false
    this.resourcesPath = options.resourcesPath ?? process.resourcesPath ?? ''
    this.startTimeoutMs = options.startTimeoutMs ?? 30000
  }

  private get baseUrl(): string {
    if (!this.port) {
      throw new Error('Python sidecar is not ready')
    }
    return `http://127.0.0.1:${this.port}`
  }

  private resolveLaunchCommand(): { command: string; args: string[]; cwd: string } {
    if (this.isPackaged) {
      const exePath = path.join(
        this.resourcesPath,
        'sidecar',
        'omni-doc-engine',
        process.platform === 'win32' ? 'omni-doc-engine.exe' : 'omni-doc-engine'
      )
      return {
        command: exePath,
        args: ['--port', '0'],
        cwd: path.dirname(exePath)
      }
    }

    const scriptPath = path.join(this.projectRoot, 'python', 'server.py')
    const venvPython =
      process.platform === 'win32'
        ? path.join(this.projectRoot, 'python', '.venv', 'Scripts', 'python.exe')
        : path.join(this.projectRoot, 'python', '.venv', 'bin', 'python')

    const command = fs.existsSync(venvPython)
      ? venvPython
      : process.platform === 'win32'
        ? 'python'
        : 'python3'

    return {
      command,
      args: [scriptPath, '--port', '0'],
      cwd: path.dirname(scriptPath)
    }
  }

  async start(): Promise<void> {
    if (this.port !== null && this.child && this.child.exitCode === null) {
      return
    }
    if (this.readyPromise) {
      return this.readyPromise
    }

    this.stopping = false
    this.stderrTail = ''
    this.lastError = undefined
    this.token = crypto.randomBytes(32).toString('hex')

    const { command, args, cwd } = this.resolveLaunchCommand()
    if (this.isPackaged && !fs.existsSync(command)) {
      this.lastError = `Sidecar executable not found: ${command}`
      throw new Error(this.lastError)
    }

    this.readyPromise = new Promise<void>((resolve, reject) => {
      let settled = false

      const finishReject = (err: Error): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        this.lastError = err.message
        this.readyPromise = null
        reject(err)
      }

      const finishResolve = (ready: ReadyMessage): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        this.port = ready.port
        this.childPid = ready.pid ?? child.pid
        this.lastError = undefined
        resolve()
      }

      let child: ChildProcessByStdio<null, Readable, Readable>
      try {
        child = spawn(command, args, {
          cwd,
          shell: false,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
          env: {
            ...process.env,
            PYTHONUTF8: '1',
            PYTHONIOENCODING: 'utf-8',
            OMNI_TOKEN: this.token
          }
        })
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        finishReject(new Error(`Failed to spawn Python sidecar: ${msg}`))
        return
      }

      this.child = child
      this.childPid = child.pid

      const timer = setTimeout(() => {
        const detail = this.stderrTail.trim() ? ` | stderr: ${this.stderrTail.trim()}` : ''
        void this.stop()
        finishReject(
          new Error(`Python sidecar startup timed out after ${this.startTimeoutMs}ms${detail}`)
        )
      }, this.startTimeoutMs)

      child.stderr.on('data', (chunk: Buffer) => {
        this.stderrTail = (this.stderrTail + chunk.toString('utf8')).slice(-8192)
      })

      const rl = createInterface({ input: child.stdout })
      rl.on('line', (line) => {
        const trimmed = line.trim()
        if (!trimmed || settled) return
        try {
          const parsed = JSON.parse(trimmed) as Partial<ReadyMessage>
          if (parsed.ready === true && typeof parsed.port === 'number' && parsed.port > 0) {
            finishResolve({ ready: true, port: parsed.port, pid: parsed.pid })
          }
        } catch {
          // Ignore non-JSON startup chatter
        }
      })

      child.once('error', (err) => {
        this.port = null
        this.child = null
        this.childPid = undefined
        finishReject(new Error(`Python sidecar process error: ${err.message}`))
      })

      child.once('exit', (code, signal) => {
        rl.close()
        const wasReady = this.port !== null
        this.port = null
        this.child = null
        this.childPid = undefined
        this.readyPromise = null
        if (!settled) {
          const detail = this.stderrTail.trim() ? ` | stderr: ${this.stderrTail.trim()}` : ''
          finishReject(
            new Error(
              `Python sidecar exited before ready (code=${code}, signal=${signal})${detail}`
            )
          )
        } else if (!this.stopping && wasReady) {
          this.lastError = `Python sidecar exited unexpectedly (code=${code}, signal=${signal})`
        }
      })
    })

    return this.readyPromise
  }

  async ensureReady(): Promise<void> {
    if (this.port !== null && this.child && this.child.exitCode === null) {
      return
    }
    await this.start()
  }

  async stop(): Promise<void> {
    this.stopping = true
    const pid = this.childPid ?? this.child?.pid
    const child = this.child
    this.child = null
    this.childPid = undefined
    this.port = null
    this.readyPromise = null

    if (pid) {
      await killProcessTree(pid)
    } else if (child && child.exitCode === null) {
      try {
        child.kill()
      } catch {
        // Ignore
      }
    }
  }

  private authHeaders(extra?: Record<string, string>): Record<string, string> {
    return {
      'Content-Type': 'application/json',
      'X-Omni-Token': this.token,
      ...extra
    }
  }

  private async postJson<T>(endpoint: string, body: Record<string, unknown>): Promise<T> {
    await this.ensureReady()
    const res = await fetch(`${this.baseUrl}${endpoint}`, {
      method: 'POST',
      headers: this.authHeaders(),
      body: JSON.stringify(body)
    })

    if (!res.ok) {
      let detail = `HTTP ${res.status}`
      try {
        const errData = (await res.json()) as { detail?: string }
        if (errData?.detail) detail = errData.detail
      } catch {
        const text = await res.text().catch(() => '')
        if (text) detail = text
      }
      throw new Error(detail)
    }

    return (await res.json()) as T
  }

  async getHealth(): Promise<SidecarHealthResult> {
    if (!this.port || !this.child || this.child.exitCode !== null) {
      return {
        available: false,
        error: this.lastError ?? 'Python sidecar is not running'
      }
    }

    try {
      const controller = new AbortController()
      const timeout = setTimeout(() => controller.abort(), 5000)
      try {
        const res = await fetch(`${this.baseUrl}/health`, {
          method: 'GET',
          signal: controller.signal
        })
        if (!res.ok) {
          return {
            available: false,
            port: this.port,
            error: `Health check failed: HTTP ${res.status}`
          }
        }
        const data = (await res.json()) as {
          status?: string
          version?: string
          python?: string
          libreoffice?: { available: boolean; path?: string; version?: string }
          com?: { available: boolean; provider: 'ms-office' | 'wps' | 'none' }
        }
        const version =
          typeof data.version === 'string' && data.version.trim() ? data.version.trim() : undefined
        const python =
          typeof data.python === 'string' && data.python.trim() ? data.python.trim() : undefined
        return {
          available: data.status === 'ok',
          port: this.port,
          version,
          python,
          libreoffice: data.libreoffice,
          com: data.com
        }
      } finally {
        clearTimeout(timeout)
      }
    } catch (err) {
      return {
        available: false,
        port: this.port ?? undefined,
        error: err instanceof Error ? err.message : String(err)
      }
    }
  }

  async getPdfInfo(filePath: string, password?: string): Promise<PdfInfoResult> {
    const raw = await this.postJson<{
      page_count: number
      is_encrypted: boolean
      pages: { page_number: number; width: number; height: number }[]
    }>('/pdf/info', {
      file_path: filePath,
      password: password ?? null
    })

    return {
      pageCount: raw.page_count,
      isEncrypted: raw.is_encrypted,
      pages: (raw.pages ?? []).map((p) => ({
        pageNumber: p.page_number,
        width: p.width,
        height: p.height
      }))
    }
  }

  async getPdfThumbnails(
    filePath: string,
    pages?: number[],
    width = 200,
    password?: string
  ): Promise<PdfThumbnailItem[]> {
    const raw = await this.postJson<{
      thumbnails: { page_number: number; data_url: string }[]
    }>('/pdf/thumbnails', {
      file_path: filePath,
      pages: pages ?? null,
      width,
      password: password ?? null
    })

    return (raw.thumbnails ?? []).map((item) => ({
      pageNumber: item.page_number,
      dataUrl: item.data_url
    }))
  }

  async convertHeicToPng(inputPath: string, outputPath: string): Promise<void> {
    await this.postJson<{ ok: boolean }>('/image/heic-to-png', {
      input_path: inputPath,
      output_path: outputPath
    })
  }

  async cancelRemoteTask(taskId: string): Promise<void> {
    if (!this.port) return
    try {
      await fetch(`${this.baseUrl}/tasks/cancel/${encodeURIComponent(taskId)}`, {
        method: 'POST',
        headers: this.authHeaders()
      })
    } catch {
      // Best-effort cancellation
    }
  }

  async runTask(
    taskId: string,
    type: string,
    inputPaths: string[],
    outputDir: string,
    options: Record<string, unknown>,
    onProgress?: (progress: number, stage?: string) => void,
    signal?: AbortSignal
  ): Promise<{ outputPaths: string[]; outputSizeBytes: number }> {
    if (signal?.aborted) {
      throw createAbortError()
    }

    await this.ensureReady()

    if (signal?.aborted) {
      throw createAbortError()
    }

    const fetchController = new AbortController()
    let abortedByCaller = false

    const handleAbort = (): void => {
      abortedByCaller = true
      void this.cancelRemoteTask(taskId)
      fetchController.abort()
    }

    signal?.addEventListener('abort', handleAbort, { once: true })

    try {
      const res = await fetch(`${this.baseUrl}/tasks/run`, {
        method: 'POST',
        headers: this.authHeaders(),
        body: JSON.stringify({
          task_id: taskId,
          type,
          input_paths: inputPaths,
          output_dir: outputDir,
          options
        }),
        signal: fetchController.signal
      })

      if (!res.ok) {
        let detail = `HTTP ${res.status}`
        try {
          const errData = (await res.json()) as { detail?: string }
          if (errData?.detail) detail = errData.detail
        } catch {
          const text = await res.text().catch(() => '')
          if (text) detail = text
        }
        throw new Error(detail)
      }

      if (!res.body) {
        throw new Error('Python sidecar returned an empty response body')
      }

      const reader = res.body.getReader()
      const decoder = new TextDecoder('utf-8')
      let buffer = ''
      let doneResult: { outputPaths: string[]; outputSizeBytes: number } | null = null

      const processLine = (line: string): void => {
        const trimmed = line.trim()
        if (!trimmed) return
        let evt: NdjsonEvent
        try {
          evt = JSON.parse(trimmed) as NdjsonEvent
        } catch {
          return
        }

        if (evt.event === 'progress') {
          onProgress?.(evt.progress, evt.stage)
        } else if (evt.event === 'done') {
          doneResult = {
            outputPaths: evt.output_paths ?? [],
            outputSizeBytes: evt.output_size_bytes ?? 0
          }
        } else if (evt.event === 'error') {
          if (evt.cancelled || abortedByCaller) {
            throw createAbortError(evt.message || 'Task cancelled')
          }
          throw new Error(evt.message || 'Document task failed')
        }
      }

      while (true) {
        const { value, done } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split(/\r?\n/)
        buffer = lines.pop() ?? ''
        for (const line of lines) {
          processLine(line)
        }
      }

      buffer += decoder.decode()
      if (buffer.trim()) {
        processLine(buffer)
      }

      if (abortedByCaller || signal?.aborted) {
        throw createAbortError()
      }

      if (!doneResult) {
        throw new Error('Document task stream ended unexpectedly without completion event')
      }

      return doneResult
    } catch (err) {
      if (abortedByCaller || signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
        throw createAbortError()
      }
      throw err
    } finally {
      signal?.removeEventListener('abort', handleAbort)
    }
  }
}
