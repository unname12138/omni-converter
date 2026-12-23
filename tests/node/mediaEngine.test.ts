import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  buildEncoderQualityArgs,
  probeMedia,
  runMediaTask
} from '../../src/main/engines/mediaEngine'
import {
  detectFfmpegStatus,
  detectLibreOffice,
  getFfmpegPath,
  getFfprobePath,
  resolveUnpackedPath
} from '../../src/main/utils/envDetector'

const execFileAsync = promisify(execFile)

let tmpDir = ''
let sampleVideo = ''
let sampleWav = ''
let sample1080pVideo = ''
let sampleOddVideo = ''
let sample51Video = ''
let sampleSilentVideo = ''
let sampleSocialVideo = ''
let sampleTightVideo = ''

describe('mediaEngine & envDetector', () => {
  beforeAll(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'omniconvert-media-test-'))
    const ffmpegPath = getFfmpegPath()
    if (!ffmpegPath) {
      throw new Error('FFmpeg binary is required for mediaEngine tests')
    }

    sampleVideo = path.join(tmpDir, 'sample.mp4')
    sampleWav = path.join(tmpDir, 'sample.wav')
    sample1080pVideo = path.join(tmpDir, 'sample_1080p.mp4')
    sampleOddVideo = path.join(tmpDir, 'sample_odd.mkv')
    sample51Video = path.join(tmpDir, 'sample_51ch.mp4')
    sampleSilentVideo = path.join(tmpDir, 'sample_silent.mp4')
    sampleSocialVideo = path.join(tmpDir, 'sample_social_540x960.mp4')
    sampleTightVideo = path.join(tmpDir, 'sample_tight_low_audio.mp4')

    // Synthesize 2s test video (320x240 @ 25fps) with sine audio
    await execFileAsync(
      ffmpegPath,
      [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'testsrc=duration=2:size=320x240:rate=25',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:duration=2',
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-b:a',
        '128k',
        '-shortest',
        sampleVideo
      ],
      { windowsHide: true, timeout: 20000 }
    )

    // Synthesize 2s WAV audio
    await execFileAsync(
      ffmpegPath,
      [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=523.25:duration=2',
        '-ar',
        '44100',
        '-ac',
        '2',
        sampleWav
      ],
      { windowsHide: true, timeout: 20000 }
    )

    // Synthesize 1s 1080p video for preset resolution cap testing
    await execFileAsync(
      ffmpegPath,
      [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'color=c=blue:size=1920x1080:rate=25:duration=1',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:duration=1',
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-b:a',
        '96k',
        '-shortest',
        sample1080pVideo
      ],
      { windowsHide: true, timeout: 20000 }
    )

    // Synthesize 1s odd-dimension (321x241) video using yuv444p in MKV
    await execFileAsync(
      ffmpegPath,
      [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'testsrc=duration=1:size=321x241:rate=20',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:duration=1',
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-pix_fmt',
        'yuv444p',
        '-c:a',
        'aac',
        '-b:a',
        '96k',
        '-shortest',
        sampleOddVideo
      ],
      { windowsHide: true, timeout: 20000 }
    )

    // Synthesize 1s 5.1 surround (6ch) video
    await execFileAsync(
      ffmpegPath,
      [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'color=c=green:size=320x240:rate=20:duration=1',
        '-f',
        'lavfi',
        '-i',
        'anoisesrc=d=1:c=pink:r=48000',
        '-af',
        'pan=5.1|FL=c0|FR=c0|FC=c0|LFE=c0|BL=c0|BR=c0',
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-ac',
        '6',
        '-b:a',
        '192k',
        '-shortest',
        sample51Video
      ],
      { windowsHide: true, timeout: 20000 }
    )

    // Synthesize 1s silent video (no audio stream)
    await execFileAsync(
      ffmpegPath,
      [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'color=c=red:size=320x240:rate=20:duration=1',
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-pix_fmt',
        'yuv420p',
        '-an',
        sampleSilentVideo
      ],
      { windowsHide: true, timeout: 20000 }
    )

    // Synthesize realistic already-compressed 540x960 H.264 social video (~1.9–2.1 Mbps, 4s, noisy textured content + AAC)
    await execFileAsync(
      ffmpegPath,
      [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'testsrc2=size=540x960:rate=30:duration=4,noise=alls=18:allf=t+u',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:duration=4',
        '-c:v',
        'libx264',
        '-preset',
        'medium',
        '-b:v',
        '1900k',
        '-maxrate',
        '2200k',
        '-bufsize',
        '3800k',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-b:a',
        '128k',
        '-shortest',
        sampleSocialVideo
      ],
      { windowsHide: true, timeout: 30000 }
    )

    // Synthesize tightly compressed 540x960 clip with 64k AAC audio to test smart audio copy & anti-inflation pass-2 guard
    await execFileAsync(
      ffmpegPath,
      [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'testsrc2=size=540x960:rate=30:duration=3,noise=alls=20:allf=t+u',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:duration=3',
        '-c:v',
        'libx264',
        '-preset',
        'medium',
        '-b:v',
        '650k',
        '-maxrate',
        '750k',
        '-bufsize',
        '1300k',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-b:a',
        '64k',
        '-shortest',
        sampleTightVideo
      ],
      { windowsHide: true, timeout: 30000 }
    )
  }, 90000)

  afterAll(async () => {
    if (tmpDir) {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })

  it('resolves app.asar paths to app.asar.unpacked without double-replacing', () => {
    expect(resolveUnpackedPath('C:\\app\\resources\\app.asar\\node_modules\\ffmpeg-static\\ffmpeg.exe')).toBe(
      'C:\\app\\resources\\app.asar.unpacked\\node_modules\\ffmpeg-static\\ffmpeg.exe'
    )
    expect(resolveUnpackedPath('/opt/app/resources/app.asar/bin/ffmpeg')).toBe(
      '/opt/app/resources/app.asar.unpacked/bin/ffmpeg'
    )
    expect(resolveUnpackedPath('C:\\app\\resources\\app.asar.unpacked\\bin\\ffmpeg.exe')).toBe(
      'C:\\app\\resources\\app.asar.unpacked\\bin\\ffmpeg.exe'
    )
  })

  it('detects ffmpeg status and caches result', async () => {
    const status = await detectFfmpegStatus(true)
    expect(status.available).toBe(true)
    expect(status.path).toBeTruthy()
    expect(status.preferredH264Encoder).toBeTruthy()
    expect(status.preferredH265Encoder).toBeTruthy()

    const cached = await detectFfmpegStatus()
    expect(cached).toBe(status)
  })

  it('detects LibreOffice silently from ini files without spawning soffice', () => {
    const start = Date.now()
    const lo = detectLibreOffice()
    const elapsedMs = Date.now() - start
    expect(elapsedMs).toBeLessThan(2000)
    if (lo.available) {
      expect(lo.path).toBeTruthy()
      expect(lo.version).toContain('LibreOffice')
    }
  })

  it('probes video and audio metadata via ffprobe', async () => {
    const videoInfo = await probeMedia(sampleVideo)
    expect(videoInfo.durationSec).toBeGreaterThan(1.8)
    expect(videoInfo.durationSec).toBeLessThan(2.5)
    expect(videoInfo.width).toBe(320)
    expect(videoInfo.height).toBe(240)
    expect(videoInfo.videoCodec).toBe('h264')
    expect(videoInfo.audioCodec).toBe('aac')
    expect(videoInfo.sizeBytes).toBeGreaterThan(0)

    const wavInfo = await probeMedia(sampleWav)
    expect(wavInfo.durationSec).toBeGreaterThan(1.8)
    expect(wavInfo.audioCodec).toBe('pcm_s16le')
  })

  it('compresses video with preset and target-size modes', async () => {
    const outDir = path.join(tmpDir, 'compress')
    const progress: number[] = []

    const presetRes = await runMediaTask(
      'video-compress',
      [sampleVideo],
      outDir,
      { mode: 'preset', preset: 'balanced', codec: 'h264' },
      { onProgress: (p) => progress.push(p) }
    )
    expect(presetRes.outputPaths).toHaveLength(1)
    expect(presetRes.outputSizeBytes).toBeGreaterThan(0)
    expect(progress[progress.length - 1]).toBe(100)

    const targetRes = await runMediaTask(
      'video-compress',
      [sampleVideo],
      outDir,
      { mode: 'target-size', targetSizeMB: 0.3, codec: 'h264' }
    )
    expect(targetRes.outputPaths).toHaveLength(1)
    const targetInfo = await probeMedia(targetRes.outputPaths[0])
    expect(targetInfo.videoCodec).toBe('h264')
    expect(targetInfo.durationSec).toBeGreaterThan(1.8)
  })

  it('converts video to MKV and 2-pass palette GIF', async () => {
    const outDir = path.join(tmpDir, 'convert')

    const mkvRes = await runMediaTask('video-convert', [sampleVideo], outDir, {
      format: 'mkv'
    })
    expect(path.extname(mkvRes.outputPaths[0])).toBe('.mkv')
    const mkvInfo = await probeMedia(mkvRes.outputPaths[0])
    expect(mkvInfo.videoCodec).toBe('h264')
    expect(mkvInfo.audioCodec).toBe('aac')

    const gifRes = await runMediaTask('video-convert', [sampleVideo], outDir, {
      format: 'gif',
      fps: 10,
      width: 240
    })
    expect(path.extname(gifRes.outputPaths[0])).toBe('.gif')
    const gifHead = (await fs.readFile(gifRes.outputPaths[0])).subarray(0, 6).toString('ascii')
    expect(['GIF89a', 'GIF87a']).toContain(gifHead)
    const gifInfo = await probeMedia(gifRes.outputPaths[0])
    expect(gifInfo.width).toBe(240)
  })

  it('extracts audio from video to MP3', async () => {
    const outDir = path.join(tmpDir, 'extract')
    const res = await runMediaTask('video-extract-audio', [sampleVideo], outDir, {
      format: 'mp3',
      bitrate: '128k',
      sampleRate: 44100,
      channels: 2
    })
    expect(path.extname(res.outputPaths[0])).toBe('.mp3')
    const info = await probeMedia(res.outputPaths[0])
    expect(info.audioCodec).toBe('mp3')
    expect(info.videoCodec).toBeUndefined()
  })

  it('converts WAV to MP3, FLAC, and OGG', async () => {
    const outDir = path.join(tmpDir, 'audio')
    const mp3 = await runMediaTask('audio-convert', [sampleWav], outDir, {
      format: 'mp3',
      bitrate: '192k'
    })
    expect((await probeMedia(mp3.outputPaths[0])).audioCodec).toBe('mp3')

    const flac = await runMediaTask('audio-convert', [sampleWav], outDir, {
      format: 'flac'
    })
    expect((await probeMedia(flac.outputPaths[0])).audioCodec).toBe('flac')

    const ogg = await runMediaTask('audio-convert', [sampleWav], outDir, {
      format: 'ogg',
      bitrate: '128k'
    })
    expect((await probeMedia(ogg.outputPaths[0])).audioCodec).toBe('vorbis')
  })

  it('cancels FFmpeg cleanly with AbortController', async () => {
    const outDir = path.join(tmpDir, 'cancel')
    const controller = new AbortController()

    const taskPromise = runMediaTask(
      'video-convert',
      [sampleVideo],
      outDir,
      { format: 'webm' },
      { signal: controller.signal }
    )

    // Trigger abort shortly after spawn starts
    setTimeout(() => controller.abort(), 50)

    await expect(taskPromise).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('deduplicates concurrent detectFfmpegStatus calls to a single probe result', async () => {
    const [s1, s2] = await Promise.all([detectFfmpegStatus(true), detectFfmpegStatus(false)])
    expect(s1).toBe(s2)
    expect(s1.available).toBe(true)
  }, 30000)

  it('enforces video-compress extreme preset 720p cap even when resolution=original is passed', async () => {
    const outDir = path.join(tmpDir, 'compress-preset-cap')
    const res = await runMediaTask('video-compress', [sample1080pVideo], outDir, {
      mode: 'preset',
      preset: 'extreme',
      codec: 'h264',
      resolution: 'original',
      fps: 'original'
    })
    expect(res.outputPaths).toHaveLength(1)
    const info = await probeMedia(res.outputPaths[0])
    expect(info.height).toBeDefined()
    expect(info.height!).toBeLessThanOrEqual(720)
    expect(info.width! % 2).toBe(0)
    expect(info.height! % 2).toBe(0)
  }, 30000)

  it('converts odd-dimension 321x241 video cleanly to mp4 and wmv with even dimensions', async () => {
    const outDir = path.join(tmpDir, 'odd-convert')

    const mp4Res = await runMediaTask('video-convert', [sampleOddVideo], outDir, {
      format: 'mp4'
    })
    const mp4Info = await probeMedia(mp4Res.outputPaths[0])
    expect(mp4Info.width).toBe(320)
    expect(mp4Info.height).toBe(240)

    const wmvRes = await runMediaTask('video-convert', [sampleOddVideo], outDir, {
      format: 'wmv'
    })
    const wmvInfo = await probeMedia(wmvRes.outputPaths[0])
    expect(wmvInfo.width).toBe(320)
    expect(wmvInfo.height).toBe(240)
    expect(wmvInfo.videoCodec).toBe('wmv2')
  }, 30000)

  it('converts 5.1ch surround video to WMV by downmixing audio to 2ch', async () => {
    const outDir = path.join(tmpDir, 'wmv-51ch')
    const res = await runMediaTask('video-convert', [sample51Video], outDir, {
      format: 'wmv'
    })
    expect(res.outputPaths).toHaveLength(1)
    const info = await probeMedia(res.outputPaths[0])
    expect(info.videoCodec).toBe('wmv2')
    expect(info.audioCodec).toBe('wmav2')
  }, 30000)

  it('supports HW accel in video-convert with automatic CPU fallback and cleans up partial output on failure', async () => {
    const outDir = path.join(tmpDir, 'hw-convert-fallback')
    const stages: string[] = []
    const res = await runMediaTask(
      'video-convert',
      [sampleVideo],
      outDir,
      { format: 'mp4' },
      {
        useHwAccel: true,
        preferredH264Encoder: 'nonexistent_hw_h264',
        onProgress: (_p, stage) => {
          if (stage) stages.push(stage)
        }
      }
    )
    expect(res.outputPaths).toHaveLength(1)
    expect(stages.some((s) => s.includes('libx264'))).toBe(true)
    const info = await probeMedia(res.outputPaths[0])
    expect(info.videoCodec).toBe('h264')

    // If fallback also fails (aborted), ensure no partial file is left behind
    const failDir = path.join(tmpDir, 'hw-fallback-cleanup')
    const controller = new AbortController()
    const failPromise = runMediaTask(
      'video-compress',
      [sample1080pVideo],
      failDir,
      { mode: 'preset', preset: 'light', codec: 'h264' },
      {
        useHwAccel: true,
        preferredH264Encoder: 'nonexistent_hw_h264',
        signal: controller.signal,
        onProgress: (_p, stage) => {
          if (stage && stage.includes('retrying with libx264')) {
            controller.abort()
          }
        }
      }
    )
    await expect(failPromise).rejects.toMatchObject({ name: 'AbortError' })
    const remaining = await fs.readdir(failDir)
    expect(remaining).toHaveLength(0)
  }, 30000)

  it('handles opus 44100Hz coercion and ogg 16000Hz 320k bitrate clamping cleanly', async () => {
    const outDir = path.join(tmpDir, 'audio-edge')

    const opusRes = await runMediaTask('audio-convert', [sampleWav], outDir, {
      format: 'opus',
      bitrate: '128k',
      sampleRate: 44100,
      channels: 2
    })
    const opusInfo = await probeMedia(opusRes.outputPaths[0])
    expect(opusInfo.audioCodec).toBe('opus')

    const oggStereoRes = await runMediaTask('audio-convert', [sampleWav], outDir, {
      format: 'ogg',
      bitrate: '320k',
      sampleRate: 16000,
      channels: 2
    })
    const oggStereoInfo = await probeMedia(oggStereoRes.outputPaths[0])
    expect(oggStereoInfo.audioCodec).toBe('vorbis')

    const oggMonoRes = await runMediaTask('audio-convert', [sampleWav], outDir, {
      format: 'ogg',
      bitrate: '320k',
      sampleRate: 16000,
      channels: 1
    })
    const oggMonoInfo = await probeMedia(oggMonoRes.outputPaths[0])
    expect(oggMonoInfo.audioCodec).toBe('vorbis')
  }, 30000)

  it('throws friendly Chinese error when extracting audio from silent video', async () => {
    const outDir = path.join(tmpDir, 'silent-extract')
    await expect(
      runMediaTask('video-extract-audio', [sampleSilentVideo], outDir, {
        format: 'mp3',
        bitrate: '128k'
      })
    ).rejects.toThrow(/不包含音轨/)
  })

  it('calibrates hardware encoder quality offsets while keeping software CRF exact', () => {
    expect(buildEncoderQualityArgs('h264_qsv', 26)).toEqual([
      '-preset',
      'medium',
      '-global_quality',
      '30'
    ])
    expect(buildEncoderQualityArgs('hevc_qsv', 12)).toEqual([
      '-preset',
      'medium',
      '-global_quality',
      '18'
    ])
    expect(buildEncoderQualityArgs('h264_qsv', 44)).toEqual([
      '-preset',
      'medium',
      '-global_quality',
      '45'
    ])
    expect(buildEncoderQualityArgs('h264_nvenc', 26)).toEqual([
      '-preset',
      'p5',
      '-cq',
      '29',
      '-b:v',
      '0'
    ])
    expect(buildEncoderQualityArgs('hevc_nvenc', 13)).toEqual([
      '-preset',
      'p5',
      '-cq',
      '18',
      '-b:v',
      '0'
    ])
    expect(buildEncoderQualityArgs('h264_amf', 26)).toEqual([
      '-rc',
      'cqp',
      '-qp_i',
      '30',
      '-qp_p',
      '30'
    ])
    expect(buildEncoderQualityArgs('libx264', 26)).toEqual(['-preset', 'medium', '-crf', '26'])
    expect(buildEncoderQualityArgs('libx265', 16)).toEqual(['-preset', 'medium', '-crf', '16'])
  })

  it('never inflates already-compressed 540x960 social video under Custom CRF 26 (HW) or Balanced preset', async () => {
    const outDir = path.join(tmpDir, 'anti-inflation-social')
    const status = await detectFfmpegStatus()
    const srcInfo = await probeMedia(sampleSocialVideo)
    const inputSizeBytes = srcInfo.sizeBytes

    expect(srcInfo.width).toBe(540)
    expect(srcInfo.height).toBe(960)
    expect(srcInfo.videoCodec).toBe('h264')
    expect(srcInfo.audioCodec).toBe('aac')
    expect(srcInfo.bitrate ?? 0).toBeGreaterThanOrEqual(1_400_000)
    expect(srcInfo.bitrate ?? 0).toBeLessThanOrEqual(2_500_000)

    // 1. Custom CRF 26 + H.264 + HW accel (reproduces user-reported h264_qsv inflation bug)
    const customProgress: number[] = []
    const customRes = await runMediaTask(
      'video-compress',
      [sampleSocialVideo],
      outDir,
      { mode: 'custom', crf: 26, codec: 'h264', useHwAccel: true },
      {
        useHwAccel: true,
        preferredH264Encoder: status.preferredH264Encoder,
        preferredH265Encoder: status.preferredH265Encoder,
        onProgress: (p) => customProgress.push(p)
      }
    )
    expect(customRes.outputPaths).toHaveLength(1)
    expect(customRes.outputSizeBytes).toBeGreaterThan(0)
    expect(customRes.outputSizeBytes).toBeLessThan(Math.floor(inputSizeBytes * 0.85))
    expect(customProgress[customProgress.length - 1]).toBe(100)

    const customInfo = await probeMedia(customRes.outputPaths[0])
    expect(customInfo.width).toBe(540)
    expect(customInfo.height).toBe(960)
    expect(customInfo.videoCodec).toBe('h264')
    expect(customInfo.audioCodec).toBe('aac')
    expect(customInfo.durationSec).toBeGreaterThan(3.5)

    // 2. Preset balanced + H.264 + HW accel
    const presetProgress: number[] = []
    const presetRes = await runMediaTask(
      'video-compress',
      [sampleSocialVideo],
      outDir,
      { mode: 'preset', preset: 'balanced', codec: 'h264', useHwAccel: true },
      {
        useHwAccel: true,
        preferredH264Encoder: status.preferredH264Encoder,
        preferredH265Encoder: status.preferredH265Encoder,
        onProgress: (p) => presetProgress.push(p)
      }
    )
    expect(presetRes.outputPaths).toHaveLength(1)
    expect(presetRes.outputSizeBytes).toBeGreaterThan(0)
    expect(presetRes.outputSizeBytes).toBeLessThan(Math.floor(inputSizeBytes * 0.85))
    expect(presetProgress[presetProgress.length - 1]).toBe(100)

    // Log actual regression numbers for visibility
    console.log(
      `[anti-inflation regression] encoder=${status.preferredH264Encoder} input=${inputSizeBytes}B ` +
        `custom_crf26=${customRes.outputSizeBytes}B (${(((customRes.outputSizeBytes - inputSizeBytes) / inputSizeBytes) * 100).toFixed(1)}%) ` +
        `preset_balanced=${presetRes.outputSizeBytes}B (${(((presetRes.outputSizeBytes - inputSizeBytes) / inputSizeBytes) * 100).toFixed(1)}%)`
    )
  }, 60000)

  it('triggers anti-inflation software recompress when pass 1 barely shrinks and preserves low-bitrate AAC audio', async () => {
    const outDir = path.join(tmpDir, 'anti-inflation-pass2')
    const status = await detectFfmpegStatus()
    const srcInfo = await probeMedia(sampleTightVideo)
    const inputSizeBytes = srcInfo.sizeBytes

    const stages: string[] = []
    const progress: number[] = []

    // Low CRF (14) on an already tightly-compressed noisy clip pressures pass 1 to stay >= 96% of input size,
    // exercising the post-encode anti-inflation guard and ensuring output is still strictly smaller with no leftover temp files.
    const res = await runMediaTask(
      'video-compress',
      [sampleTightVideo],
      outDir,
      { mode: 'custom', crf: 14, codec: 'h264', useHwAccel: true },
      {
        useHwAccel: true,
        preferredH264Encoder: status.preferredH264Encoder,
        preferredH265Encoder: status.preferredH265Encoder,
        onProgress: (p, stage) => {
          progress.push(p)
          if (stage) stages.push(stage)
        }
      }
    )

    expect(res.outputPaths).toHaveLength(1)
    expect(res.outputSizeBytes).toBeGreaterThan(0)
    expect(res.outputSizeBytes).toBeLessThan(inputSizeBytes)
    expect(progress[progress.length - 1]).toBe(100)
    expect(stages.some((s) => s.includes('首次压缩体积未明显减小'))).toBe(true)

    // Verify no temporary sibling recompress file remains
    const filesInDir = await fs.readdir(outDir)
    expect(filesInDir).toHaveLength(1)

    // Verify 64k AAC audio was copied / not inflated up to 128k
    const outInfo = await probeMedia(res.outputPaths[0])
    expect(outInfo.audioCodec).toBe('aac')
    expect(outInfo.videoCodec).toBe('h264')
    const ffprobePath = getFfprobePath()!
    const { stdout: probeJson } = await execFileAsync(
      ffprobePath,
      ['-v', 'quiet', '-print_format', 'json', '-show_streams', res.outputPaths[0]],
      { windowsHide: true, timeout: 10000 }
    )
    const outStreams = (JSON.parse(probeJson) as { streams?: Array<{ codec_type?: string; bit_rate?: string }> })
      .streams ?? []
    const outAudio = outStreams.find((s) => s.codec_type === 'audio')
    expect(Number(outAudio?.bit_rate ?? 0)).toBeGreaterThan(0)
    expect(Number(outAudio?.bit_rate ?? 0)).toBeLessThanOrEqual(80_000)

    // Also verify H.265 compression with detected HW encoder never inflates the 540x960 social clip
    const hevcRes = await runMediaTask(
      'video-compress',
      [sampleSocialVideo],
      path.join(tmpDir, 'anti-inflation-h265'),
      { mode: 'custom', crf: 26, codec: 'h265', useHwAccel: true },
      {
        useHwAccel: true,
        preferredH264Encoder: status.preferredH264Encoder,
        preferredH265Encoder: status.preferredH265Encoder
      }
    )
    const socialSize = (await probeMedia(sampleSocialVideo)).sizeBytes
    expect(hevcRes.outputSizeBytes).toBeLessThan(Math.floor(socialSize * 0.85))
    const hevcInfo = await probeMedia(hevcRes.outputPaths[0])
    expect(hevcInfo.videoCodec).toBe('hevc')

    console.log(
      `[anti-inflation pass2 & h265] tight_input=${inputSizeBytes}B tight_output=${res.outputSizeBytes}B ` +
        `(${(((res.outputSizeBytes - inputSizeBytes) / inputSizeBytes) * 100).toFixed(1)}%), ` +
        `audio_bps=${outAudio?.bit_rate}, h265_encoder=${status.preferredH265Encoder} ` +
        `h265_output=${hevcRes.outputSizeBytes}B (${(((hevcRes.outputSizeBytes - socialSize) / socialSize) * 100).toFixed(1)}%)`
    )
  }, 60000)
})
