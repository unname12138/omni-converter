import { execFile, spawn } from 'node:child_process'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import type { MediaInfoResult } from '../../shared/types'
import { getFfmpegPath, getFfprobePath } from '../utils/envDetector'
import { getUniqueOutputPath } from './imageEngine'

const execFileAsync = promisify(execFile)

export interface MediaEngineCallbacks {
  onProgress?: (progress: number, stage?: string) => void
  signal?: AbortSignal
  useHwAccel?: boolean
  preferredH264Encoder?: string
  preferredH265Encoder?: string
}

interface FfprobeStream {
  codec_type?: string
  codec_name?: string
  width?: number
  height?: number
  avg_frame_rate?: string
  r_frame_rate?: string
  duration?: string
  bit_rate?: string
  channels?: number
  sample_rate?: string
}

interface FfprobeResponse {
  format?: {
    duration?: string
    size?: string
    bit_rate?: string
  }
  streams?: FfprobeStream[]
}

interface DetailedMediaProbe {
  info: MediaInfoResult
  videoBitrate?: number
  audioBitrate?: number
  audioChannels?: number
  audioSampleRate?: number
}

interface VideoCompressPlan {
  mode: 'preset' | 'custom' | 'target-size'
  crf: number
  filters: string[]
  preventSizeIncrease: boolean
  ratio: number
  maxVideoKbps?: number
  effectiveAudioKbps: number
  budgetAudioKbps: number
  audioArgs: string[]
}

const EVEN_SCALE_FILTER = "scale='trunc(iw/2)*2':'trunc(ih/2)*2'"
const OPUS_VALID_SAMPLE_RATES = new Set([8000, 12000, 16000, 24000, 48000])
const H264_CONVERT_FORMATS = new Set(['mp4', 'mov', 'mkv', 'flv', 'ts'])
const ANTI_INFLATION_STAGE = '首次压缩体积未明显减小，正在切换高压缩率软件编码重压...'

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

function createAbortError(message = 'Task cancelled'): Error {
  const err = new Error(message)
  err.name = 'AbortError'
  return err
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw createAbortError()
  }
}

function parseFrameRate(raw?: string): number | undefined {
  if (!raw || raw === '0/0') return undefined
  const parts = raw.split('/')
  if (parts.length === 2) {
    const num = Number(parts[0])
    const den = Number(parts[1])
    if (Number.isFinite(num) && Number.isFinite(den) && den > 0) {
      const fps = num / den
      return fps > 0 && fps < 1000 ? Math.round(fps * 100) / 100 : undefined
    }
  }
  const direct = Number(raw)
  return Number.isFinite(direct) && direct > 0 && direct < 1000
    ? Math.round(direct * 100) / 100
    : undefined
}

function killProcessTree(pid: number | undefined): void {
  if (!pid) return
  if (process.platform === 'win32') {
    execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {})
  } else {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {
      // Process may already have exited
    }
  }
}

