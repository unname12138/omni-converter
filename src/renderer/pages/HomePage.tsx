import React from 'react'
import {
  ArrowRight,
  AudioLines,
  CheckCircle2,
  ExternalLink,
  FileImage,
  FileSpreadsheet,
  FileText,
  FileType2,
  Film,
  FolderOpen,
  Image as ImageIcon,
  Images,
  LayoutGrid,
  Loader2,
  Merge,
  Minimize2,
  Music,
  Presentation,
  RefreshCw,
  Scissors,
  ShieldCheck,
  Sparkles,
  Stamp,
  Zap
} from 'lucide-react'
import type { FileInfo } from '@shared/types'
import { DropZone } from '@/components/DropZone'
import { useTaskStore } from '@/stores/useTaskStore'
import {
  TASK_TYPE_LABELS,
  formatBytes,
  formatRelativeTime,
  formatSavings,
  resolveSmartDrop,
  type RouteId
} from '@/utils/format'

interface QuickTool {
  id: string
  title: string
  desc: string
  route: RouteId
  subTab: string
  params?: Record<string, string>
  icon: React.ComponentType<{ className?: string }>
  accent: string
}

const TOOL_GROUPS: { title: string; subtitle: string; tools: QuickTool[] }[] = [
  {
    title: '文档与 PDF 转换',
    subtitle: '高保真离线互转',
    tools: [
      {
        id: 'pdf-to-word',
        title: 'PDF 转 Word',
        desc: '保留版式与表格',
        route: 'pdf-convert',
        subTab: 'pdf-to-word',
        icon: FileText,
        accent: 'from-blue-500 to-blue-600'
      },
      {
        id: 'office-to-pdf',
        title: 'Office 转 PDF',
        desc: 'Word/Excel/PPT',
        route: 'pdf-convert',
        subTab: 'office-to-pdf',
        icon: FileType2,
        accent: 'from-indigo-500 to-indigo-600'
      },
      {
        id: 'pdf-to-excel',
        title: 'PDF 转 Excel',
        desc: '智能提取表格',
        route: 'pdf-convert',
        subTab: 'pdf-to-excel',
        icon: FileSpreadsheet,
        accent: 'from-emerald-500 to-teal-600'
      },
      {
        id: 'pdf-to-ppt',
        title: 'PDF 转 PPT',
        desc: '高清演示幻灯片',
        route: 'pdf-convert',
        subTab: 'pdf-to-ppt',
        icon: Presentation,
        accent: 'from-orange-500 to-amber-600'
      },
      {
        id: 'pdf-to-images',
        title: 'PDF 转图片',
        desc: '逐页导出或长图',
        route: 'pdf-convert',
        subTab: 'pdf-to-images',
        icon: FileImage,
        accent: 'from-sky-500 to-cyan-600'
      },
      {
        id: 'images-to-pdf',
        title: '图片转 PDF',
        desc: '多图排版合并',
        route: 'pdf-convert',
        subTab: 'images-to-pdf',
        icon: Images,
        accent: 'from-violet-500 to-purple-600'
      }
    ]
  },
  {
    title: 'PDF 工具箱',
    subtitle: '合并切割与安全整理',
    tools: [
      {
        id: 'pdf-merge',
        title: 'PDF 合并',
        desc: '多文件拖拽合并',
        route: 'pdf-tools',
        subTab: 'pdf-merge',
        icon: Merge,
        accent: 'from-blue-600 to-indigo-600'
      },
      {
        id: 'pdf-split',
        title: 'PDF 切割',
        desc: '按范围/每N页拆分',
        route: 'pdf-tools',
        subTab: 'pdf-split',
        icon: Scissors,
        accent: 'from-rose-500 to-pink-600'
      },
      {
        id: 'pdf-organize',
        title: '页面整理',
        desc: '排序旋转删页',
        route: 'pdf-tools',
        subTab: 'pdf-organize',
        icon: LayoutGrid,
        accent: 'from-indigo-500 to-violet-600'
      },
      {
        id: 'pdf-compress',
        title: 'PDF 压缩',
        desc: '三档智能瘦身',
        route: 'pdf-tools',
        subTab: 'pdf-compress',
        icon: Minimize2,
        accent: 'from-teal-500 to-emerald-600'
      },
      {
        id: 'pdf-watermark',
        title: '添加水印',
        desc: '中文平铺防盗',
        route: 'pdf-tools',
        subTab: 'pdf-watermark',
        icon: Stamp,
        accent: 'from-amber-500 to-orange-600'
      },
      {
        id: 'pdf-security',
        title: '加密/解密',
        desc: 'AES-256 权限保护',
        route: 'pdf-tools',
        subTab: 'pdf-security',
        icon: ShieldCheck,
        accent: 'from-slate-600 to-slate-700'
      }
    ]
  },
  {
    title: '图片与音视频中心',
    subtitle: '硬件加速 · 批量并发',
    tools: [
      {
        id: 'image-compress',
        title: '图片压缩',
        desc: '支持指定目标 KB',
        route: 'image',
        subTab: 'image-compress',
        icon: Zap,
        accent: 'from-emerald-500 to-green-600'
      },
      {
        id: 'image-convert',
        title: '图片格式转换',
        desc: 'JPG/PNG/WebP/ICO',
        route: 'image',
        subTab: 'image-convert',
        icon: ImageIcon,
        accent: 'from-pink-500 to-rose-600'
      },
      {
        id: 'video-compress',
        title: '视频压缩',
        desc: '预设/CRF/目标体积',
        route: 'media',
        subTab: 'video-compress',
        icon: Film,
        accent: 'from-blue-600 to-cyan-600'
      },
      {
        id: 'video-convert',
        title: '视频转 GIF',
        desc: '双通道高质量调色',
        route: 'media',
        subTab: 'video-convert',
        params: { format: 'gif' },
        icon: RefreshCw,
        accent: 'from-purple-500 to-indigo-600'
      },
      {
        id: 'video-extract-audio',
        title: '提取音频',
        desc: 'MP3/FLAC/WAV',
        route: 'media',
        subTab: 'video-extract-audio',
        icon: AudioLines,
        accent: 'from-cyan-500 to-blue-600'
      },
      {
        id: 'audio-convert',
        title: '音频转换',
        desc: '码率采样率定制',
        route: 'media',
        subTab: 'audio-convert',
        icon: Music,
        accent: 'from-violet-500 to-fuchsia-600'
      }
    ]
  }
]

