export type TaskType =
  | 'pdf-to-word'
  | 'pdf-to-excel'
  | 'pdf-to-ppt'
  | 'pdf-to-images'
  | 'pdf-to-txt'
  | 'office-to-pdf'
  | 'images-to-pdf'
  | 'pdf-merge'
  | 'pdf-split'
  | 'pdf-organize'
  | 'pdf-compress'
  | 'pdf-watermark'
  | 'pdf-encrypt'
  | 'pdf-decrypt'
  | 'image-convert'
  | 'image-compress'
  | 'image-edit'
  | 'video-compress'
  | 'video-convert'
  | 'video-extract-audio'
  | 'audio-convert'

export type TaskStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled'

export interface TaskItem {
  id: string
  type: TaskType
  title: string
  inputPaths: string[]
  outputPaths: string[]
  outputDir: string
  status: TaskStatus
  progress: number
  stage?: string
  inputSizeBytes: number
  outputSizeBytes?: number
  error?: string
  createdAt: number
  startedAt?: number
  finishedAt?: number
  options: Record<string, unknown>
}

export interface SubmitTaskRequest {
  type: TaskType
  title?: string
  inputPaths: string[]
  outputDir?: string
  options: Record<string, unknown>
}

export interface FileInfo {
  path: string
  name: string
  ext: string
  sizeBytes: number
}

export interface PdfPageInfo {
  pageNumber: number
  width: number
  height: number
}

export interface PdfInfoResult {
  pageCount: number
  isEncrypted: boolean
  pages: PdfPageInfo[]
}

export interface PdfThumbnailItem {
  pageNumber: number
  dataUrl: string
}

export interface MediaInfoResult {
  durationSec: number
  width?: number
  height?: number
  fps?: number
  videoCodec?: string
  audioCodec?: string
  bitrate?: number
  sizeBytes: number
}

export interface AppSettings {
  outputMode: 'same-dir' | 'custom-dir'
  customOutputDir: string
  theme: 'system' | 'light' | 'dark'
  officeEngine: 'auto' | 'libreoffice' | 'com'
  useHwAccel: boolean
  maxImageConcurrency: number
  maxMediaConcurrency: number
  maxDocConcurrency: number
}

export interface EnvStatus {
  ffmpeg: {
    available: boolean
    path?: string
    version?: string
    hwEncoders: string[]
    preferredH264Encoder: string
    preferredH265Encoder: string
  }
  pythonSidecar: {
    available: boolean
    port?: number
    version?: string
    error?: string
  }
  libreOffice: {
    available: boolean
    path?: string
    version?: string
  }
  officeCom: {
    available: boolean
    provider: 'ms-office' | 'wps' | 'none'
  }
}

export interface SelectFilesOptions {
  filters?: { name: string; extensions: string[] }[]
  multiple?: boolean
}

export interface OmniConvertAPI {
  getPathForFile(file: File): string
  selectFiles(opts?: SelectFilesOptions): Promise<FileInfo[]>
  selectDirectory(): Promise<string | null>
  inspectFiles(paths: string[]): Promise<FileInfo[]>
  getPdfInfo(filePath: string): Promise<PdfInfoResult>
  getPdfThumbnails(
    filePath: string,
    pages?: number[],
    width?: number
  ): Promise<PdfThumbnailItem[]>
  getMediaInfo(filePath: string): Promise<MediaInfoResult>
  submitTask(req: SubmitTaskRequest): Promise<TaskItem>
  cancelTask(taskId: string): Promise<boolean>
  retryTask(taskId: string): Promise<TaskItem>
  clearCompletedTasks(): Promise<void>
  getTasks(): Promise<TaskItem[]>
  onTaskUpdate(cb: (task: TaskItem) => void): () => void
  openPath(targetPath: string): Promise<void>
  showItemInFolder(targetPath: string): Promise<void>
  getSettings(): Promise<AppSettings>
  saveSettings(partial: Partial<AppSettings>): Promise<AppSettings>
  getEnvStatus(refresh?: boolean): Promise<EnvStatus>
}
