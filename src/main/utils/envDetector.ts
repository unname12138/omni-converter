import { execFile, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { promisify } from 'node:util'
import type { EnvStatus } from '../../shared/types'

const execFileAsync = promisify(execFile)
const require = createRequire(import.meta.url)

const H264_HW_CANDIDATES = ['h264_nvenc', 'h264_qsv', 'h264_amf'] as const
const H265_HW_CANDIDATES = ['hevc_nvenc', 'hevc_qsv', 'hevc_amf'] as const
const ALL_HW_CANDIDATES = [...H264_HW_CANDIDATES, ...H265_HW_CANDIDATES]

let cachedFfmpegStatus: EnvStatus['ffmpeg'] | null = null
let inFlightFfmpegPromise: Promise<EnvStatus['ffmpeg']> | null = null

export function resolveUnpackedPath(p: string): string {
  return p.replace(/app\.asar(?=[\\/])/, 'app.asar.unpacked')
}

function lookupInPath(binaryName: string): string | null {
  try {
    const cmd = process.platform === 'win32' ? 'where.exe' : 'which'
    const out = execFileSync(cmd, [binaryName], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 3000,
      stdio: ['ignore', 'pipe', 'ignore']
    })
    const candidates = out
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        return candidate
      }
    }
  } catch {
    // Binary not found in PATH
  }
  return null
}