function runFfmpeg(
  ffmpegPath: string,
  args: string[],
  durationSec: number,
  options: {
    signal?: AbortSignal
    onRatio?: (ratio: number) => void
  } = {}
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(createAbortError())
      return
    }

    const fullArgs = ['-hide_banner', '-progress', 'pipe:1', '-nostats', ...args]
    const child = spawn(ffmpegPath, fullArgs, {
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    })

    let aborted = false
    let settled = false
    let stdoutBuf = ''
    let stderrTail = ''

    const finish = (err?: Error): void => {
      if (settled) return
      settled = true
      if (options.signal) {
        options.signal.removeEventListener('abort', onAbort)
      }
      if (err) {
        reject(err)
      } else {
        resolve()
      }
    }

    const onAbort = (): void => {
      aborted = true
      try {
        child.kill('SIGTERM')
      } catch {
        // Ignore if already dead
      }
      killProcessTree(child.pid)
      finish(createAbortError())
    }

    if (options.signal) {
      options.signal.addEventListener('abort', onAbort, { once: true })
    }

    child.stdout.on('data', (chunk: Buffer) => {
      if (durationSec <= 0 || !options.onRatio) return
      stdoutBuf += chunk.toString('utf8')
      const lines = stdoutBuf.split(/\r?\n/)
      stdoutBuf = lines.pop() ?? ''

      let timeUs: number | null = null
      for (const line of lines) {
        if (line.startsWith('out_time_us=')) {
          const val = Number(line.slice('out_time_us='.length))
          if (Number.isFinite(val) && val >= 0) {
            timeUs = val
          }
        } else if (line.startsWith('out_time_ms=') && timeUs === null) {
          const val = Number(line.slice('out_time_ms='.length))
          if (Number.isFinite(val) && val >= 0) {
            timeUs = val
          }
        }
      }

      if (timeUs !== null) {
        const ratio = Math.min(0.99, Math.max(0, timeUs / (durationSec * 1_000_000)))
        options.onRatio(ratio)
      }
    })

    child.stderr.on('data', (chunk: Buffer) => {
      stderrTail += chunk.toString('utf8')
      if (stderrTail.length > 4096) {
        stderrTail = stderrTail.slice(-4096)
      }
    })

    child.on('error', (err) => {
      if (aborted) {
        finish(createAbortError())
      } else {
        finish(err)
      }
    })

    child.on('close', (code) => {
      if (aborted) {
        finish(createAbortError())
        return
      }
      if (code === 0) {
        options.onRatio?.(1)
        finish()
      } else {
        const detail = stderrTail.trim().split(/\r?\n/).slice(-6).join('\n')
        finish(new Error(`FFmpeg exited with code ${code}${detail ? `: ${detail}` : ''}`))
      }
    })
  })
}

async function probeMediaDetailed(filePath: string): Promise<DetailedMediaProbe> {
  const ffprobePath = getFfprobePath()
  if (!ffprobePath) {
    throw new Error('ffprobe binary not found')
  }

  const { stdout } = await execFileAsync(
    ffprobePath,
    ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', filePath],
    {
      windowsHide: true,
      timeout: 15000,
      maxBuffer: 10 * 1024 * 1024
    }
  )

  const data = JSON.parse(stdout) as FfprobeResponse
  const streams = data.streams ?? []
  const videoStream = streams.find((s) => s.codec_type === 'video')
  const audioStream = streams.find((s) => s.codec_type === 'audio')

  let durationSec = Number(data.format?.duration ?? 0)
  if (!Number.isFinite(durationSec) || durationSec <= 0) {
    for (const s of streams) {
      const d = Number(s.duration ?? 0)
      if (Number.isFinite(d) && d > durationSec) {
        durationSec = d
      }
    }
  }

  let sizeBytes = Number(data.format?.size ?? 0)
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) {
    sizeBytes = fs.statSync(filePath).size
  }

  const safeDurationSec = Number.isFinite(durationSec) ? Math.max(0, durationSec) : 0

  const rawBitrate = Number(data.format?.bit_rate ?? 0)
  const bitrate = Number.isFinite(rawBitrate) && rawBitrate > 0 ? Math.round(rawBitrate) : undefined

  const rawAudioBitrate = Number(audioStream?.bit_rate ?? 0)
  const audioBitrate =
    Number.isFinite(rawAudioBitrate) && rawAudioBitrate > 0
      ? Math.round(rawAudioBitrate)
      : undefined

  const rawVideoBitrate = Number(videoStream?.bit_rate ?? 0)
  let videoBitrate: number | undefined =
    Number.isFinite(rawVideoBitrate) && rawVideoBitrate > 0
      ? Math.round(rawVideoBitrate)
      : undefined

  if (videoStream && videoBitrate === undefined && bitrate !== undefined) {
    const derived = bitrate - (audioBitrate ?? 0)
    if (derived > 0) {
      videoBitrate = Math.round(derived)
    }
  }
  if (videoStream && videoBitrate === undefined && sizeBytes > 0 && safeDurationSec > 0) {
    const derived = (sizeBytes * 8) / safeDurationSec - (audioBitrate ?? 0)
    if (derived > 0) {
      videoBitrate = Math.round(derived)
    }
  }

  const audioChannels =
    typeof audioStream?.channels === 'number' && audioStream.channels > 0
      ? audioStream.channels
      : undefined
  const rawSampleRate = Number(audioStream?.sample_rate ?? 0)
  const audioSampleRate =
    Number.isFinite(rawSampleRate) && rawSampleRate > 0 ? Math.round(rawSampleRate) : undefined

  return {
    info: {
      durationSec: safeDurationSec,
      width: videoStream?.width,
      height: videoStream?.height,
      fps: parseFrameRate(videoStream?.avg_frame_rate) ?? parseFrameRate(videoStream?.r_frame_rate),
      videoCodec: videoStream?.codec_name,
      audioCodec: audioStream?.codec_name,
      bitrate,
      sizeBytes
    },
    videoBitrate,
    audioBitrate,
    audioChannels,
    audioSampleRate
  }
}

