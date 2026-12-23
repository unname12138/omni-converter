import fs from 'node:fs'
import path from 'node:path'
import { dialog, ipcMain, shell, type BrowserWindow } from 'electron'
import { IPC_CHANNELS } from '../../shared/channels'
import type {
  AppSettings,
  EnvStatus,
  FileInfo,
  MediaInfoResult,
  PdfInfoResult,
  PdfThumbnailItem,
  SelectFilesOptions,
  SubmitTaskRequest,
  TaskItem
} from '../../shared/types'
import { probeMedia } from '../engines/mediaEngine'
import type { PythonBridge } from '../engines/pythonBridge'
import type { TaskManager } from '../queue/TaskManager'
import {
  detectFfmpegStatus,
  detectLibreOffice,
  detectOfficeCom
} from '../utils/envDetector'

export interface IpcHandlerDeps {
  getMainWindow: () => BrowserWindow | null
  taskManager: TaskManager
  pythonBridge: PythonBridge
}

function inspectFilePaths(paths: string[]): FileInfo[] {
  const results: FileInfo[] = []
  const seen = new Set<string>()

  for (const rawPath of paths) {
    if (typeof rawPath !== 'string') continue
    const trimmed = rawPath.trim()
    if (!trimmed) continue

    const normalized = path.normalize(trimmed)
    if (seen.has(normalized)) continue
    seen.add(normalized)

    try {
      const stat = fs.statSync(normalized)
      if (!stat.isFile()) continue
      results.push({
        path: normalized,
        name: path.basename(normalized),
        ext: path.extname(normalized).toLowerCase().replace(/^\./, ''),
        sizeBytes: stat.size
      })
    } catch {
      // Skip unreadable or missing paths
    }
  }

  return results
}

