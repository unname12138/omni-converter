import React from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  Cpu,
  FolderOpen,
  Monitor,
  Moon,
  RefreshCw,
  Sun,
  XCircle
} from 'lucide-react'
import { PageHeader, SectionCard, inputClass, labelClass } from '@/components/OptionControls'
import { useTaskStore } from '@/stores/useTaskStore'

const StatusBadge: React.FC<{ ok: boolean; text?: string }> = ({ ok, text }) => (
  <span
    className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
      ok
        ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300'
        : 'bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300'
    }`}
  >
    {ok ? <CheckCircle2 className="h-3 w-3" /> : <XCircle className="h-3 w-3" />}
    {text ?? (ok ? '可用' : '不可用')}
  </span>
)

export const SettingsPage: React.FC = () => {
  const settings = useTaskStore((s) => s.settings)
  const updateSettings = useTaskStore((s) => s.updateSettings)
  const envStatus = useTaskStore((s) => s.envStatus)
  const envLoading = useTaskStore((s) => s.envLoading)
  const refreshEnv = useTaskStore((s) => s.refreshEnv)

  const handleBrowseOutputDir = async (): Promise<void> => {
    const dir = await window.api.selectDirectory()
    if (dir) {
      await updateSettings({ outputMode: 'custom-dir', customOutputDir: dir })
    }
  }

  return (
    <div className="mx-auto max-w-[1040px] space-y-5 pb-8">
      <PageHeader
        title="系统设置"
        subtitle="自定义输出目录规则、主题外观、Office 转换引擎、并发数与本地运行环境诊断"
      />

      {/* Output directory */}
      <SectionCard title="默认输出目录" description="转换后的文件永远不会覆盖原文件，同名时自动追加序号。">
        <div className="space-y-3">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {[
              { id: 'same-dir', title: '保存在源文件同目录', desc: '快速便捷，随用随找' },
              { id: 'custom-dir', title: '统一保存到指定目录', desc: '集中管理所有导出结果' }
            ].map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() =>
                  void updateSettings({ outputMode: m.id as 'same-dir' | 'custom-dir' })
                }
                className={`rounded-xl border p-3 text-left transition-all ${
                  settings?.outputMode === m.id
                    ? 'border-blue-500 bg-blue-50/70 dark:border-blue-400 dark:bg-blue-950/40'
                    : 'border-slate-200 hover:border-blue-300 dark:border-slate-700'
                }`}
              >
                <div className="text-xs font-bold text-slate-800 dark:text-slate-100">
                  {m.title}
                </div>
                <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                  {m.desc}
                </div>
              </button>
            ))}
          </div>

          {settings?.outputMode === 'custom-dir' && (
            <div className="flex gap-2">
              <input
                type="text"
                readOnly
                value={settings.customOutputDir}
                placeholder="尚未选择自定义目录"
                className={inputClass}
              />
              <button
                type="button"
                onClick={() => void handleBrowseOutputDir()}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
              >
                <FolderOpen className="h-3.5 w-3.5" />
                浏览
              </button>
            </div>
          )}
        </div>
      </SectionCard>

      {/* Theme & Office engine */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <SectionCard title="外观主题">
          <div className="grid grid-cols-3 gap-2.5">
            {[
              { id: 'system', label: '跟随系统', icon: Monitor },
              { id: 'light', label: '浅色', icon: Sun },
              { id: 'dark', label: '深色', icon: Moon }
            ].map((t) => {
              const Icon = t.icon
              const active = settings?.theme === t.id
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() =>
                    void updateSettings({ theme: t.id as 'system' | 'light' | 'dark' })
                  }
                  className={`flex flex-col items-center gap-1.5 rounded-xl border py-3 text-xs font-semibold transition-all ${
                    active
                      ? 'border-blue-500 bg-blue-50 text-blue-700 dark:border-blue-400 dark:bg-blue-950/40 dark:text-blue-300'
                      : 'border-slate-200 text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800'
                  }`}
                >
                  <Icon className="h-4 w-4" />
                  {t.label}
                </button>
              )
            })}
          </div>
        </SectionCard>

        <SectionCard title="Office 转 PDF 默认引擎">
          <div className="grid grid-cols-3 gap-2.5">
            {[
              { id: 'auto', label: '自动优选' },
              { id: 'libreoffice', label: 'LibreOffice' },
              { id: 'com', label: 'Office/WPS COM' }
            ].map((e) => (
              <button
                key={e.id}
                type="button"
                onClick={() =>
                  void updateSettings({
                    officeEngine: e.id as 'auto' | 'libreoffice' | 'com'
                  })
                }
                className={`rounded-xl border py-3 text-xs font-semibold transition-all ${
                  settings?.officeEngine === e.id
                    ? 'border-blue-500 bg-blue-50 text-blue-700 dark:border-blue-400 dark:bg-blue-950/40 dark:text-blue-300'
                    : 'border-slate-200 text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800'
                }`}
              >
                {e.label}
              </button>
            ))}
          </div>
          {envStatus?.officeCom.provider === 'wps' && (
            <div className="mt-3 flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-800 dark:border-amber-500/30 dark:bg-amber-950/30 dark:text-amber-300">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>
                检测到当前系统 COM 由 WPS Office 提供：建议使用「自动优选」以优先走无弹窗的 LibreOffice。
              </span>
            </div>
          )}
        </SectionCard>
      </div>

      {/* Performance & Concurrency */}
      <SectionCard title="性能与并发调度">
        <div className="mb-4 flex items-center justify-between rounded-xl bg-slate-50 px-4 py-3 dark:bg-slate-800/60">
          <div className="flex items-center gap-2.5">
            <Cpu className="h-4 w-4 text-blue-600 dark:text-blue-400" />
            <div>
              <div className="text-xs font-bold text-slate-800 dark:text-slate-100">
                视频 GPU 硬件加速
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                自动使用 NVENC / QuickSync / AMF，失败时自动回退至 CPU 编码
              </div>
            </div>
          </div>
          <label className="relative inline-flex cursor-pointer items-center">
            <input
              type="checkbox"
              checked={Boolean(settings?.useHwAccel)}
              onChange={(e) => void updateSettings({ useHwAccel: e.target.checked })}
              className="peer sr-only"
            />
            <div className="h-6 w-11 rounded-full bg-slate-300 transition-colors peer-checked:bg-blue-600 dark:bg-slate-600 after:absolute after:left-0.5 after:top-0.5 after:h-5 after:w-5 after:rounded-full after:bg-white after:transition-transform peer-checked:after:translate-x-5" />
          </label>
        </div>

        <div className="grid grid-cols-1 gap-5 md:grid-cols-3">
          <div>
            <label className={labelClass}>
              图片处理并发数：{settings?.maxImageConcurrency ?? 4}
            </label>
            <input
              type="range"
              min={1}
              max={8}
              value={settings?.maxImageConcurrency ?? 4}
              onChange={(e) =>
                void updateSettings({ maxImageConcurrency: Number(e.target.value) })
              }
              className="w-full accent-blue-600"
            />
            <div className="mt-1 flex justify-between text-[10px] text-slate-400">
              <span>1</span>
              <span>8</span>
            </div>
          </div>

          <div>
            <label className={labelClass}>
              音视频转码并发数：{settings?.maxMediaConcurrency ?? 1}
            </label>
            <input
              type="range"
              min={1}
              max={3}
              value={settings?.maxMediaConcurrency ?? 1}
              onChange={(e) =>
                void updateSettings({ maxMediaConcurrency: Number(e.target.value) })
              }
              className="w-full accent-blue-600"
            />
            <div className="mt-1 flex justify-between text-[10px] text-slate-400">
              <span>1（推荐）</span>
              <span>3</span>
            </div>
          </div>

          <div>
            <label className={labelClass}>
              文档转换并发数：{settings?.maxDocConcurrency ?? 2}
            </label>
            <input
              type="range"
              min={1}
              max={4}
              value={settings?.maxDocConcurrency ?? 2}
              onChange={(e) =>
                void updateSettings({ maxDocConcurrency: Number(e.target.value) })
              }
              className="w-full accent-blue-600"
            />
            <div className="mt-1 flex justify-between text-[10px] text-slate-400">
              <span>1</span>
              <span>4</span>
            </div>
          </div>
        </div>
      </SectionCard>

      {/* Environment Diagnostics */}
      <SectionCard>
        <div className="mb-4 flex items-center justify-between">
          <div>
            <h3 className="text-[13px] font-bold text-slate-800 dark:text-slate-100">
              运行环境诊断
            </h3>
            <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
              实时检测内置引擎与系统组件的可用状态
            </p>
          </div>
          <button
            type="button"
            disabled={envLoading}
            onClick={() => void refreshEnv(true)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${envLoading ? 'animate-spin' : ''}`} />
            刷新检测
          </button>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {/* FFmpeg */}
          <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-800/40">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-slate-800 dark:text-slate-100">
                FFmpeg 音视频引擎
              </span>
              <StatusBadge ok={Boolean(envStatus?.ffmpeg.available)} />
            </div>
            <div className="mt-2 space-y-1 text-[11px] text-slate-500 dark:text-slate-400">
              <div className="truncate">版本：{envStatus?.ffmpeg.version || '—'}</div>
              <div className="truncate" title={envStatus?.ffmpeg.path}>
                路径：{envStatus?.ffmpeg.path || '—'}
              </div>
              <div>
                硬件编码器：
                {envStatus?.ffmpeg.hwEncoders.length
                  ? envStatus.ffmpeg.hwEncoders.join(', ')
                  : '未检测到（使用 CPU libx264/libx265）'}
              </div>
            </div>
          </div>

          {/* Python Sidecar */}
          <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-800/40">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-slate-800 dark:text-slate-100">
                Python 文档引擎 Sidecar
              </span>
              <StatusBadge
                ok={Boolean(envStatus?.pythonSidecar.available)}
                text={envStatus?.pythonSidecar.available ? '运行中' : '未就绪'}
              />
            </div>
            <div className="mt-2 space-y-1 text-[11px] text-slate-500 dark:text-slate-400">
              <div>Python 版本：{envStatus?.pythonSidecar.version || '—'}</div>
              <div>本地端口：{envStatus?.pythonSidecar.port ?? '—'}</div>
              {envStatus?.pythonSidecar.error && (
                <div className="text-rose-600 dark:text-rose-400">
                  错误：{envStatus.pythonSidecar.error}
                </div>
              )}
            </div>
          </div>

          {/* LibreOffice */}
          <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-800/40">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-slate-800 dark:text-slate-100">
                LibreOffice Headless
              </span>
              <StatusBadge
                ok={Boolean(envStatus?.libreOffice.available)}
                text={envStatus?.libreOffice.available ? '已安装' : '未安装'}
              />
            </div>
            <div className="mt-2 space-y-1 text-[11px] text-slate-500 dark:text-slate-400">
              <div className="truncate">版本：{envStatus?.libreOffice.version || '—'}</div>
              <div className="truncate" title={envStatus?.libreOffice.path}>
                路径：{envStatus?.libreOffice.path || '—'}
              </div>
            </div>
          </div>

          {/* Office / WPS COM */}
          <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-800/40">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-slate-800 dark:text-slate-100">
                Office / WPS COM 接口
              </span>
              <StatusBadge
                ok={Boolean(envStatus?.officeCom.available)}
                text={
                  envStatus?.officeCom.provider === 'ms-office'
                    ? 'Microsoft Office'
                    : envStatus?.officeCom.provider === 'wps'
                      ? 'WPS Office'
                      : '未检测到'
                }
              />
            </div>
            <div className="mt-2 text-[11px] text-slate-500 dark:text-slate-400">
              {envStatus?.officeCom.provider === 'wps'
                ? '检测到 WPS 接管了 Word.Application COM，默认建议通过 LibreOffice 无弹窗转换。'
                : envStatus?.officeCom.provider === 'ms-office'
                  ? '已检测到正版 Microsoft Office COM 组件，可提供原生排版导出。'
                  : '未检测到可用 COM 组件，Office 转 PDF 将使用 LibreOffice。'}
            </div>
          </div>
        </div>
      </SectionCard>
    </div>
  )
}