export async function probeMedia(filePath: string): Promise<MediaInfoResult> {
  const { info } = await probeMediaDetailed(filePath)
  return info
}

function buildScaleFilter(resolution: string): string {
  switch (resolution) {
    case '1080p':
      return "scale=-2:'trunc(min(1080,ih)/2)*2'"
    case '720p':
      return "scale=-2:'trunc(min(720,ih)/2)*2'"
    case '480p':
      return "scale=-2:'trunc(min(480,ih)/2)*2'"
    default:
      return EVEN_SCALE_FILTER
  }
}

export function buildEncoderQualityArgs(encoder: string, crf: number): string[] {
  if (encoder.includes('_nvenc')) {
    const cq = clamp(Math.round(crf + 3), 18, 45)
    return ['-preset', 'p5', '-cq', String(cq), '-b:v', '0']
  }
  if (encoder.includes('_qsv')) {
    const quality = clamp(Math.round(crf + 4), 18, 45)
    return ['-preset', 'medium', '-global_quality', String(quality)]
  }
  if (encoder.includes('_amf')) {
    const qp = clamp(Math.round(crf + 4), 18, 45)
    return ['-rc', 'cqp', '-qp_i', String(qp), '-qp_p', String(qp)]
  }
  return ['-preset', 'medium', '-crf', String(crf)]
}

function resolveVideoCompressPlan(
  probed: DetailedMediaProbe,
  options: Record<string, unknown>
): VideoCompressPlan {
  const rawMode = String(options.mode ?? 'preset')
  const mode: 'preset' | 'custom' | 'target-size' =
    rawMode === 'custom' || rawMode === 'target-size' ? rawMode : 'preset'
  const preset = String(options.preset ?? 'balanced')
  const preventSizeIncrease = options.preventSizeIncrease !== false

  let crf = 26
  let resolution = 'original'
  let targetAudioKbps = 128
  let targetFps: unknown = 'original'

  if (mode === 'preset') {
    // Preset mode always enforces its own resolution cap and original FPS
    if (preset === 'light') {
      crf = 22
      resolution = 'original'
      targetAudioKbps = 128
    } else if (preset === 'extreme') {
      crf = 31
      resolution = '720p'
      targetAudioKbps = 96
    } else {
      crf = 26
      resolution = '1080p'
      targetAudioKbps = 128
    }
    targetFps = 'original'
  } else if (mode === 'custom') {
    crf = clamp(Math.round(Number(options.crf) || 26), 12, 45)
    resolution = String(options.resolution ?? 'original')
    targetFps = options.fps ?? 'original'
    targetAudioKbps = options.audioBitrate
      ? Math.max(48, parseInt(String(options.audioBitrate), 10) || 128)
      : 128
  } else {
    resolution = String(options.resolution ?? 'original')
    targetFps = options.fps ?? 'original'
    targetAudioKbps = options.audioBitrate
      ? Math.max(48, parseInt(String(options.audioBitrate), 10) || 96)
      : 96
  }

  const filters: string[] = [buildScaleFilter(resolution)]
  if (targetFps && targetFps !== 'original') {
    const fps = Number(targetFps)
    if (Number.isFinite(fps) && fps > 0) {
      filters.push(`fps=${fps}`)
    }
  }

  const hasAudio = Boolean(probed.info.audioCodec)
  const sourceAudioKbps =
    probed.audioBitrate && probed.audioBitrate > 0 ? probed.audioBitrate / 1000 : undefined
  const effectiveAudioKbps = hasAudio
    ? sourceAudioKbps
      ? Math.min(targetAudioKbps, Math.max(48, Math.round(sourceAudioKbps)))
      : targetAudioKbps
    : 0
  const isSourceAac = probed.info.audioCodec?.toLowerCase() === 'aac'
  const copyAudio = Boolean(
    hasAudio && isSourceAac && sourceAudioKbps && sourceAudioKbps <= effectiveAudioKbps * 1.05
  )
  const budgetAudioKbps = hasAudio
    ? copyAudio && sourceAudioKbps
      ? sourceAudioKbps
      : effectiveAudioKbps
    : 0
  const audioArgs: string[] = !hasAudio
    ? ['-an']
    : copyAudio
      ? ['-c:a', 'copy']
      : ['-c:a', 'aac', '-b:a', `${effectiveAudioKbps}k`]

  const ratio =
    mode === 'preset'
      ? preset === 'light'
        ? 0.78
        : preset === 'extreme'
          ? 0.35
          : 0.55
      : mode === 'custom'
        ? crf <= 18
          ? 0.9
          : crf <= 22
            ? 0.82
            : Math.max(0.28, 0.85 - (crf - 20) * 0.045)
        : 0.72

  const sourceVideoKbps =
    probed.videoBitrate && probed.videoBitrate > 0 ? probed.videoBitrate / 1000 : undefined
  const maxVideoKbps =
    (mode === 'preset' || mode === 'custom') &&
    preventSizeIncrease &&
    sourceVideoKbps !== undefined &&
    sourceVideoKbps > 0
      ? Math.max(120, Math.round(sourceVideoKbps * ratio))
      : undefined

  return {
    mode,
    crf,
    filters,
    preventSizeIncrease,
    ratio,
    maxVideoKbps,
    effectiveAudioKbps,
    budgetAudioKbps,
    audioArgs
  }
}

