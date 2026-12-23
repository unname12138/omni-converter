import fs from 'node:fs'
import path from 'node:path'
import { app, BrowserWindow, shell } from 'electron'
import { runImageTask } from './engines/imageEngine'
import { runMediaTask } from './engines/mediaEngine'
import { PythonBridge } from './engines/pythonBridge'
import { registerIpcHandlers } from './ipc/handlers'
import { TaskManager } from './queue/TaskManager'
import { detectFfmpegStatus } from './utils/envDetector'

let mainWindow: BrowserWindow | null = null
let disposeIpc: (() => void) | null = null
let isQuitting = false
let cleanupDone = false

const pythonBridge = new PythonBridge({
  projectRoot: app.isPackaged ? path.dirname(app.getAppPath()) : app.getAppPath(),
  isPackaged: app.isPackaged,
  resourcesPath: process.resourcesPath
})

let taskManager: TaskManager | null = null

function resolveIconPath(): string | undefined {
  const candidates = app.isPackaged
    ? [
        path.join(process.resourcesPath, 'icon.ico'),
        path.join(process.resourcesPath, 'build', 'icon.ico')
      ]
    : [
        path.join(app.getAppPath(), 'build', 'icon.ico'),
        path.resolve(__dirname, '../../build/icon.ico'),
        path.join(process.resourcesPath, 'icon.ico')
      ]
  return candidates.find((p) => fs.existsSync(p))
}

function createTaskManager(): TaskManager {
  return new TaskManager({
    settingsPath: path.join(app.getPath('userData'), 'settings.json'),
    runners: {
      image: ({ task, signal, onProgress }) =>
        runImageTask(
          task.type as 'image-convert' | 'image-compress' | 'image-edit',
          task.inputPaths,
          task.outputDir,
          task.options,
          { onProgress, signal },
          (inputPath, outputPath) => pythonBridge.convertHeicToPng(inputPath, outputPath)
        ),
      media: async ({ task, signal, settings, onProgress }) => {
        const ffmpegStatus = await detectFfmpegStatus()
        return runMediaTask(
          task.type as
            | 'video-compress'
            | 'video-convert'
            | 'video-extract-audio'
            | 'audio-convert',
          task.inputPaths,
          task.outputDir,
          task.options,
          {
            onProgress,
            signal,
            useHwAccel: settings.useHwAccel,
            preferredH264Encoder: ffmpegStatus.preferredH264Encoder,
            preferredH265Encoder: ffmpegStatus.preferredH265Encoder
          }
        )
      },
      doc: ({ task, signal, onProgress }) =>
        pythonBridge.runTask(
          task.id,
          task.type,
          task.inputPaths,
          task.outputDir,
          task.options,
          onProgress,
          signal
        )
    }
  })
}

function createWindow(): BrowserWindow {
  const icon = resolveIconPath()

  const win = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 1180,
    minHeight: 760,
    show: false,
    autoHideMenuBar: true,
    title: 'OmniConvert - 全能格式转换器',
    ...(icon ? { icon } : {}),
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  })

  win.on('ready-to-show', () => {
    win.show()
  })

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      void shell.openExternal(url)
    }
    return { action: 'deny' }
  })

  win.on('closed', () => {
    mainWindow = null
  })

  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void win.loadFile(path.join(__dirname, '../renderer/index.html'))
  }

  return win
}

const gotSingleInstanceLock = app.requestSingleInstanceLock()

if (!gotSingleInstanceLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.focus()
    }
  })

  app.whenReady().then(() => {
    if (process.platform === 'win32') {
      app.setAppUserModelId('com.omniconvert.desktop')
    }

    taskManager = createTaskManager()
    disposeIpc = registerIpcHandlers({
      getMainWindow: () => mainWindow,
      taskManager,
      pythonBridge
    })

    mainWindow = createWindow()

    // Warm up sidecar and FFmpeg encoder cache asynchronously so window paint isn't blocked
    void pythonBridge.start().catch((err) => {
      console.warn('[OmniConvert] Python sidecar startup failed:', err)
    })
    void detectFfmpegStatus().catch(() => {
      // Best-effort cache warm-up
    })

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        mainWindow = createWindow()
      }
    })
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit()
    }
  })

  app.on('before-quit', (event) => {
    if (cleanupDone) return
    if (isQuitting) {
      event.preventDefault()
      return
    }
    isQuitting = true
    event.preventDefault()

    taskManager?.cancelAllActive()
    disposeIpc?.()
    disposeIpc = null

    void pythonBridge
      .stop()
      .catch(() => {})
      .finally(() => {
        cleanupDone = true
        app.quit()
      })
  })

  app.on('will-quit', () => {
    taskManager?.cancelAllActive()
    void pythonBridge.stop().catch(() => {})
  })
}