export function registerIpcHandlers(deps: IpcHandlerDeps): () => void {
  const { getMainWindow, taskManager, pythonBridge } = deps

  ipcMain.handle(
    IPC_CHANNELS.SELECT_FILES,
    async (_event, opts?: SelectFilesOptions): Promise<FileInfo[]> => {
      const win = getMainWindow()
      const properties: Electron.OpenDialogOptions['properties'] =
        opts?.multiple === false ? ['openFile'] : ['openFile', 'multiSelections']

      const dialogOptions: Electron.OpenDialogOptions = {
        properties,
        filters: opts?.filters
      }

      const result = win
        ? await dialog.showOpenDialog(win, dialogOptions)
        : await dialog.showOpenDialog(dialogOptions)

      if (result.canceled || result.filePaths.length === 0) {
        return []
      }
      return inspectFilePaths(result.filePaths)
    }
  )

  ipcMain.handle(IPC_CHANNELS.SELECT_DIRECTORY, async (): Promise<string | null> => {
    const win = getMainWindow()
    const dialogOptions: Electron.OpenDialogOptions = {
      properties: ['openDirectory', 'createDirectory']
    }
    const result = win
      ? await dialog.showOpenDialog(win, dialogOptions)
      : await dialog.showOpenDialog(dialogOptions)

    if (result.canceled || result.filePaths.length === 0) {
      return null
    }
    return result.filePaths[0]
  })

  ipcMain.handle(
    IPC_CHANNELS.INSPECT_FILES,
    async (_event, paths: string[]): Promise<FileInfo[]> => {
      if (!Array.isArray(paths)) return []
      return inspectFilePaths(paths)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.GET_PDF_INFO,
    async (_event, filePath: string): Promise<PdfInfoResult> => {
      return pythonBridge.getPdfInfo(filePath)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.GET_PDF_THUMBNAILS,
    async (
      _event,
      filePath: string,
      pages?: number[],
      width?: number
    ): Promise<PdfThumbnailItem[]> => {
      return pythonBridge.getPdfThumbnails(filePath, pages, width)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.GET_MEDIA_INFO,
    async (_event, filePath: string): Promise<MediaInfoResult> => {
      return probeMedia(filePath)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.SUBMIT_TASK,
    async (_event, req: SubmitTaskRequest): Promise<TaskItem> => {
      return taskManager.submitTask(req)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.CANCEL_TASK,
    async (_event, taskId: string): Promise<boolean> => {
      return taskManager.cancelTask(taskId)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.RETRY_TASK,
    async (_event, taskId: string): Promise<TaskItem> => {
      return taskManager.retryTask(taskId)
    }
  )

  ipcMain.handle(IPC_CHANNELS.CLEAR_COMPLETED_TASKS, async (): Promise<void> => {
    taskManager.clearCompletedTasks()
  })

  ipcMain.handle(IPC_CHANNELS.GET_TASKS, async (): Promise<TaskItem[]> => {
    return taskManager.getTasks()
  })

  ipcMain.handle(IPC_CHANNELS.OPEN_PATH, async (_event, targetPath: string): Promise<void> => {
    if (!targetPath) return
    const errMsg = await shell.openPath(targetPath)
    if (errMsg) {
      throw new Error(errMsg)
    }
  })

  ipcMain.handle(
    IPC_CHANNELS.SHOW_ITEM_IN_FOLDER,
    async (_event, targetPath: string): Promise<void> => {
      if (!targetPath) return
      shell.showItemInFolder(targetPath)
    }
  )

  ipcMain.handle(IPC_CHANNELS.GET_SETTINGS, async (): Promise<AppSettings> => {
    return taskManager.getSettings()
  })

  ipcMain.handle(
    IPC_CHANNELS.SAVE_SETTINGS,
    async (_event, partial: Partial<AppSettings>): Promise<AppSettings> => {
      return taskManager.saveSettings(partial ?? {})
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.GET_ENV_STATUS,
    async (_event, refresh = false): Promise<EnvStatus> => {
      const [ffmpeg, sidecarHealth] = await Promise.all([
        detectFfmpegStatus(Boolean(refresh)),
        pythonBridge
          .ensureReady()
          .catch(() => {})
          .then(() => pythonBridge.getHealth())
      ])

      const localLibreOffice = detectLibreOffice()
      const localOfficeCom = detectOfficeCom()

      return {
        ffmpeg,
        pythonSidecar: {
          available: sidecarHealth.available,
          port: sidecarHealth.port,
          version: sidecarHealth.python
            ? sidecarHealth.version
              ? `Python ${sidecarHealth.python} (Sidecar v${sidecarHealth.version})`
              : `Python ${sidecarHealth.python}`
            : sidecarHealth.version,
          error: sidecarHealth.error
        },
        libreOffice: localLibreOffice.available
          ? localLibreOffice
          : sidecarHealth.libreoffice ?? localLibreOffice,
        officeCom: localOfficeCom.available
          ? localOfficeCom
          : sidecarHealth.com ?? localOfficeCom
      }
    }
  )

  const unsubscribeTasks = taskManager.onUpdate((task) => {
    const win = getMainWindow()
    if (win && !win.isDestroyed()) {
      win.webContents.send(IPC_CHANNELS.TASK_UPDATE, task)
    }
  })

  const handlerChannels = [
    IPC_CHANNELS.SELECT_FILES,
    IPC_CHANNELS.SELECT_DIRECTORY,
    IPC_CHANNELS.INSPECT_FILES,
    IPC_CHANNELS.GET_PDF_INFO,
    IPC_CHANNELS.GET_PDF_THUMBNAILS,
    IPC_CHANNELS.GET_MEDIA_INFO,
    IPC_CHANNELS.SUBMIT_TASK,
    IPC_CHANNELS.CANCEL_TASK,
    IPC_CHANNELS.RETRY_TASK,
    IPC_CHANNELS.CLEAR_COMPLETED_TASKS,
    IPC_CHANNELS.GET_TASKS,
    IPC_CHANNELS.OPEN_PATH,
    IPC_CHANNELS.SHOW_ITEM_IN_FOLDER,
    IPC_CHANNELS.GET_SETTINGS,
    IPC_CHANNELS.SAVE_SETTINGS,
    IPC_CHANNELS.GET_ENV_STATUS
  ]

  return () => {
    unsubscribeTasks()
    for (const channel of handlerChannels) {
      ipcMain.removeHandler(channel)
    }
  }
}