function buildVideoCompressArgs(
  inputPath: string,
  outputPath: string,
  encoder: string,
  plan: VideoCompressPlan,
  probed: DetailedMediaProbe,
  options: Record<string, unknown>,
  codec: 'h264' | 'h265'
): string[] {
  const args: string[] = ['-y', '-i', inputPath, '-vf', plan.filters.join(','), '-c:v', encoder]

  if (plan.mode === 'target-size') {
    const targetSizeMB = Math.max(0.1, Number(options.targetSizeMB) || 10)
    const targetBytes = targetSizeMB * 1024 * 1024
    const duration = Math.max(0.1, probed.info.durationSec || 1)
    const audioBps = plan.budgetAudioKbps * 1000
    const rawVideoBps = Math.floor((targetBytes * 8) / duration - audioBps)
    const videoBps = Math.max(150_000, rawVideoBps)
    args.push(
      '-b:v',
      String(videoBps),
      '-maxrate',
      String(Math.floor(videoBps * 1.2)),
      '-bufsize',
      String(videoBps * 2)
    )
  } else {
    args.push(...buildEncoderQualityArgs(encoder, plan.crf))
    if (plan.maxVideoKbps !== undefined) {
      args.push('-maxrate', `${plan.maxVideoKbps}k`, '-bufsize', `${plan.maxVideoKbps * 2}k`)
    }
  }

  args.push('-pix_fmt', 'yuv420p')
  if (codec === 'h265') {
    args.push('-tag:v', 'hvc1')
  }

  args.push(...plan.audioArgs)
  args.push('-movflags', '+faststart', outputPath)
  return args
}

function buildAntiInflationRetryArgs(
  inputPath: string,
  outputPath: string,
  cpuEncoder: 'libx264' | 'libx265',
  plan: VideoCompressPlan,
  targetVideoKbps: number,
  codec: 'h264' | 'h265'
): string[] {
  const args: string[] = [
    '-y',
    '-i',
    inputPath,
    '-vf',
    plan.filters.join(','),
    '-c:v',
    cpuEncoder,
    '-preset',
    'medium',
    '-b:v',
    `${targetVideoKbps}k`,
    '-maxrate',
    `${Math.round(targetVideoKbps * 1.25)}k`,
    '-bufsize',
    `${targetVideoKbps * 2}k`,
    '-pix_fmt',
    'yuv420p'
  ]

  if (codec === 'h265') {
    args.push('-tag:v', 'hvc1')
  }

  args.push(...plan.audioArgs)
  args.push('-movflags', '+faststart', outputPath)
  return args
}

