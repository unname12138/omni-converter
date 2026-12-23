import React, { useEffect, useRef, useState } from 'react'
import { UploadCloud } from 'lucide-react'
import { Sidebar } from '@/components/Sidebar'
import { TaskQueueDrawer } from '@/components/TaskQueueDrawer'
import { ToastContainer } from '@/components/OptionControls'
import { HomePage } from '@/pages/HomePage'
import { PdfConvertPage } from '@/pages/PdfConvertPage'
import { PdfToolsPage } from '@/pages/PdfToolsPage'
import { ImageCenterPage } from '@/pages/ImageCenterPage'
import { MediaCenterPage } from '@/pages/MediaCenterPage'
import { SettingsPage } from '@/pages/SettingsPage'
import { useTaskStore } from '@/stores/useTaskStore'
import { resolveSmartDrop } from '@/utils/format'

export const App: React.FC = () => {
  const init = useTaskStore((s) => s.init)
  const activeRoute = useTaskStore((s) => s.activeRoute)
  const navigate = useTaskStore((s) => s.navigate)
  const addToast = useTaskStore((s) => s.addToast)

  const [globalDrag, setGlobalDrag] = useState(false)
  const dragDepth = useRef(0)

  useEffect(() => {
    let cleanup: (() => void) | undefined
    void init().then((fn) => {
      cleanup = fn
    })
    return () => {
      cleanup?.()
    }
  }, [init])

  // Global window-level drag-and-drop:
  // - On 'home': show full-window smart-routing overlay and route dropped files.
  // - On tool pages: NEVER hijack or jump routes; only block default Electron
  //   file navigation when a drop lands outside the page's own DropZone.
  useEffect(() => {
    if (activeRoute !== 'home') {
      dragDepth.current = 0
      setGlobalDrag(false)

      const preventNav = (e: DragEvent): void => {
        if (e.defaultPrevented) return
        if (!e.dataTransfer?.types.includes('Files')) return
        e.preventDefault()
      }

      window.addEventListener('dragover', preventNav)
      window.addEventListener('drop', preventNav)
      return () => {
        window.removeEventListener('dragover', preventNav)
        window.removeEventListener('drop', preventNav)
      }
    }

    const onDragEnter = (e: DragEvent): void => {
      if (!e.dataTransfer?.types.includes('Files')) return
      e.preventDefault()
      dragDepth.current += 1
      setGlobalDrag(true)
    }

    const onDragOver = (e: DragEvent): void => {
      if (!e.dataTransfer?.types.includes('Files')) return
      e.preventDefault()
    }

    const onDragLeave = (e: DragEvent): void => {
      if (!e.dataTransfer?.types.includes('Files')) return
      e.preventDefault()
      dragDepth.current -= 1
      if (dragDepth.current <= 0) {
        dragDepth.current = 0
        setGlobalDrag(false)
      }
    }

    const clearOverlayCapture = (): void => {
      dragDepth.current = 0
      setGlobalDrag(false)
    }

    const handleDrop = (e: DragEvent): void => {
      clearOverlayCapture()
      // Allow nested DropZone to handle drops cleanly without double-processing
      if (e.defaultPrevented) return
      if (!e.dataTransfer?.types.includes('Files')) return
      e.preventDefault()

      const dropped = Array.from(e.dataTransfer?.files ?? [])
      if (dropped.length === 0) return

      // Electron 32+: always use webUtils.getPathForFile via preload bridge
      const paths = dropped
        .map((file) => {
          try {
            return window.api.getPathForFile(file)
          } catch {
            return ''
          }
        })
        .filter(Boolean)

      if (paths.length === 0) return
      void window.api.inspectFiles(paths).then((files) => {
        if (files.length === 0) {
          addToast('warning', '未检测到有效文件', '暂不支持直接拖入文件夹或不可读文件')
          return
        }
        const { recommendation, acceptedFiles, ignoredExtensions } = resolveSmartDrop(files)
        if (ignoredExtensions.length > 0) {
          addToast(
            'warning',
            acceptedFiles.length > 0 ? '已忽略部分不支持的文件格式' : '不支持当前文件格式',
            `已忽略 ${ignoredExtensions.join('、')} 文件`
          )
        }
        if (recommendation.route !== 'home' && acceptedFiles.length > 0) {
          navigate(recommendation.route, recommendation.subTab, acceptedFiles)
        }
      })
    }

    window.addEventListener('dragenter', onDragEnter)
    window.addEventListener('dragover', onDragOver)
    window.addEventListener('dragleave', onDragLeave)
    window.addEventListener('drop', clearOverlayCapture, true)
    window.addEventListener('drop', handleDrop)
    window.addEventListener('dragend', clearOverlayCapture)

    return () => {
      window.removeEventListener('dragenter', onDragEnter)
      window.removeEventListener('dragover', onDragOver)
      window.removeEventListener('dragleave', onDragLeave)
      window.removeEventListener('drop', clearOverlayCapture, true)
      window.removeEventListener('drop', handleDrop)
      window.removeEventListener('dragend', clearOverlayCapture)
    }
  }, [activeRoute, navigate, addToast])

  const renderPage = (): React.ReactNode => {
    switch (activeRoute) {
      case 'home':
        return <HomePage />
      case 'pdf-convert':
        return <PdfConvertPage />
      case 'pdf-tools':
        return <PdfToolsPage />
      case 'image':
        return <ImageCenterPage />
      case 'media':
        return <MediaCenterPage />
      case 'settings':
        return <SettingsPage />
      default:
        return <HomePage />
    }
  }

  return (
    <div className="relative flex h-full w-full overflow-hidden bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <Sidebar />

      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <main className="flex-1 overflow-y-auto px-7 pt-6">
          {renderPage()}
        </main>
        <TaskQueueDrawer />
      </div>

      {/* Subtle toast notifications */}
      <ToastContainer />

      {/* Global drag-over overlay (Home page smart routing only) */}
      {activeRoute === 'home' && globalDrag && (
        <div className="pointer-events-none fixed inset-0 z-40 flex items-center justify-center bg-blue-600/10 backdrop-blur-[2px]">
          <div className="flex flex-col items-center rounded-3xl border-2 border-dashed border-blue-500 bg-white/95 px-14 py-10 shadow-2xl dark:border-blue-400 dark:bg-slate-900/95">
            <div className="mb-3 flex h-16 w-16 items-center justify-center rounded-2xl bg-gradient-to-br from-blue-600 to-indigo-600 text-white shadow-lg shadow-blue-500/30">
              <UploadCloud className="h-8 w-8" />
            </div>
            <div className="text-base font-bold text-slate-900 dark:text-white">
              松开即可智能识别并导入文件
            </div>
            <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              自动路由至 PDF / Office / 图片 / 音视频对应工具
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

export default App
