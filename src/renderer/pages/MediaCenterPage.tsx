import React, { useEffect, useRef, useState } from 'react'
import { AudioLines, Cpu, Film, Music, RefreshCw, ShieldCheck, TrendingDown } from 'lucide-react'
import type { FileInfo, MediaInfoResult } from '@shared/types'
import { DropZone } from '@/components/DropZone'
import { FileListBar } from '@/components/FileListBar'
import {
  ActionFooter,
  PageHeader,
  SectionCard,
  SubTabs,
  inputClass,
  labelClass,
  type TabOption
} from '@/components/OptionControls'
import { useTaskStore } from '@/stores/useTaskStore'
import {
  AUDIO_EXTENSIONS,
  VIDEO_EXTENSIONS,
  clampNumericInput,
  formatBitrate,
  formatBytes,
  formatDuration
} from '@/utils/format'

const TABS: TabOption[] = [
  { id: 'video-compress', label: '视频压缩', icon: Film },
  { id: 'video-convert', label: '视频转格式 / GIF', icon: RefreshCw },
  { id: 'video-extract-audio', label: '提取音频', icon: AudioLines },
  { id: 'audio-convert', label: '音频转换与压缩', icon: Music }
]

const PRESET_ESTIMATE_RATIOS: Record<'light' | 'balanced' | 'extreme', number> = {
  light: 0.75,
  balanced: 0.5,
  extreme: 0.32
}

function estimateCustomRatio(
  info: MediaInfoResult,
  crf: number,
  resolution: 'original' | '1080p' | '720p' | '480p',
  fps: 'original' | 24 | 30 | 60,
  codec: 'h264' | 'h265',
  preventSizeIncrease: boolean
): number {
  let ratio =
    crf <= 18
      ? 0.9
      : crf <= 22
        ? 0.82
        : Math.max(0.26, 0.85 - (crf - 20) * 0.045)

  const maxHeight =
    resolution === '1080p'
      ? 1080
      : resolution === '720p'
        ? 720
        : resolution === '480p'
          ? 480
          : null
  if (maxHeight !== null && info.height && info.height > maxHeight) {
    ratio *= Math.max(0.45, Math.pow(maxHeight / info.height, 1.25))
  }

  if (fps !== 'original' && info.fps && info.fps > fps) {
    ratio *= Math.max(0.65, 0.35 + 0.65 * (fps / info.fps))
  }

  if (codec === 'h265') {
    ratio *= 0.84
  }

  return Math.min(preventSizeIncrease ? 0.9 : 0.95, Math.max(0.15, ratio))
}

const AUDIO_BITRATE_OPTIONS = [
  { value: '64k', kbps: 64, label: '64 kbps（语音）' },
  { value: '128k', kbps: 128, label: '128 kbps（标准）' },
  { value: '192k', kbps: 192, label: '192 kbps（推荐）' },
  { value: '256k', kbps: 256, label: '256 kbps（高品）' },
  { value: '320k', kbps: 320, label: '320 kbps（极高）' }
]