export const HomePage: React.FC = () => {
  const navigate = useTaskStore((s) => s.navigate)
  const addToast = useTaskStore((s) => s.addToast)
  const tasks = useTaskStore((s) => s.tasks)
  const envStatus = useTaskStore((s) => s.envStatus)
  const setQueueDrawerOpen = useTaskStore((s) => s.setQueueDrawerOpen)

  const handleSmartFiles = (files: FileInfo[]): void => {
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
  }

  const recentTasks = tasks.slice(0, 5)
  const hwCount = envStatus?.ffmpeg.hwEncoders.length ?? 0

  return (
    <div className="mx-auto max-w-[1160px] space-y-6 pb-8">
      {/* Header banner */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-[24px] font-bold tracking-tight text-slate-900 dark:text-white">
            欢迎使用 OmniConvert
          </h1>
          <p className="mt-1 text-[13px] text-slate-500 dark:text-slate-400">
            文档、图片与音视频全能格式转换工具箱 · 数据全程本地处理，隐私零上传
          </p>
        </div>

        {/* Status pills */}
        <div className="flex flex-wrap items-center gap-2 text-[11px] font-medium">
          <span
            className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 ring-1 ring-inset ${
              envStatus?.pythonSidecar.available
                ? 'bg-emerald-50 text-emerald-700 ring-emerald-500/20 dark:bg-emerald-500/10 dark:text-emerald-300'
                : 'bg-slate-100 text-slate-500 ring-slate-200 dark:bg-slate-800 dark:text-slate-400 dark:ring-slate-700'
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                envStatus?.pythonSidecar.available ? 'bg-emerald-500' : 'bg-slate-400'
              }`}
            />
            文档引擎 {envStatus?.pythonSidecar.available ? '就绪' : '启动中'}
          </span>
          <span
            className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 ring-1 ring-inset ${
              hwCount > 0
                ? 'bg-blue-50 text-blue-700 ring-blue-500/20 dark:bg-blue-500/10 dark:text-blue-300'
                : 'bg-slate-100 text-slate-600 ring-slate-200 dark:bg-slate-800 dark:text-slate-400 dark:ring-slate-700'
            }`}
          >
            <Sparkles className="h-3 w-3" />
            {hwCount > 0
              ? `GPU 加速可用 (${envStatus?.ffmpeg.preferredH264Encoder})`
              : 'FFmpeg CPU 编码'}
          </span>
        </div>
      </div>

      {/* Hero smart dropzone */}
      <DropZone
        onFilesAdded={handleSmartFiles}
        multiple
        title="拖入任意 PDF / Office / 图片 / 音视频文件，自动推荐处理工具"
        hint="支持单文件与批量拖入 · 多份 PDF 自动进入合并 · 拖入后直接跳转对应工具页"
      />

      {/* Categorized Quick Entry Cards */}
      <div className="space-y-5">
        {TOOL_GROUPS.map((group) => (
          <section key={group.title}>
            <div className="mb-3 flex items-baseline gap-2">
              <h2 className="text-[14px] font-bold text-slate-800 dark:text-slate-100">
                {group.title}
              </h2>
              <span className="text-[11px] text-slate-400 dark:text-slate-500">
                {group.subtitle}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-6">
              {group.tools.map((tool) => {
                const Icon = tool.icon
                return (
                  <button
                    key={tool.id}
                    type="button"
                    onClick={() => navigate(tool.route, tool.subTab, undefined, tool.params)}
                    className="group flex flex-col items-start rounded-2xl border border-slate-200/80 bg-white p-3.5 text-left shadow-sm transition-all duration-150 hover:-translate-y-0.5 hover:border-blue-300 hover:shadow-md dark:border-slate-800 dark:bg-slate-900 dark:hover:border-blue-500/50"
                  >
                    <div
                      className={`mb-3 flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br ${tool.accent} text-white shadow-sm`}
                    >
                      <Icon className="h-[18px] w-[18px]" />
                    </div>
                    <div className="w-full truncate text-[13px] font-bold text-slate-800 group-hover:text-blue-600 dark:text-slate-100 dark:group-hover:text-blue-400">
                      {tool.title}
                    </div>
                    <div className="mt-0.5 w-full truncate text-[11px] text-slate-400 dark:text-slate-500">
                      {tool.desc}
                    </div>
                  </button>
                )
              })}
            </div>
          </section>
        ))}
      </div>

      {/* Recent tasks */}
      <section className="overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3 dark:border-slate-800">
          <h2 className="text-[13px] font-bold text-slate-800 dark:text-slate-100">
            最近任务
          </h2>
          {tasks.length > 0 && (
            <button
              type="button"
              onClick={() => setQueueDrawerOpen(true)}
              className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:text-blue-700 dark:text-blue-400 dark:hover:text-blue-300"
            >
              查看全部 ({tasks.length})
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        {recentTasks.length === 0 ? (
          <div className="px-5 py-8 text-center text-xs text-slate-400 dark:text-slate-500">
            还没有转换记录，拖入文件或点击上方工具卡片开始第一个任务
          </div>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800/80">
            {recentTasks.map((t) => {
              const savings =
                t.status === 'completed'
                  ? formatSavings(t.inputSizeBytes, t.outputSizeBytes)
                  : null
              const primaryOut = t.outputPaths[0]
              return (
                <div
                  key={t.id}
                  className="flex items-center justify-between gap-4 px-5 py-3 text-xs hover:bg-slate-50/70 dark:hover:bg-slate-800/40"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    {t.status === 'running' || t.status === 'queued' ? (
                      <Loader2 className="h-4 w-4 shrink-0 animate-spin text-blue-500" />
                    ) : t.status === 'completed' ? (
                      <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" />
                    ) : (
                      <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-rose-500" />
                    )}
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="truncate font-semibold text-slate-800 dark:text-slate-100">
                          {t.title}
                        </span>
                        <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                          {TASK_TYPE_LABELS[t.type]}
                        </span>
                      </div>
                      <div className="mt-0.5 text-[11px] text-slate-400 dark:text-slate-500">
                        {formatRelativeTime(t.createdAt)} ·{' '}
                        {t.status === 'completed'
                          ? `${formatBytes(t.inputSizeBytes)} → ${formatBytes(t.outputSizeBytes)}${
                              savings && savings.isSmaller
                                ? ` (节省 ${Math.abs(savings.pct).toFixed(1)}%)`
                                : ''
                            }`
                          : t.status === 'running'
                            ? `${Math.round(t.progress)}% ${t.stage ?? ''}`
                            : t.error ?? t.status}
                      </div>
                    </div>
                  </div>
                  {t.status === 'completed' && primaryOut && (
                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => void window.api.openPath(primaryOut)}
                        className="rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:text-slate-400 dark:hover:text-blue-300"
                        title="打开文件"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void window.api.showItemInFolder(primaryOut)}
                        className="rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:text-slate-400 dark:hover:text-blue-300"
                        title="打开所在目录"
                      >
                        <FolderOpen className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </section>
    </div>
  )
}