async function replaceFile(srcPath: string, destPath: string): Promise<void> {
  try {
    await fsp.rename(srcPath, destPath)
  } catch {
    await fsp.rm(destPath, { force: true })
    await fsp.rename(srcPath, destPath)
  }
}

function buildVideoConvertArgs(
  inputPath: string,
  outputPath: string,
  format: string,
  hasAudio: boolean,
  encoder = 'libx264',
  codec: 'h264' | 'h265' = 'h264'
): string[] {
  const args: string[] = ['-y', '-i', inputPath, '-vf', EVEN_SCALE_FILTER]

  switch (format) {
    case 'webm':
      args.push('-c:v', 'libvpx-vp9', '-crf', '32', '-b:v', '0', '-row-mt', '1', '-pix_fmt', 'yuv420p')
      args.push(...(hasAudio ? ['-c:a', 'libopus', '-b:a', '128k'] : ['-an']))
      break
    case 'wmv':
      args.push('-c:v', 'wmv2', '-q:v', '4', '-pix_fmt', 'yuv420p')
      // wmav2 supports at most 2 channels; downmix 5.1/surround cleanly
      args.push(...(hasAudio ? ['-c:a', 'wmav2', '-ac', '2', '-b:a', '128k'] : ['-an']))
      break
    case 'avi':
      args.push('-c:v', 'mpeg4', '-q:v', '5', '-pix_fmt', 'yuv420p')
      args.push(...(hasAudio ? ['-c:a', 'libmp3lame', '-b:a', '128k'] : ['-an']))
      break
    case 'flv':
    case 'ts':
    case 'mkv':
      args.push('-c:v', encoder, ...buildEncoderQualityArgs(encoder, 23), '-pix_fmt', 'yuv420p')
      args.push(...(hasAudio ? ['-c:a', 'aac', '-b:a', '128k'] : ['-an']))
      break
    case 'mov':
    case 'mp4':
    default:
      args.push('-c:v', encoder, ...buildEncoderQualityArgs(encoder, 23), '-pix_fmt', 'yuv420p')
      if (codec === 'h265') {
        args.push('-tag:v', 'hvc1')
      }
      args.push(...(hasAudio ? ['-c:a', 'aac', '-b:a', '128k'] : ['-an']))
      args.push('-movflags', '+faststart')
      break
  }

  args.push(outputPath)
  return args
}

function parseBitrateKbps(raw: string): number | null {
  const trimmed = raw.trim().toLowerCase()
  const kMatch = trimmed.match(/^(\d+(?:\.\d+)?)k$/)
  if (kMatch) {
    return Math.round(Number(kMatch[1]))
  }
  const mMatch = trimmed.match(/^(\d+(?:\.\d+)?)m$/)
  if (mMatch) {
    return Math.round(Number(mMatch[1]) * 1000)
  }
  const rawNum = Number(trimmed)
  if (Number.isFinite(rawNum) && rawNum > 0) {
    return rawNum >= 1000 ? Math.round(rawNum / 1000) : Math.round(rawNum)
  }
  return null
}