export const MediaCenterPage: React.FC = () => {
  const activeSubTab = useTaskStore((s) => s.activeSubTab) || 'video-compress'
  const setSubTab = useTaskStore((s) => s.setSubTab)
  const stagedFiles = useTaskStore((s) => s.stagedFiles)
  const consumeStagedFiles = useTaskStore((s) => s.consumeStagedFiles)
  const navParams = useTaskStore((s) => s.navParams)
  const consumeNavParams = useTaskStore((s) => s.consumeNavParams)
  const submitTask = useTaskStore((s) => s.submitTask)
  const settings = useTaskStore((s) => s.settings)
  const updateSettings = useTaskStore((s) => s.updateSettings)
  const envStatus = useTaskStore((s) => s.envStatus)

  const tab = TABS.some((t) => t.id === activeSubTab) ? activeSubTab : 'video-compress'

  const [files, setFiles] = useState<FileInfo[]>([])
  const [mediaInfos, setMediaInfos] = useState<Record<string, MediaInfoResult>>({})
  const [submitting, setSubmitting] = useState(false)
  const probedPathsRef = useRef<Set<string>>(new Set())
  const mountedRef = useRef(true)

  // Video compress options
  const [compressMode, setCompressMode] = useState<'preset' | 'custom' | 'target-size'>('preset')
  const [preset, setPreset] = useState<'light' | 'balanced' | 'extreme'>('balanced')
  const [codec, setCodec] = useState<'h264' | 'h265'>('h264')
  const [crf, setCrf] = useState(26)
  const [resolution, setResolution] = useState<'original' | '1080p' | '720p' | '480p'>('original')
  const [fps, setFps] = useState<'original' | 24 | 30 | 60>('original')
  const [targetSizeMBInput, setTargetSizeMBInput] = useState('25')
  const [preventSizeIncrease, setPreventSizeIncrease] = useState(true)

  // Video convert options
  const [videoFormat, setVideoFormat] = useState('mp4')
  const [gifFps, setGifFps] = useState(12)
  const [gifWidth, setGifWidth] = useState(480)

  // Audio options
  const [audioFormat, setAudioFormat] = useState('mp3')
  const [audioBitrate, setAudioBitrate] = useState('192k')
  const [sampleRate, setSampleRate] = useState<string>('')
  const [channels, setChannels] = useState<string>('')

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    if (navParams) {
      const params = consumeNavParams()
      if (params?.format) {
        setVideoFormat(params.format)
      }
    }
  }, [navParams, consumeNavParams])

  useEffect(() => {
    if (stagedFiles.length > 0) {
      const incoming = consumeStagedFiles()
      if (incoming.length > 0) {
        probedPathsRef.current.clear()
        setMediaInfos({})
        setFiles(incoming)
      }
    }
  }, [stagedFiles, consumeStagedFiles])

  // Enforce Opus sample rate compatibility (44100 Hz is unsupported by libopus)
  useEffect(() => {
    if (audioFormat === 'opus' && sampleRate === '44100') {
      setSampleRate('48000')
    } else if (audioFormat !== 'opus' && sampleRate === '24000') {
      setSampleRate('48000')
    }
  }, [audioFormat, sampleRate])

  // Enforce OGG Vorbis bitrate ceiling at 16000 Hz (<= 128k stereo / <= 64k mono)
  const oggMaxBitrateKbps =
    audioFormat === 'ogg' && sampleRate === '16000' ? (channels === '1' ? 64 : 128) : null

  useEffect(() => {
    if (oggMaxBitrateKbps !== null) {
      const currentKbps = parseInt(audioBitrate, 10)
      if (Number.isFinite(currentKbps) && currentKbps > oggMaxBitrateKbps) {
        setAudioBitrate(`${oggMaxBitrateKbps}k`)
      }
    }
  }, [oggMaxBitrateKbps, audioBitrate])

  // Probe media info once per added file path (avoids O(N^2) re-probing)
  useEffect(() => {
    const activePaths = new Set(files.map((f) => f.path))
    for (const p of Array.from(probedPathsRef.current)) {
      if (!activePaths.has(p)) {
        probedPathsRef.current.delete(p)
      }
    }

    for (const f of files) {
      if (probedPathsRef.current.has(f.path)) continue
      probedPathsRef.current.add(f.path)
      void window.api
        .getMediaInfo(f.path)
        .then((info) => {
          if (mountedRef.current && probedPathsRef.current.has(f.path)) {
            setMediaInfos((prev) => ({ ...prev, [f.path]: info }))
          }
        })
        .catch(() => {
          // ignore probe errors on unsupported files
        })
    }
  }, [files])

  const handleTabChange = (next: string): void => {
    if (next !== tab) {
      setSubTab(next)
      probedPathsRef.current.clear()
      setMediaInfos({})
      setFiles([])
    }
  }

  const addFiles = (incoming: FileInfo[]): void => {
    setFiles((prev) => {
      const existing = new Set(prev.map((f) => f.path))
      return [...prev, ...incoming.filter((f) => !existing.has(f.path))]
    })
  }

  const activeEncoder =
    codec === 'h265'
      ? envStatus?.ffmpeg.preferredH265Encoder ?? 'libx265'
      : envStatus?.ffmpeg.preferredH264Encoder ?? 'libx264'
  const isHwAvailable =
    Boolean(activeEncoder) && !activeEncoder.startsWith('libx')
  const hwEnabled = Boolean(settings?.useHwAccel && isHwAvailable)

  // Estimate video bitrate for target-size mode using first video's duration
  const firstInfo = files[0] ? mediaInfos[files[0].path] : undefined
  const parsedTargetMB = Number(targetSizeMBInput.trim())
  const effectiveTargetMB =
    targetSizeMBInput.trim() !== '' && Number.isFinite(parsedTargetMB) && parsedTargetMB > 0
      ? Math.min(4096, Math.max(1, parsedTargetMB))
      : null
  const estimatedKbps =
    firstInfo && firstInfo.durationSec > 0 && effectiveTargetMB !== null
      ? Math.max(
          150,
          Math.floor((effectiveTargetMB * 1024 * 1024 * 8) / firstInfo.durationSec / 1000) - 96
        )
      : null

  // Estimate compressed size preview for preset & custom modes once mediaInfos are probed
  const probedEntries = files
    .map((f) => ({ file: f, info: mediaInfos[f.path] }))
    .filter((entry): entry is { file: FileInfo; info: MediaInfoResult } => Boolean(entry.info))
  const totalSourceBytes = probedEntries.reduce(
    (sum, { file, info }) => sum + (info.sizeBytes > 0 ? info.sizeBytes : file.sizeBytes),
    0
  )
  const estimatedCompressedBytes =
    probedEntries.length > 0 && totalSourceBytes > 0
      ? compressMode === 'preset'
        ? Math.round(totalSourceBytes * PRESET_ESTIMATE_RATIOS[preset])
        : compressMode === 'custom'
          ? Math.round(
              probedEntries.reduce((sum, { file, info }) => {
                const srcBytes = info.sizeBytes > 0 ? info.sizeBytes : file.sizeBytes
                const r = estimateCustomRatio(
                  info,
                  crf,
                  resolution,
                  fps,
                  codec,
                  preventSizeIncrease
                )
                return sum + srcBytes * r
              }, 0)
            )
          : null
      : null
  const estimatedRatioPct =
    estimatedCompressedBytes !== null && totalSourceBytes > 0
      ? Math.round((estimatedCompressedBytes / totalSourceBytes) * 100)
      : null
  const estimatedSavedPct =
    estimatedRatioPct !== null ? Math.max(0, 100 - estimatedRatioPct) : null

  const isAudioTab = tab === 'audio-convert'
  const acceptConfig = isAudioTab
    ? {
        filters: [{ name: '音频文件', extensions: AUDIO_EXTENSIONS }],
        allowed: AUDIO_EXTENSIONS,
        hint: '支持 MP3 / WAV / FLAC / AAC / M4A / OGG / OPUS / WMA'
      }
    : {
        filters: [{ name: '视频文件', extensions: VIDEO_EXTENSIONS }],
        allowed: VIDEO_EXTENSIONS,
        hint: '支持 MP4 / MKV / MOV / AVI / FLV / WebM / WMV / TS'
      }

  const handleSubmit = async (): Promise<void> => {
    if (files.length === 0) return
    setSubmitting(true)
    try {
      const inputPaths = files.map((f) => f.path)
      const title =
        files.length === 1 ? files[0].name : `${files[0].name} 等 ${files.length} 个文件`

      if (tab === 'video-compress') {
        const useHwAccel = Boolean(settings?.useHwAccel)
        let compressOptions: Record<string, unknown>
        if (compressMode === 'preset') {
          compressOptions = {
            mode: 'preset',
            preset,
            codec,
            useHwAccel,
            preventSizeIncrease
          }
        } else if (compressMode === 'target-size') {
          const clampedTargetMB = clampNumericInput(targetSizeMBInput, 1, 4096, 25, false)
          setTargetSizeMBInput(String(clampedTargetMB))
          compressOptions = {
            mode: 'target-size',
            targetSizeMB: clampedTargetMB,
            codec,
            useHwAccel
          }
        } else {
          compressOptions = {
            mode: 'custom',
            codec,
            crf,
            resolution,
            fps,
            useHwAccel,
            preventSizeIncrease
          }
        }
        await submitTask({
          type: 'video-compress',
          title,
          inputPaths,
          options: compressOptions
        })
      } else if (tab === 'video-convert') {
        const clampedGifFps = Math.min(24, Math.max(6, Math.round(gifFps)))
        const clampedGifWidth = Math.min(1920, Math.max(64, Math.round(gifWidth)))
        await submitTask({
          type: 'video-convert',
          title,
          inputPaths,
          options: {
            format: videoFormat,
            ...(videoFormat === 'gif' ? { fps: clampedGifFps, width: clampedGifWidth } : {})
          }
        })
      } else if (tab === 'video-extract-audio' || tab === 'audio-convert') {
        const effectiveSampleRateStr =
          audioFormat === 'opus' && sampleRate === '44100' ? '48000' : sampleRate
        let effectiveBitrate = audioBitrate
        if (audioFormat === 'ogg' && effectiveSampleRateStr === '16000') {
          const cap = channels === '1' ? 64 : 128
          const cur = parseInt(audioBitrate, 10)
          if (Number.isFinite(cur) && cur > cap) {
            effectiveBitrate = `${cap}k`
          }
        }
        await submitTask({
          type: tab,
          title,
          inputPaths,
          options: {
            format: audioFormat,
            bitrate: effectiveBitrate,
            sampleRate: effectiveSampleRateStr ? Number(effectiveSampleRateStr) : undefined,
            channels: channels ? Number(channels) : undefined
          }
        })
      }
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="mx-auto max-w-[1120px] pb-8">
      <PageHeader
        title="音视频中心"
        subtitle="内置 FFmpeg 与硬件加速检测，支持视频瘦身、双通道高质量 GIF 与音轨提取"
        badge={isHwAvailable ? `GPU: ${activeEncoder}` : 'FFmpeg CPU'}
      />

      <SubTabs tabs={TABS} activeId={tab} onChange={handleTabChange} />

      <div className="space-y-4">
        <DropZone
          compact={files.length > 0}
          onFilesAdded={addFiles}
          acceptFilters={acceptConfig.filters}
          allowedExtensions={acceptConfig.allowed}
          multiple
          title={isAudioTab ? '拖入需要转换或压缩的音频文件' : '拖入视频文件'}
          hint={acceptConfig.hint}
        />

        <FileListBar
          files={files}
          onRemove={(i) => {
            const removed = files[i]
            setFiles((prev) => prev.filter((_, idx) => idx !== i))
            if (removed) {
              probedPathsRef.current.delete(removed.path)
              setMediaInfos((prev) => {
                if (!(removed.path in prev)) return prev
                const next = { ...prev }
                delete next[removed.path]
                return next
              })
            }
          }}
          onClear={() => {
            probedPathsRef.current.clear()
            setFiles([])
            setMediaInfos({})
          }}
          renderExtra={(file) => {
            const info = mediaInfos[file.path]
            if (!info) return null
            return (
              <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-medium text-slate-500 dark:text-slate-400">
                {info.width && info.height && (
                  <span className="rounded bg-slate-100 px-1.5 py-0.5 dark:bg-slate-800">
                    {info.width}×{info.height}
                  </span>
                )}
                <span className="rounded bg-slate-100 px-1.5 py-0.5 dark:bg-slate-800">
                  {formatDuration(info.durationSec)}
                </span>
                {info.bitrate && (
                  <span className="rounded bg-slate-100 px-1.5 py-0.5 dark:bg-slate-800">
                    {formatBitrate(info.bitrate)}
                  </span>
                )}
              </div>
            )
          }}
        />

        {/* Video Compress */}
        {tab === 'video-compress' && (
          <SectionCard title="压缩参数">
            <div className="mb-4 grid grid-cols-1 gap-3 md:grid-cols-3">
              {[
                { id: 'preset', title: '预设档位', desc: '轻量 / 均衡 / 极限' },
                { id: 'custom', title: '自定义 CRF', desc: '精确控制画质与帧率' },
                { id: 'target-size', title: '目标体积 (MB)', desc: '微信/邮件限制精确控制' }
              ].map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setCompressMode(m.id as 'preset' | 'custom' | 'target-size')}
                  className={`rounded-xl border p-3 text-left ${
                    compressMode === m.id
                      ? 'border-blue-500 bg-blue-50/70 dark:border-blue-400 dark:bg-blue-950/40'
                      : 'border-slate-200 dark:border-slate-700'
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

            {compressMode === 'preset' && (
              <div className="mb-4 grid grid-cols-3 gap-3">
                {[
                  { id: 'light', label: '轻度压缩', desc: 'CRF 22 · 高画质 · 约 75% 体积' },
                  { id: 'balanced', label: '均衡压缩（推荐）', desc: 'CRF 26 · 最高 1080p · 约 50% 体积' },
                  { id: 'extreme', label: '极限压缩', desc: 'CRF 31 · 最高 720p · 约 32% 体积' }
                ].map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setPreset(p.id as 'light' | 'balanced' | 'extreme')}
                    className={`rounded-xl border px-3 py-2.5 text-left transition-all ${
                      preset === p.id
                        ? 'border-indigo-500 bg-indigo-50/70 text-indigo-700 ring-1 ring-indigo-500/15 dark:border-indigo-400 dark:bg-indigo-950/40 dark:text-indigo-300'
                        : 'border-slate-200 text-slate-600 hover:border-indigo-300 dark:border-slate-700 dark:text-slate-300'
                    }`}
                  >
                    <div className="text-xs font-bold">{p.label}</div>
                    <div className="mt-0.5 text-[11px] opacity-75">{p.desc}</div>
                  </button>
                ))}
              </div>
            )}

            {compressMode === 'custom' && (
              <div className="mb-4 grid grid-cols-1 gap-4 md:grid-cols-3">
                <div>
                  <label className={labelClass}>画质系数 CRF ({crf}，越小越清晰)</label>
                  <input
                    type="range"
                    min={18}
                    max={36}
                    value={crf}
                    onChange={(e) => setCrf(Number(e.target.value))}
                    className="mt-2 w-full accent-blue-600"
                  />
                </div>
                <div>
                  <label className={labelClass}>最大分辨率</label>
                  <select
                    value={resolution}
                    onChange={(e) =>
                      setResolution(e.target.value as 'original' | '1080p' | '720p' | '480p')
                    }
                    className={inputClass}
                  >
                    <option value="original">保持原始</option>
                    <option value="1080p">限制 1080p</option>
                    <option value="720p">限制 720p</option>
                    <option value="480p">限制 480p</option>
                  </select>
                </div>
                <div>
                  <label className={labelClass}>帧率 (FPS)</label>
                  <select
                    value={fps}
                    onChange={(e) =>
                      setFps(
                        e.target.value === 'original'
                          ? 'original'
                          : (Number(e.target.value) as 24 | 30 | 60)
                      )
                    }
                    className={inputClass}
                  >
                    <option value="original">保持原始</option>
                    <option value="60">60 FPS</option>
                    <option value="30">30 FPS</option>
                    <option value="24">24 FPS</option>
                  </select>
                </div>
              </div>
            )}

            {(compressMode === 'preset' || compressMode === 'custom') &&
              estimatedCompressedBytes !== null &&
              estimatedRatioPct !== null &&
              estimatedSavedPct !== null && (
                <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200/80 bg-slate-50/80 px-3.5 py-2.5 text-xs dark:border-slate-700/80 dark:bg-slate-800/50">
                  <div className="flex flex-wrap items-center gap-2 text-slate-600 dark:text-slate-300">
                    <TrendingDown className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                    <span>
                      {probedEntries.length > 1
                        ? `共 ${probedEntries.length} 个视频预计输出：`
                        : '预计压缩后体积：'}
                      <strong className="text-blue-600 dark:text-blue-400">
                        约 {formatBytes(estimatedCompressedBytes)}
                      </strong>
                    </span>
                    <span className="text-[11px] text-slate-400 dark:text-slate-500">
                      （原 {formatBytes(totalSourceBytes)} · 约 {estimatedRatioPct}%）
                    </span>
                    <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300">
                      预计减小 ~{estimatedSavedPct}%
                    </span>
                  </div>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                      preventSizeIncrease
                        ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300'
                        : 'bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300'
                    }`}
                  >
                    {preventSizeIncrease ? '防膨胀保护已开启' : '防膨胀已关闭，体积不保证变小'}
                  </span>
                </div>
              )}

            {compressMode === 'target-size' && (
              <div className="mb-4 grid grid-cols-1 gap-4 md:grid-cols-2">
                <div>
                  <label className={labelClass}>目标文件体积 (MB)</label>
                  <input
                    type="number"
                    min={1}
                    max={4096}
                    step="any"
                    value={targetSizeMBInput}
                    onChange={(e) => setTargetSizeMBInput(e.target.value)}
                    onBlur={() =>
                      setTargetSizeMBInput(
                        String(clampNumericInput(targetSizeMBInput, 1, 4096, 25, false))
                      )
                    }
                    className={inputClass}
                  />
                </div>
                <div className="flex items-end pb-2 text-xs text-slate-500 dark:text-slate-400">
                  {estimatedKbps !== null ? (
                    <span>
                      {firstInfo && firstInfo.sizeBytes > 0
                        ? `原体积 ${formatBytes(firstInfo.sizeBytes)} · `
                        : ''}
                      估算视频码率：
                      <strong className="text-blue-600 dark:text-blue-400">
                        ~{estimatedKbps} kbps
                      </strong>{' '}
                      （音频 96 kbps AAC）
                    </span>
                  ) : (
                    <span>添加视频后将根据时长自动估算目标码率</span>
                  )}
                </div>
              </div>
            )}

            <div className="space-y-3 border-t border-slate-100 pt-4 dark:border-slate-800">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                  编码格式：
                </span>
                {(['h264', 'h265'] as const).map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setCodec(c)}
                    className={`rounded-lg border px-3 py-1.5 text-xs font-bold uppercase transition-colors ${
                      codec === c
                        ? 'border-blue-500 bg-blue-600 text-white'
                        : 'border-slate-200 text-slate-600 hover:border-blue-300 dark:border-slate-700 dark:text-slate-300'
                    }`}
                  >
                    {c === 'h264' ? 'H.264 (兼容性最佳)' : 'H.265 / HEVC (更省空间)'}
                  </button>
                ))}
              </div>

              <div
                className={`grid grid-cols-1 gap-3 ${
                  compressMode !== 'target-size' ? 'md:grid-cols-2' : ''
                }`}
              >
                <label
                  title="QSV / NVENC 硬件编码优先提升压制速度，同参数下压缩率略低于 CPU 软压；配合智能防膨胀可兼顾速度与体积"
                  className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-slate-200/80 bg-slate-50/70 px-3.5 py-2.5 transition-colors hover:border-blue-300 dark:border-slate-800 dark:bg-slate-800/40 dark:hover:border-slate-700"
                >
                  <input
                    type="checkbox"
                    checked={Boolean(settings?.useHwAccel)}
                    disabled={!isHwAvailable}
                    onChange={(e) => void updateSettings({ useHwAccel: e.target.checked })}
                    className="mt-0.5 h-4 w-4 shrink-0 rounded accent-blue-600 disabled:opacity-40"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200">
                      <Cpu className="h-3.5 w-3.5 shrink-0 text-blue-500" />
                      <span>启用 GPU 硬件加速</span>
                      <span className="rounded-full bg-slate-200/80 px-2 py-0.5 text-[10px] font-semibold text-slate-600 dark:bg-slate-700/80 dark:text-slate-300">
                        {hwEnabled ? activeEncoder : isHwAvailable ? '已关闭' : '无可用 GPU 编码器'}
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
                      {compressMode === 'target-size'
                        ? 'QSV / NVENC 硬件编码优先提升压制速度，目标体积模式将自动按目标码率控码'
                        : 'QSV / NVENC 硬件编码优先提速，同参数下体积常略大于 CPU；开启「智能防膨胀」可兼顾速度与体积'}
                    </p>
                  </div>
                </label>

                {(compressMode === 'preset' || compressMode === 'custom') && (
                  <label
                    className={`flex cursor-pointer items-start gap-2.5 rounded-xl border px-3.5 py-2.5 transition-colors ${
                      preventSizeIncrease
                        ? 'border-emerald-200/80 bg-emerald-50/40 hover:border-emerald-300 dark:border-emerald-500/25 dark:bg-emerald-950/20 dark:hover:border-emerald-500/40'
                        : 'border-slate-200/80 bg-slate-50/70 hover:border-slate-300 dark:border-slate-800 dark:bg-slate-800/40 dark:hover:border-slate-700'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={preventSizeIncrease}
                      onChange={(e) => setPreventSizeIncrease(e.target.checked)}
                      className="mt-0.5 h-4 w-4 shrink-0 rounded accent-emerald-600"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5 text-xs font-semibold text-slate-800 dark:text-slate-100">
                        <ShieldCheck
                          className={`h-3.5 w-3.5 shrink-0 ${
                            preventSizeIncrease
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-slate-400 dark:text-slate-500'
                          }`}
                        />
                        <span>智能防膨胀（确保压缩后小于原文件）</span>
                      </div>
                      <p className="mt-1 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
                        自动按原视频码率限码；若 GPU 硬件压缩体积未明显减小，自动切换高压缩率编码重压
                      </p>
                    </div>
                  </label>
                )}
              </div>
            </div>
          </SectionCard>
        )}

        {/* Video Convert / GIF */}
        {tab === 'video-convert' && (
          <SectionCard title="输出容器 / 格式">
            <div className="mb-4 flex flex-wrap gap-2">
              {['mp4', 'mkv', 'mov', 'avi', 'flv', 'webm', 'wmv', 'ts', 'gif'].map((fmt) => (
                <button
                  key={fmt}
                  type="button"
                  onClick={() => setVideoFormat(fmt)}
                  className={`rounded-xl border px-3.5 py-2 text-xs font-bold uppercase ${
                    videoFormat === fmt
                      ? 'border-blue-500 bg-blue-50 text-blue-700 dark:border-blue-400 dark:bg-blue-950/40 dark:text-blue-300'
                      : 'border-slate-200 text-slate-600 hover:border-blue-300 dark:border-slate-700 dark:text-slate-300'
                  }`}
                >
                  {fmt === 'gif' ? 'GIF 动图' : fmt}
                </button>
              ))}
            </div>

            {videoFormat === 'gif' && (
              <div className="grid grid-cols-1 gap-4 border-t border-slate-100 pt-4 md:grid-cols-2 dark:border-slate-800">
                <div>
                  <label className={labelClass}>GIF 帧率 ({gifFps} FPS)</label>
                  <input
                    type="range"
                    min={6}
                    max={24}
                    value={gifFps}
                    onChange={(e) => setGifFps(Number(e.target.value))}
                    className="mt-2 w-full accent-blue-600"
                  />
                </div>
                <div>
                  <label className={labelClass}>GIF 宽度 (px，等比缩放)</label>
                  <select
                    value={gifWidth}
                    onChange={(e) => setGifWidth(Number(e.target.value))}
                    className={inputClass}
                  >
                    <option value={320}>320 px（超小表情包）</option>
                    <option value={480}>480 px（均衡推荐）</option>
                    <option value={640}>640 px（高清动图）</option>
                    <option value={800}>800 px（超清演示）</option>
                  </select>
                </div>
              </div>
            )}
          </SectionCard>
        )}

        {/* Extract Audio / Audio Convert */}
        {(tab === 'video-extract-audio' || tab === 'audio-convert') && (
          <SectionCard title="音频编码参数">
            <div className="grid grid-cols-1 gap-4 md:grid-cols-4">
              <div>
                <label className={labelClass}>目标格式</label>
                <select
                  value={audioFormat}
                  onChange={(e) => setAudioFormat(e.target.value)}
                  className={inputClass}
                >
                  <option value="mp3">MP3（通用有损）</option>
                  <option value="wav">WAV（无损 PCM）</option>
                  <option value="flac">FLAC（无损压缩）</option>
                  <option value="aac">AAC（高效音频）</option>
                  <option value="m4a">M4A（Apple 兼容）</option>
                  <option value="ogg">OGG（Vorbis）</option>
                  <option value="opus">OPUS（语音高压缩）</option>
                </select>
              </div>
              <div>
                <label className={labelClass}>比特率</label>
                <select
                  value={audioBitrate}
                  disabled={audioFormat === 'wav' || audioFormat === 'flac'}
                  onChange={(e) => setAudioBitrate(e.target.value)}
                  className={`${inputClass} disabled:opacity-45`}
                >
                  {AUDIO_BITRATE_OPTIONS.map((opt) => (
                    <option
                      key={opt.value}
                      value={opt.value}
                      disabled={oggMaxBitrateKbps !== null && opt.kbps > oggMaxBitrateKbps}
                    >
                      {opt.label}
                    </option>
                  ))}
                </select>
                {oggMaxBitrateKbps !== null && (
                  <p className="mt-1 text-[11px] text-amber-600 dark:text-amber-400">
                    {channels === '1'
                      ? 'OGG 16000 Hz 单声道上限 64 kbps'
                      : 'OGG 16000 Hz 立体声上限 128 kbps（单声道源建议 64 kbps）'}
                  </p>
                )}
              </div>
              <div>
                <label className={labelClass}>采样率</label>
                <select
                  value={sampleRate}
                  onChange={(e) => setSampleRate(e.target.value)}
                  className={inputClass}
                >
                  <option value="">保持原始</option>
                  <option value="48000">48000 Hz</option>
                  {audioFormat !== 'opus' && <option value="44100">44100 Hz</option>}
                  {audioFormat === 'opus' && <option value="24000">24000 Hz</option>}
                  <option value="16000">16000 Hz（语音识别）</option>
                </select>
                {audioFormat === 'opus' && (
                  <p className="mt-1 text-[11px] text-slate-400 dark:text-slate-500">
                    Opus 仅支持 48000/24000/16000 Hz
                  </p>
                )}
              </div>
              <div>
                <label className={labelClass}>声道</label>
                <select
                  value={channels}
                  onChange={(e) => setChannels(e.target.value)}
                  className={inputClass}
                >
                  <option value="">保持原始</option>
                  <option value="2">立体声 (2ch)</option>
                  <option value="1">单声道 (1ch)</option>
                </select>
              </div>
            </div>
          </SectionCard>
        )}

        <ActionFooter
          summary={
            files.length === 0
              ? isAudioTab
                ? '请先拖入或选择音频文件'
                : '请先拖入或选择视频文件'
              : `已就绪 ${files.length} 个文件 · 队列将按并发限制依次执行`
          }
          disabled={files.length === 0}
          loading={submitting}
          onSubmit={() => void handleSubmit()}
        />
      </div>
    </div>
  )
}
