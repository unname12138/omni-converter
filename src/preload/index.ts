import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron'
import { IPC_CHANNELS } from '@shared/channels'
import type {
  AppSettings,
  EnvStatus,
  FileInfo,
  MediaInfoResult,
  OmniConvertAPI,
  PdfInfoResult,
  PdfThumbnailItem,
  SelectFilesOptions,
  SubmitTaskRequest,
  TaskItem
} from '@shared/types'

const api: OmniConvertAPI = {
  getPathForFile(file: File): string {
    return webUtils.getPathForFile(file)
  },

  selectFiles(opts?: SelectFilesOptions): Promise<FileInfo[]> {
    return ipcRenderer.invoke(IPC_CHANNELS.SELECT_FILES, opts)
  },

  selectDirectory(): Promise<string | null> {
    return ipcRenderer.invoke(IPC_CHANNELS.SELECT_DIRECTORY)
  },

  inspectFiles(paths: string[]): Promise<FileInfo[]> {
    return ipcRenderer.invoke(IPC_CHANNELS.INSPECT_FILES, paths)
  },

  getPdfInfo(filePath: string): Promise<PdfInfoResult> {
    return ipcRenderer.invoke(IPC_CHANNELS.GET_PDF_INFO, filePath)
  },

  getPdfThumbnails(
    filePath: string,
    pages?: number[],
    width?: number
  ): Promise<PdfThumbnailItem[]> {
    return ipcRenderer.invoke(IPC_CHANNELS.GET_PDF_THUMBNAILS, filePath, pages, width)
  },

  getMediaInfo(filePath: string): Promise<MediaInfoResult> {
    return ipcRenderer.invoke(IPC_CHANNELS.GET_MEDIA_INFO, filePath)
  },

  submitTask(req: SubmitTaskRequest): Promise<TaskItem> {
    return ipcRenderer.invoke(IPC_CHANNELS.SUBMIT_TASK, req)
  },

  cancelTask(taskId: string): Promise<boolean> {
    return ipcRenderer.invoke(IPC_CHANNELS.CANCEL_TASK, taskId)
  },

  retryTask(taskId: string): Promise<TaskItem> {
    return ipcRenderer.invoke(IPC_CHANNELS.RETRY_TASK, taskId)
  },

  clearCompletedTasks(): Promise<void> {
    return ipcRenderer.invoke(IPC_CHANNELS.CLEAR_COMPLETED_TASKS)
  },

  getTasks(): Promise<TaskItem[]> {
    return ipcRenderer.invoke(IPC_CHANNELS.GET_TASKS)
  },

  onTaskUpdate(cb: (task: TaskItem) => void): () => void {
    const listener = (_event: IpcRendererEvent, task: TaskItem): void => {
      cb(task)
    }
    ipcRenderer.on(IPC_CHANNELS.TASK_UPDATE, listener)
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.TASK_UPDATE, listener)
    }
  },

  openPath(targetPath: string): Promise<void> {
    return ipcRenderer.invoke(IPC_CHANNELS.OPEN_PATH, targetPath)
  },

  showItemInFolder(targetPath: string): Promise<void> {
    return ipcRenderer.invoke(IPC_CHANNELS.SHOW_ITEM_IN_FOLDER, targetPath)
  },

  getSettings(): Promise<AppSettings> {
    return ipcRenderer.invoke(IPC_CHANNELS.GET_SETTINGS)
  },

  saveSettings(partial: Partial<AppSettings>): Promise<AppSettings> {
    return ipcRenderer.invoke(IPC_CHANNELS.SAVE_SETTINGS, partial)
  },

  getEnvStatus(refresh?: boolean): Promise<EnvStatus> {
    return ipcRenderer.invoke(IPC_CHANNELS.GET_ENV_STATUS, refresh)
  }
}

contextBridge.exposeInMainWorld('api', api)