function buildAudioArgs(
  inputPath: string,
  outputPath: string,
  format: string,
  options: Record<string, unknown>,
  sourceAudio?: { channels?: number; sampleRate?: number }
): string[] {
  let bitrate =
    typeof options.bitrate === 'string' && options.bitrate.trim()
      ? options.bitrate.trim()
      : '192k'

  const rawSampleRate = Number(options.sampleRate)
  let sampleRate =
    Number.isFinite(rawSampleRate) && rawSampleRate > 0 ? Math.round(rawSampleRate) : undefined

  const rawChannels = Number(options.channels)
  const channels = rawChannels === 1 || rawChannels === 2 ? rawChannels : undefined
  const effectiveChannels = channels ?? sourceAudio?.channels ?? 2

  if (format === 'opus') {
    // libopus only supports 8000, 12000, 16000, 24000, 48000 Hz
    if (sampleRate !== undefined && !OPUS_VALID_SAMPLE_RATES.has(sampleRate)) {
      sampleRate = 48000
    }
    const kbps = parseBitrateKbps(bitrate)
    if (kbps !== null && effectiveChannels === 1 && kbps > 256) {
      bitrate = '256k'
    }
  } else if (format === 'ogg') {
    const effectiveSampleRate = sampleRate ?? sourceAudio?.sampleRate
    if (effectiveSampleRate !== undefined && effectiveSampleRate <= 16000) {
      const maxKbps = effectiveChannels === 1 ? 96 : 160
      const kbps = parseBitrateKbps(bitrate)
      if (kbps !== null && kbps > maxKbps) {
        bitrate = `${maxKbps}k`
      }
    }
  }

  const args: string[] = ['-y', '-i', inputPath, '-vn']

  switch (format) {
    case 'mp3':
      args.push('-c:a', 'libmp3lame', '-b:a', bitrate)
      break
    case 'wav':
      args.push('-c:a', 'pcm_s16le')
      break
    case 'flac':
      args.push('-c:a', 'flac')
      break
    case 'aac':
      args.push('-c:a', 'aac', '-b:a', bitrate)
      break
    case 'm4a':
      args.push('-c:a', 'aac', '-b:a', bitrate, '-movflags', '+faststart')
      break
    case 'ogg':
      args.push('-c:a', 'libvorbis', '-b:a', bitrate)
      break
    case 'opus':
      args.push('-c:a', 'libopus', '-b:a', bitrate)
      break
    default:
      throw new Error(`Unsupported audio format: ${format}`)
  }

  if (sampleRate !== undefined) {
    args.push('-ar', String(sampleRate))
  }

  if (channels !== undefined) {
    args.push('-ac', String(channels))
  }

  args.push(outputPath)
  return args
}

async function runFfmpegWithFallback(
  ffmpegPath: string,
  outPath: string,
  durationSec: number,
  primary: { args: string[]; stage: string },
  fallback: { args: string[]; retryStage: string; stage: string } | null,
  signal: AbortSignal | undefined,
  reportRatio: (ratio: number, stage?: string) => void
): Promise<void> {
  try {
    await runFfmpeg(ffmpegPath, primary.args, durationSec, {
      signal,
      onRatio: (r) => reportRatio(r, primary.stage)
    })
  } catch (err) {
    await fsp.rm(outPath, { force: true }).catch(() => {})
    if ((err as Error).name === 'AbortError' || signal?.aborted || !fallback) {
      throw err
    }
    reportRatio(0, fallback.retryStage)
    try {
      await runFfmpeg(ffmpegPath, fallback.args, durationSec, {
        signal,
        onRatio: (r) => reportRatio(r, fallback.stage)
      })
    } catch (fallbackErr) {
      await fsp.rm(outPath, { force: true }).catch(() => {})
      throw fallbackErr
    }
  }
}