export function getFfmpegPath(): string | null {
  try {
    const raw = require('ffmpeg-static') as unknown
    if (typeof raw === 'string' && raw.length > 0) {
      const resolved = resolveUnpackedPath(raw)
      if (fs.existsSync(resolved)) {
        return resolved
      }
    }
  } catch {
    // Package unavailable; fall back to PATH
  }
  return lookupInPath(process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg')
}

export function getFfprobePath(): string | null {
  try {
    const mod = require('ffprobe-static') as { path?: unknown } | undefined
    if (mod && typeof mod.path === 'string' && mod.path.length > 0) {
      const resolved = resolveUnpackedPath(mod.path)
      if (fs.existsSync(resolved)) {
        return resolved
      }
    }
  } catch {
    // Package unavailable; fall back to PATH
  }
  return lookupInPath(process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe')
}

async function listCompiledEncoders(ffmpegPath: string): Promise<Set<string>> {
  const encoders = new Set<string>()
  try {
    const { stdout } = await execFileAsync(ffmpegPath, ['-hide_banner', '-encoders'], {
      windowsHide: true,
      timeout: 5000,
      maxBuffer: 4 * 1024 * 1024
    })
    for (const line of stdout.split(/\r?\n/)) {
      const match = line.match(/^\s*[VAS\.]{6}\s+([a-zA-Z0-9_]+)\s/)
      if (match) {
        encoders.add(match[1])
      }
    }
  } catch {
    // If listing fails, return empty set so caller can decide fallback
  }
  return encoders
}

async function probeHardwareEncoder(ffmpegPath: string, encoder: string): Promise<boolean> {
  try {
    await execFileAsync(
      ffmpegPath,
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        'color=c=black:s=256x256:d=0.1',
        '-frames:v',
        '1',
        '-c:v',
        encoder,
        '-f',
        'null',
        '-'
      ],
      {
        windowsHide: true,
        timeout: 8000
      }
    )
    return true
  } catch {
    return false
  }
}

async function probeFfmpegStatusInternal(): Promise<EnvStatus['ffmpeg']> {
  const ffmpegPath = getFfmpegPath()
  if (!ffmpegPath) {
    const status: EnvStatus['ffmpeg'] = {
      available: false,
      hwEncoders: [],
      preferredH264Encoder: 'libx264',
      preferredH265Encoder: 'libx265'
    }
    cachedFfmpegStatus = status
    return status
  }

  let version: string | undefined
  try {
    const { stdout } = await execFileAsync(ffmpegPath, ['-version'], {
      windowsHide: true,
      timeout: 5000
    })
    const firstLine = stdout.split(/\r?\n/)[0] ?? ''
    const match = firstLine.match(/ffmpeg version\s+([^\s]+)/i)
    version = match ? match[1] : firstLine.trim() || undefined
  } catch {
    const status: EnvStatus['ffmpeg'] = {
      available: false,
      path: ffmpegPath,
      hwEncoders: [],
      preferredH264Encoder: 'libx264',
      preferredH265Encoder: 'libx265'
    }
    cachedFfmpegStatus = status
    return status
  }

  const compiled = await listCompiledEncoders(ffmpegPath)
  const candidatesToTest =
    compiled.size > 0 ? ALL_HW_CANDIDATES.filter((enc) => compiled.has(enc)) : [...ALL_HW_CANDIDATES]

  // Probe sequentially to avoid hitting consumer GPU concurrent session limits
  const hwEncoders: string[] = []
  for (const encoder of candidatesToTest) {
    if (await probeHardwareEncoder(ffmpegPath, encoder)) {
      hwEncoders.push(encoder)
    }
  }

  const preferredH264Encoder =
    H264_HW_CANDIDATES.find((enc) => hwEncoders.includes(enc)) ?? 'libx264'
  const preferredH265Encoder =
    H265_HW_CANDIDATES.find((enc) => hwEncoders.includes(enc)) ?? 'libx265'

  const status: EnvStatus['ffmpeg'] = {
    available: true,
    path: ffmpegPath,
    version,
    hwEncoders,
    preferredH264Encoder,
    preferredH265Encoder
  }
  cachedFfmpegStatus = status
  return status
}

export async function detectFfmpegStatus(forceRefresh = false): Promise<EnvStatus['ffmpeg']> {
  if (inFlightFfmpegPromise) {
    return inFlightFfmpegPromise
  }
  if (!forceRefresh && cachedFfmpegStatus) {
    return cachedFfmpegStatus
  }

  inFlightFfmpegPromise = probeFfmpegStatusInternal().finally(() => {
    inFlightFfmpegPromise = null
  })
  return inFlightFfmpegPromise
}

function readIniKey(filePath: string, key: string): string | undefined {
  try {
    const content = fs.readFileSync(filePath, 'utf8')
    const regex = new RegExp(`^\\s*${key}\\s*=\\s*(.+)$`, 'im')
    const match = content.match(regex)
    return match ? match[1].trim() : undefined
  } catch {
    return undefined
  }
}

function readLibreOfficeVersionFromFiles(sofficePath: string): string | undefined {
  const dir = path.dirname(sofficePath)
  const productKey = readIniKey(path.join(dir, 'bootstrap.ini'), 'ProductKey')
  const buildId = readIniKey(path.join(dir, 'version.ini'), 'buildid')
  if (productKey && buildId) {
    return `${productKey} (${buildId.slice(0, 8)})`
  }
  return productKey ?? (buildId ? `LibreOffice (${buildId.slice(0, 8)})` : undefined)
}

export function detectLibreOffice(): EnvStatus['libreOffice'] {
  const candidates: string[] = []
  if (process.platform === 'win32') {
    candidates.push(
      'C:\\Program Files\\LibreOffice\\program\\soffice.exe',
      'C:\\Program Files (x86)\\LibreOffice\\program\\soffice.exe'
    )
  } else if (process.platform === 'darwin') {
    candidates.push('/Applications/LibreOffice.app/Contents/MacOS/soffice')
  }

  let foundPath: string | null = candidates.find((p) => fs.existsSync(p)) ?? null
  if (!foundPath) {
    foundPath = lookupInPath(process.platform === 'win32' ? 'soffice.exe' : 'soffice')
  }
  if (!foundPath) {
    return { available: false }
  }

  let version: string | undefined
  if (process.platform === 'win32') {
    // Never spawn soffice.exe --version on Windows: it opens a blocking console popup.
    version = readLibreOfficeVersionFromFiles(foundPath)
  } else {
    version = readLibreOfficeVersionFromFiles(foundPath)
    if (!version) {
      try {
        const out = execFileSync(foundPath, ['--version'], {
          encoding: 'utf8',
          windowsHide: true,
          timeout: 5000,
          stdio: ['ignore', 'pipe', 'ignore']
        })
        const line = out.split(/\r?\n/).find((l) => l.trim().length > 0)
        version = line?.trim()
      } catch {
        // Version query is best-effort
      }
    }
  }

  return {
    available: true,
    path: foundPath,
    version
  }
}

function queryRegDefaultValue(key: string): string | null {
  try {
    const out = execFileSync('reg', ['query', key, '/ve'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 4000,
      stdio: ['ignore', 'pipe', 'ignore']
    })
    for (const line of out.split(/\r?\n/)) {
      const match = line.match(/REG_(?:SZ|EXPAND_SZ)\s+(.+)$/i)
      if (match && match[1].trim()) {
        return match[1].trim()
      }
    }
  } catch {
    // Key absent or inaccessible
  }
  return null
}

function queryComLocalServer(progId: string): string | null {
  const clsid = queryRegDefaultValue(`HKCR\\${progId}\\CLSID`)
  if (!clsid) return null

  return (
    queryRegDefaultValue(`HKCR\\CLSID\\${clsid}\\LocalServer32`) ??
    queryRegDefaultValue(`HKCR\\WOW6432Node\\CLSID\\${clsid}\\LocalServer32`)
  )
}

export function detectOfficeCom(): EnvStatus['officeCom'] {
  if (process.platform !== 'win32') {
    return { available: false, provider: 'none' }
  }

  const wordServer = queryComLocalServer('Word.Application')
  if (wordServer) {
    if (/wps\.exe|kingsoft/i.test(wordServer)) {
      return { available: true, provider: 'wps' }
    }
    if (/winword\.exe/i.test(wordServer)) {
      return { available: true, provider: 'ms-office' }
    }
  }

  const wpsServer = queryComLocalServer('KWPS.Application')
  if (wpsServer) {
    return { available: true, provider: 'wps' }
  }

  return { available: false, provider: 'none' }
}