export async function runMediaTask(
  type: 'video-compress' | 'video-convert' | 'video-extract-audio' | 'audio-convert',
  inputPaths: string[],
  outputDir: string,
  options: Record<string, unknown>,
  cb?: MediaEngineCallbacks
): Promise<{ outputPaths: string[]; outputSizeBytes: number }> {
  if (inputPaths.length === 0) {
    return { outputPaths: [], outputSizeBytes: 0 }
  }

  const ffmpegPath = getFfmpegPath()
  if (!ffmpegPath) {
    throw new Error('FFmpeg binary not found')
  }

  await fsp.mkdir(outputDir, { recursive: true })

  const outputPaths: string[] = []
  let outputSizeBytes = 0

  for (let i = 0; i < inputPaths.length; i += 1) {
    throwIfAborted(cb?.signal)
    const inputPath = inputPaths[i]
    const parsed = path.parse(inputPath)
    const fileStart = (i / inputPaths.length) * 100
    const fileSpan = 100 / inputPaths.length

    const reportRatio = (ratio: number, stage?: string): void => {
      cb?.onProgress?.(Math.min(100, Math.round(fileStart + ratio * fileSpan)), stage)
    }

    reportRatio(0, `Probing ${parsed.base}`)
    const probed = await probeMediaDetailed(inputPath)
    const { info } = probed
    throwIfAborted(cb?.signal)

    let outPath = ''

    if (type === 'video-compress') {
      const codec: 'h264' | 'h265' = options.codec === 'h265' ? 'h265' : 'h264'
      const cpuEncoder: 'libx264' | 'libx265' = codec === 'h265' ? 'libx265' : 'libx264'
      const hwEncoder = codec === 'h265' ? cb?.preferredH265Encoder : cb?.preferredH264Encoder
      const wantHwAccel =
        typeof options.useHwAccel === 'boolean' ? options.useHwAccel : Boolean(cb?.useHwAccel)
      const useHw = Boolean(wantHwAccel && hwEncoder && hwEncoder !== cpuEncoder)
      const primaryEncoder = useHw ? (hwEncoder as string) : cpuEncoder

      const plan = resolveVideoCompressPlan(probed, options)
      const antiInflationEnabled =
        (plan.mode === 'preset' || plan.mode === 'custom') && plan.preventSizeIncrease

      outPath = getUniqueOutputPath(outputDir, `${parsed.name}_compressed`, 'mp4')
      const primaryArgs = buildVideoCompressArgs(
        inputPath,
        outPath,
        primaryEncoder,
        plan,
        probed,
        options,
        codec
      )
      const fallback = useHw
        ? {
            args: buildVideoCompressArgs(
              inputPath,
              outPath,
              cpuEncoder,
              plan,
              probed,
              options,
              codec
            ),
            retryStage: `HW encoder failed, retrying with ${cpuEncoder}`,
            stage: `Compressing with ${cpuEncoder}`
          }
        : null

      const pass1ReportRatio = antiInflationEnabled
        ? (ratio: number, stage?: string): void => {
            reportRatio(ratio * 0.95, stage)
          }
        : reportRatio

      await runFfmpegWithFallback(
        ffmpegPath,
        outPath,
        info.durationSec,
        { args: primaryArgs, stage: `Compressing with ${primaryEncoder}` },
        fallback,
        cb?.signal,
        pass1ReportRatio
      )

      if (antiInflationEnabled) {
        throwIfAborted(cb?.signal)
        const inputSizeBytes = info.sizeBytes
        const pass1Stat = await fsp.stat(outPath)

        if (inputSizeBytes > 0 && info.durationSec > 0 && pass1Stat.size >= inputSizeBytes * 0.96) {
          const desiredTotalBytes = Math.floor(inputSizeBytes * Math.min(plan.ratio, 0.72))
          const targetVideoKbps = Math.max(
            100,
            Math.floor(
              (desiredTotalBytes * 8) / (info.durationSec * 1000) - plan.budgetAudioKbps
            )
          )
          const parsedOut = path.parse(outPath)
          const retryTempPath = path.join(
            parsedOut.dir,
            `.${parsedOut.name}.recompress-${Date.now()}-${Math.random().toString(36).slice(2, 8)}${parsedOut.ext}`
          )
          const retryArgs = buildAntiInflationRetryArgs(
            inputPath,
            retryTempPath,
            cpuEncoder,
            plan,
            targetVideoKbps,
            codec
          )

          reportRatio(0.5, ANTI_INFLATION_STAGE)
          try {
            await runFfmpeg(ffmpegPath, retryArgs, info.durationSec, {
              signal: cb?.signal,
              onRatio: (r) => reportRatio(0.5 + r * 0.48, ANTI_INFLATION_STAGE)
            })
            throwIfAborted(cb?.signal)
            const retryStat = await fsp.stat(retryTempPath)
            if (retryStat.size > 0 && retryStat.size < pass1Stat.size) {
              await replaceFile(retryTempPath, outPath)
            }
          } catch (err) {
            if ((err as Error).name === 'AbortError' || cb?.signal?.aborted) {
              await fsp.rm(outPath, { force: true }).catch(() => {})
            }
            throw err
          } finally {
            await fsp.rm(retryTempPath, { force: true }).catch(() => {})
          }
        }

        reportRatio(1)
      }
    } else if (type === 'video-convert') {
      const format = String(options.format ?? 'mp4').trim().toLowerCase().replace(/^\./, '')
      outPath = getUniqueOutputPath(outputDir, parsed.name, format)

      if (format === 'gif') {
        const fps = Math.max(1, Math.min(30, Number(options.fps) || 12))
        const width = Math.max(64, Math.min(1920, Number(options.width) || 480))
        const filterBase = `fps=${fps},scale=${width}:-1:flags=lanczos`
        const palettePath = path.join(
          os.tmpdir(),
          `omniconvert-palette-${Date.now()}-${Math.random().toString(36).slice(2)}.png`
        )

        try {
          await runFfmpeg(
            ffmpegPath,
            ['-y', '-i', inputPath, '-vf', `${filterBase},palettegen=stats_mode=diff`, '-update', '1', palettePath],
            info.durationSec,
            {
              signal: cb?.signal,
              onRatio: (r) => reportRatio(r * 0.4, 'Generating GIF palette')
            }
          )

          throwIfAborted(cb?.signal)

          await runFfmpeg(
            ffmpegPath,
            [
              '-y',
              '-i',
              inputPath,
              '-i',
              palettePath,
              '-lavfi',
              `${filterBase}[x];[x][1:v]paletteuse=dither=bayer:bayer_scale=5`,
              '-loop',
              '0',
              outPath
            ],
            info.durationSec,
            {
              signal: cb?.signal,
              onRatio: (r) => reportRatio(0.4 + r * 0.6, 'Encoding GIF')
            }
          )
        } catch (err) {
          await fsp.rm(outPath, { force: true }).catch(() => {})
          throw err
        } finally {
          await fsp.rm(palettePath, { force: true }).catch(() => {})
        }
      } else {
        const isH26xContainer = H264_CONVERT_FORMATS.has(format)
        const codec: 'h264' | 'h265' =
          isH26xContainer && options.codec === 'h265' && format !== 'flv' ? 'h265' : 'h264'
        const cpuEncoder = codec === 'h265' ? 'libx265' : 'libx264'
        const hwEncoder = codec === 'h265' ? cb?.preferredH265Encoder : cb?.preferredH264Encoder
        const useHw = Boolean(isH26xContainer && cb?.useHwAccel && hwEncoder && hwEncoder !== cpuEncoder)
        const primaryEncoder = useHw ? (hwEncoder as string) : cpuEncoder

        const primaryArgs = buildVideoConvertArgs(
          inputPath,
          outPath,
          format,
          Boolean(info.audioCodec),
          primaryEncoder,
          codec
        )
        const fallback = useHw
          ? {
              args: buildVideoConvertArgs(
                inputPath,
                outPath,
                format,
                Boolean(info.audioCodec),
                cpuEncoder,
                codec
              ),
              retryStage: `HW encoder failed, retrying ${format.toUpperCase()} with ${cpuEncoder}`,
              stage: `Converting to ${format.toUpperCase()} (${cpuEncoder})`
            }
          : null

        await runFfmpegWithFallback(
          ffmpegPath,
          outPath,
          info.durationSec,
          {
            args: primaryArgs,
            stage: useHw
              ? `Converting to ${format.toUpperCase()} (${primaryEncoder})`
              : `Converting to ${format.toUpperCase()}`
          },
          fallback,
          cb?.signal,
          reportRatio
        )
      }
    } else {
      // video-extract-audio or audio-convert
      if (type === 'video-extract-audio' && !info.audioCodec) {
        throw new Error('该视频文件不包含音轨，无法提取音频')
      }
      const format = String(options.format ?? 'mp3').trim().toLowerCase().replace(/^\./, '')
      outPath = getUniqueOutputPath(outputDir, parsed.name, format)
      const args = buildAudioArgs(inputPath, outPath, format, options, {
        channels: probed.audioChannels,
        sampleRate: probed.audioSampleRate
      })
      try {
        await runFfmpeg(ffmpegPath, args, info.durationSec, {
          signal: cb?.signal,
          onRatio: (r) => reportRatio(r, `Converting audio to ${format.toUpperCase()}`)
        })
      } catch (err) {
        await fsp.rm(outPath, { force: true }).catch(() => {})
        throw err
      }
    }

    const stat = await fsp.stat(outPath)
    outputPaths.push(outPath)
    outputSizeBytes += stat.size
  }

  return { outputPaths, outputSizeBytes }
}
