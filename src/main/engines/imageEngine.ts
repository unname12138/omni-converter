import fs from 'node:fs'
import fsp from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'

const require = createRequire(import.meta.url)

interface BmpDecoded {
  data: Buffer
  width: number
  height: number
  bitPP?: number
}

interface BmpModule {
  decode: (buffer: Buffer) => BmpDecoded
  encode: (imgData: { data: Buffer; width: number; height: number }, quality?: number) => {
    data: Buffer
    width: number
    height: number
  }
}

const bmp = require('bmp-js') as BmpModule

export interface EngineCallbacks {
  onProgress?: (progress: number, stage?: string) => void
  signal?: AbortSignal
}

const DEFAULT_ICO_SIZES = [16, 32, 48, 64, 128, 256]
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const WATERMARK_FONT_FAMILY = 'Microsoft YaHei UI, Microsoft YaHei, sans-serif'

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

function normalizeFormat(raw: unknown, fallback = 'png'): string {
  const cleaned = String(raw ?? fallback)
    .trim()
    .toLowerCase()
    .replace(/^\./, '')
  if (cleaned === 'jpeg') return 'jpg'
  if (cleaned === 'tif') return 'tiff'
  return cleaned || fallback
}

function resolveDefaultWritableFormat(inputExt: string): string {
  const normalized = normalizeFormat(inputExt, 'png')
  if (normalized === 'heic' || normalized === 'heif') return 'jpg'
  if (normalized === 'svg' || normalized === 'ico') return 'png'
  return normalized
}

function clamp(num: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, num))
}

function parseColor(input: unknown, fallback = '#ffffff'): string {
  if (typeof input === 'string' && input.trim().length > 0) {
    return input.trim()
  }
  return fallback
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

export function getUniqueOutputPath(outputDir: string, baseName: string, ext: string): string {
  const normalizedExt = ext.startsWith('.') ? ext : `.${ext}`
  let candidate = path.join(outputDir, `${baseName}${normalizedExt}`)
  let counter = 1
  while (fs.existsSync(candidate)) {
    candidate = path.join(outputDir, `${baseName} (${counter})${normalizedExt}`)
    counter += 1
  }
  return candidate
}

function sanitizeIcoSizes(raw: unknown): number[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    return [...DEFAULT_ICO_SIZES]
  }
  const unique = new Set<number>()
  for (const item of raw) {
    const n = Math.round(Number(item))
    if (Number.isFinite(n) && n >= 1 && n <= 256) {
      unique.add(n)
    }
  }
  const sorted = [...unique].sort((a, b) => a - b)
  return sorted.length > 0 ? sorted : [...DEFAULT_ICO_SIZES]
}

function buildIcoBuffer(entries: Array<{ size: number; png: Buffer }>): Buffer {
  const headerSize = 6
  const dirEntrySize = 16
  const dirSize = entries.length * dirEntrySize
  const header = Buffer.alloc(headerSize + dirSize)

  header.writeUInt16LE(0, 0) // Reserved
  header.writeUInt16LE(1, 2) // Image type: 1 = ICO
  header.writeUInt16LE(entries.length, 4)

  let offset = headerSize + dirSize
  entries.forEach((entry, index) => {
    const base = headerSize + index * dirEntrySize
    const dim = entry.size >= 256 ? 0 : entry.size
    header.writeUInt8(dim, base) // Width
    header.writeUInt8(dim, base + 1) // Height
    header.writeUInt8(0, base + 2) // Palette color count
    header.writeUInt8(0, base + 3) // Reserved
    header.writeUInt16LE(1, base + 4) // Color planes
    header.writeUInt16LE(32, base + 6) // Bits per pixel
    header.writeUInt32LE(entry.png.length, base + 8) // Image data size
    header.writeUInt32LE(offset, base + 12) // Offset to image data
    offset += entry.png.length
  })

  return Buffer.concat([header, ...entries.map((e) => e.png)])
}

function decodeBmpToSharp(buffer: Buffer): sharp.Sharp {
  const decoded = bmp.decode(buffer)
  const { width, height, data: abgr, bitPP } = decoded
  const pixelCount = width * height
  const rgba = Buffer.allocUnsafe(pixelCount * 4)

  let preserveAlpha = false
  if (bitPP === 32) {
    for (let i = 0; i < abgr.length; i += 4) {
      if (abgr[i] !== 0) {
        preserveAlpha = true
        break
      }
    }
  }

  for (let i = 0; i < pixelCount * 4; i += 4) {
    rgba[i] = abgr[i + 3] // R
    rgba[i + 1] = abgr[i + 2] // G
    rgba[i + 2] = abgr[i + 1] // B
    rgba[i + 3] = preserveAlpha ? abgr[i] : 255 // A
  }

  return sharp(rgba, {
    raw: { width, height, channels: 4 }
  })
}

async function encodeSharpToBmp(pipeline: sharp.Sharp, backgroundColor: string): Promise<Buffer> {
  const { data, info } = await pipeline
    .flatten({ background: backgroundColor })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })

  const pixelCount = info.width * info.height
  const abgr = Buffer.allocUnsafe(pixelCount * 4)
  for (let i = 0; i < pixelCount * 4; i += 4) {
    abgr[i] = 255 // A (bmp-js encoder skips this byte)
    abgr[i + 1] = data[i + 2] // B
    abgr[i + 2] = data[i + 1] // G
    abgr[i + 3] = data[i] // R
  }

  return bmp.encode({ data: abgr, width: info.width, height: info.height }).data
}

function decodeIcoToSharp(buffer: Buffer): sharp.Sharp {
  if (buffer.length < 6) {
    throw new Error('Invalid ICO file: header too short')
  }
  const reserved = buffer.readUInt16LE(0)
  const imageType = buffer.readUInt16LE(2)
  const count = buffer.readUInt16LE(4)
  if (reserved !== 0 || (imageType !== 1 && imageType !== 2) || count < 1) {
    throw new Error('Invalid ICO file: unrecognized ICONDIR header')
  }
  if (buffer.length < 6 + count * 16) {
    throw new Error('Invalid ICO file: truncated directory entries')
  }

  interface IcoEntry {
    width: number
    height: number
    bitCount: number
    bytesInRes: number
    imageOffset: number
    isPng: boolean
  }

  const entries: IcoEntry[] = []
  for (let i = 0; i < count; i += 1) {
    const base = 6 + i * 16
    const rawW = buffer.readUInt8(base)
    const rawH = buffer.readUInt8(base + 1)
    const bitCount = buffer.readUInt16LE(base + 6)
    const bytesInRes = buffer.readUInt32LE(base + 8)
    const imageOffset = buffer.readUInt32LE(base + 12)
    if (bytesInRes === 0 || imageOffset + bytesInRes > buffer.length) {
      continue
    }
    const isPng =
      bytesInRes >= PNG_SIGNATURE.length &&
      buffer.subarray(imageOffset, imageOffset + PNG_SIGNATURE.length).equals(PNG_SIGNATURE)
    entries.push({
      width: rawW === 0 ? 256 : rawW,
      height: rawH === 0 ? 256 : rawH,
      bitCount,
      bytesInRes,
      imageOffset,
      isPng
    })
  }

  if (entries.length === 0) {
    throw new Error('Invalid ICO file: no readable image entries found')
  }

  entries.sort((a, b) => {
    const areaDiff = b.width * b.height - a.width * a.height
    if (areaDiff !== 0) return areaDiff
    const bitDiff = b.bitCount - a.bitCount
    if (bitDiff !== 0) return bitDiff
    if (a.isPng !== b.isPng) return a.isPng ? -1 : 1
    return b.bytesInRes - a.bytesInRes
  })

  const best = entries[0]
  const entryBuf = buffer.subarray(best.imageOffset, best.imageOffset + best.bytesInRes)

  if (best.isPng) {
    return sharp(entryBuf)
  }

  if (entryBuf.length < 40) {
    throw new Error('Invalid ICO DIB entry: BITMAPINFOHEADER truncated')
  }

  const headerSize = entryBuf.readUInt32LE(0)
  if (headerSize < 40 || headerSize > entryBuf.length) {
    throw new Error(`Unsupported ICO DIB header size: ${headerSize}`)
  }

  const biWidth = entryBuf.readInt32LE(4)
  const biHeight = entryBuf.readInt32LE(8)
  const biBitCount = entryBuf.readUInt16LE(14)
  const biCompression = entryBuf.readUInt32LE(16)
  const biClrUsed = entryBuf.readUInt32LE(32)

  const width = biWidth > 0 ? biWidth : best.width
  const topDown = biHeight < 0
  const absBiHeight = Math.abs(biHeight)
  let height: number
  if (absBiHeight > 0 && best.height > 0 && absBiHeight === best.height * 2) {
    height = best.height
  } else if (absBiHeight >= 2 && absBiHeight % 2 === 0) {
    height = absBiHeight / 2
  } else {
    height = best.height > 0 ? best.height : Math.max(1, absBiHeight)
  }

  const andRowStride = Math.ceil(width / 32) * 4

  const readAndMaskTransparent = (andOffset: number, x: number, srcRow: number): boolean => {
    if (andOffset + andRowStride * height > entryBuf.length) {
      return false
    }
    const byteIdx = andOffset + srcRow * andRowStride + (x >> 3)
    const bit = (entryBuf[byteIdx] >> (7 - (x & 7))) & 1
    return bit === 1
  }

  if (biBitCount === 32 && (biCompression === 0 || biCompression === 3)) {
    const bitfieldsSize = biCompression === 3 && headerSize === 40 ? 12 : 0
    const pixelOffset = headerSize + bitfieldsSize + biClrUsed * 4
    const rowStride = width * 4
    const xorSize = rowStride * height
    if (pixelOffset + xorSize <= entryBuf.length) {
      const andOffset = pixelOffset + xorSize
      let hasExplicitAlpha = false
      for (let i = pixelOffset + 3; i < pixelOffset + xorSize; i += 4) {
        if (entryBuf[i] !== 0) {
          hasExplicitAlpha = true
          break
        }
      }

      const rgba = Buffer.allocUnsafe(width * height * 4)
      for (let y = 0; y < height; y += 1) {
        const srcRow = topDown ? y : height - 1 - y
        const srcRowStart = pixelOffset + srcRow * rowStride
        const dstRowStart = y * width * 4
        for (let x = 0; x < width; x += 1) {
          const src = srcRowStart + x * 4
          const dst = dstRowStart + x * 4
          rgba[dst] = entryBuf[src + 2] // R
          rgba[dst + 1] = entryBuf[src + 1] // G
          rgba[dst + 2] = entryBuf[src] // B
          rgba[dst + 3] = hasExplicitAlpha
            ? entryBuf[src + 3]
            : readAndMaskTransparent(andOffset, x, srcRow)
              ? 0
              : 255
        }
      }
      return sharp(rgba, { raw: { width, height, channels: 4 } })
    }
  }

  if (biBitCount === 24 && biCompression === 0) {
    const pixelOffset = headerSize + biClrUsed * 4
    const rowStride = Math.ceil((width * 3) / 4) * 4
    const xorSize = rowStride * height
    if (pixelOffset + xorSize <= entryBuf.length) {
      const andOffset = pixelOffset + xorSize
      const rgba = Buffer.allocUnsafe(width * height * 4)
      for (let y = 0; y < height; y += 1) {
        const srcRow = topDown ? y : height - 1 - y
        const srcRowStart = pixelOffset + srcRow * rowStride
        const dstRowStart = y * width * 4
        for (let x = 0; x < width; x += 1) {
          const src = srcRowStart + x * 3
          const dst = dstRowStart + x * 4
          rgba[dst] = entryBuf[src + 2] // R
          rgba[dst + 1] = entryBuf[src + 1] // G
          rgba[dst + 2] = entryBuf[src] // B
          rgba[dst + 3] = readAndMaskTransparent(andOffset, x, srcRow) ? 0 : 255
        }
      }
      return sharp(rgba, { raw: { width, height, channels: 4 } })
    }
  }

  if ((biBitCount === 8 || biBitCount === 4 || biBitCount === 1) && biCompression === 0) {
    const paletteCount = biClrUsed > 0 ? biClrUsed : 1 << biBitCount
    const paletteOffset = headerSize
    const pixelOffset = paletteOffset + paletteCount * 4
    const rowStride = Math.ceil((width * biBitCount) / 32) * 4
    const xorSize = rowStride * height
    if (pixelOffset + xorSize <= entryBuf.length) {
      const andOffset = pixelOffset + xorSize
      const rgba = Buffer.allocUnsafe(width * height * 4)
      for (let y = 0; y < height; y += 1) {
        const srcRow = topDown ? y : height - 1 - y
        const srcRowStart = pixelOffset + srcRow * rowStride
        const dstRowStart = y * width * 4
        for (let x = 0; x < width; x += 1) {
          let colorIdx = 0
          if (biBitCount === 8) {
            colorIdx = entryBuf[srcRowStart + x]
          } else if (biBitCount === 4) {
            const byte = entryBuf[srcRowStart + (x >> 1)]
            colorIdx = x % 2 === 0 ? (byte >> 4) & 0x0f : byte & 0x0f
          } else {
            const byte = entryBuf[srcRowStart + (x >> 3)]
            colorIdx = (byte >> (7 - (x & 7))) & 1
          }
          const palPos = paletteOffset + Math.min(colorIdx, paletteCount - 1) * 4
          const dst = dstRowStart + x * 4
          rgba[dst] = entryBuf[palPos + 2] // R
          rgba[dst + 1] = entryBuf[palPos + 1] // G
          rgba[dst + 2] = entryBuf[palPos] // B
          rgba[dst + 3] = readAndMaskTransparent(andOffset, x, srcRow) ? 0 : 255
        }
      }
      return sharp(rgba, { raw: { width, height, channels: 4 } })
    }
  }

  // Fallback: wrap DIB payload in a standard BMP file header (halving XOR+AND height)
  const dibCopy = Buffer.from(entryBuf)
  dibCopy.writeInt32LE(topDown ? -height : height, 8)
  const paletteBytes =
    biBitCount <= 8 ? (biClrUsed > 0 ? biClrUsed : 1 << biBitCount) * 4 : biClrUsed * 4
  const dataOffset = 14 + headerSize + paletteBytes
  const fileHeader = Buffer.alloc(14)
  fileHeader.write('BM', 0, 'ascii')
  fileHeader.writeUInt32LE(14 + dibCopy.length, 2)
  fileHeader.writeUInt32LE(dataOffset, 10)
  return decodeBmpToSharp(Buffer.concat([fileHeader, dibCopy]))
}

interface LoadedImage {
  pipeline: sharp.Sharp
  cleanup?: () => Promise<void>
}

async function loadImageAsSharp(
  inputPath: string,
  options: Record<string, unknown>,
  heicConverter?: (inputPath: string, outputPath: string) => Promise<void>
): Promise<LoadedImage> {
  const ext = path.extname(inputPath).toLowerCase()

  if (ext === '.bmp') {
    const rawBuf = await fsp.readFile(inputPath)
    return { pipeline: decodeBmpToSharp(rawBuf) }
  }

  if (ext === '.ico') {
    const rawBuf = await fsp.readFile(inputPath)
    return { pipeline: decodeIcoToSharp(rawBuf) }
  }

  if (ext === '.svg') {
    const density = clamp(Number(options.density) || 150, 36, 1200)
    const rawBuf = await fsp.readFile(inputPath)
    return { pipeline: sharp(rawBuf, { density }) }
  }

  if (ext === '.heic' || ext === '.heif') {
    const rawBuf = await fsp.readFile(inputPath)
    try {
      const instance = sharp(rawBuf)
      // Probe real pixel decoding (metadata() alone succeeds even when libheif lacks HEVC decoder)
      await instance.clone().resize(1, 1).raw().toBuffer()
      return { pipeline: sharp(rawBuf).rotate() }
    } catch (sharpErr) {
      if (!heicConverter) {
        throw sharpErr
      }
      const tempPng = path.join(
        os.tmpdir(),
        `omniconvert-heic-${Date.now()}-${Math.random().toString(36).slice(2)}.png`
      )
      try {
        await heicConverter(inputPath, tempPng)
        const pngBuf = await fsp.readFile(tempPng)
        return {
          pipeline: sharp(pngBuf).rotate(),
          cleanup: async () => {
            await fsp.rm(tempPng, { force: true }).catch(() => {})
          }
        }
      } catch (convErr) {
        await fsp.rm(tempPng, { force: true }).catch(() => {})
        throw convErr
      }
    }
  }

  const rawBuf = await fsp.readFile(inputPath)
  return { pipeline: sharp(rawBuf).rotate() }
}

interface EncodeOptions {
  format: string
  quality: number
  stripMetadata: boolean
  backgroundColor: string
  pngPalette?: boolean
  icoSizes?: number[]
  mozjpeg?: boolean
}

async function encodeImageBuffer(source: sharp.Sharp, opts: EncodeOptions): Promise<Buffer> {
  const fmt = normalizeFormat(opts.format)
  const quality = clamp(Math.round(opts.quality), 1, 100)
  let pipeline = source.clone()

  if (!opts.stripMetadata && fmt !== 'bmp' && fmt !== 'ico') {
    pipeline = pipeline.withMetadata()
  }

  switch (fmt) {
    case 'jpg':
      return pipeline
        .flatten({ background: opts.backgroundColor })
        .jpeg({ quality, mozjpeg: opts.mozjpeg ?? false })
        .toBuffer()

    case 'png':
      if (opts.pngPalette) {
        return pipeline.png({ palette: true, quality, compressionLevel: 9 }).toBuffer()
      }
      return pipeline.png({ compressionLevel: 9 }).toBuffer()

    case 'webp':
      return pipeline.webp({ quality }).toBuffer()

    case 'avif':
      return pipeline.avif({ quality }).toBuffer()

    case 'tiff':
      return pipeline.tiff({ quality, compression: 'lzw' }).toBuffer()

    case 'gif':
      return pipeline.gif().toBuffer()

    case 'bmp':
      return encodeSharpToBmp(pipeline, opts.backgroundColor)

    case 'ico': {
      const sizes = opts.icoSizes ?? DEFAULT_ICO_SIZES
      const entries: Array<{ size: number; png: Buffer }> = []
      for (const size of sizes) {
        const png = await source
          .clone()
          .resize({
            width: size,
            height: size,
            fit: 'contain',
            background: { r: 0, g: 0, b: 0, alpha: 0 }
          })
          .png({ compressionLevel: 9 })
          .toBuffer()
        entries.push({ size, png })
      }
      return buildIcoBuffer(entries)
    }

    default:
      throw new Error(`Unsupported image format: ${fmt}`)
  }
}

async function compressToTargetSize(
  baseBuffer: Buffer,
  baseWidth: number,
  baseHeight: number,
  targetBytes: number,
  opts: Omit<EncodeOptions, 'quality'>
): Promise<Buffer> {
  const fmt = normalizeFormat(opts.format)
  const usePaletteForPng = fmt === 'png' ? true : opts.pngPalette
  const encodeAt = async (buf: Buffer, quality: number): Promise<Buffer> =>
    encodeImageBuffer(sharp(buf), {
      ...opts,
      format: fmt,
      quality,
      pngPalette: usePaletteForPng,
      mozjpeg: true
    })

  // Binary search quality in [10, 95] up to 8 iterations
  if (fmt !== 'bmp' && fmt !== 'gif' && fmt !== 'ico') {
    let low = 10
    let high = 95
    let bestFit: Buffer | null = null
    let smallest: Buffer | null = null

    for (let iter = 0; iter < 8 && low <= high; iter += 1) {
      const mid = Math.floor((low + high) / 2)
      const candidate = await encodeAt(baseBuffer, mid)
      if (!smallest || candidate.length < smallest.length) {
        smallest = candidate
      }
      if (candidate.length <= targetBytes) {
        bestFit = candidate
        low = mid + 1
      } else {
        high = mid - 1
      }
    }

    if (bestFit) {
      return bestFit
    }

    // Even quality 10 exceeded target: progressively downscale dimensions by 0.85x
    let currentWidth = baseWidth
    let currentHeight = baseHeight
    for (let step = 0; step < 16; step += 1) {
      currentWidth = Math.max(16, Math.round(currentWidth * 0.85))
      currentHeight = Math.max(16, Math.round(currentHeight * 0.85))
      const resizedBuf = await sharp(baseBuffer)
        .resize({ width: currentWidth, height: currentHeight, fit: 'inside' })
        .png()
        .toBuffer()
      const candidate = await encodeAt(resizedBuf, 10)
      if (!smallest || candidate.length < smallest.length) {
        smallest = candidate
      }
      if (candidate.length <= targetBytes) {
        return candidate
      }
      if (currentWidth <= 16 && currentHeight <= 16) {
        break
      }
    }

    return smallest ?? baseBuffer
  }

  // Non-quality-tunable formats (bmp, gif, ico): downscale until target fits
  let candidate = await encodeAt(baseBuffer, 80)
  if (candidate.length <= targetBytes || fmt === 'ico') {
    return candidate
  }

  let currentWidth = baseWidth
  let currentHeight = baseHeight
  for (let step = 0; step < 16; step += 1) {
    currentWidth = Math.max(16, Math.round(currentWidth * 0.85))
    currentHeight = Math.max(16, Math.round(currentHeight * 0.85))
    const resizedBuf = await sharp(baseBuffer)
      .resize({ width: currentWidth, height: currentHeight, fit: 'inside' })
      .png()
      .toBuffer()
    candidate = await encodeAt(resizedBuf, 80)
    if (candidate.length <= targetBytes || (currentWidth <= 16 && currentHeight <= 16)) {
      return candidate
    }
  }
  return candidate
}

function buildTextWatermarkSvg(
  width: number,
  height: number,
  text: string,
  options: Record<string, unknown>
): Buffer {
  const escaped = escapeXml(text)
  const color = parseColor(options.watermarkColor, '#ffffff')
  const opacity = clamp(
    options.watermarkOpacity === undefined ? 0.45 : Number(options.watermarkOpacity),
    0,
    1
  )
  const minDim = Math.max(1, Math.min(width, height))
  const fontSize = Math.max(
    12,
    Math.round(Number(options.watermarkSize) || Math.max(16, minDim * 0.055))
  )
  const position = String(options.watermarkPosition ?? 'bottom-right')

  let body: string
  if (position === 'center') {
    body = `<text x="${width / 2}" y="${height / 2}" font-family="${WATERMARK_FONT_FAMILY}" font-size="${fontSize}" fill="${escapeXml(color)}" fill-opacity="${opacity}" text-anchor="middle" dominant-baseline="central">${escaped}</text>`
  } else if (position === 'tile') {
    const stepX = Math.max(fontSize * Math.max(3, text.length * 0.9), 140)
    const stepY = Math.max(fontSize * 3.5, 110)
    const nodes: string[] = []
    for (let y = -stepY; y < height + stepY; y += stepY) {
      for (let x = -stepX; x < width + stepX; x += stepX) {
        nodes.push(
          `<text x="${Math.round(x)}" y="${Math.round(y)}" transform="rotate(-25 ${Math.round(x)} ${Math.round(y)})" font-family="${WATERMARK_FONT_FAMILY}" font-size="${fontSize}" fill="${escapeXml(color)}" fill-opacity="${opacity}" text-anchor="middle" dominant-baseline="central">${escaped}</text>`
        )
      }
    }
    body = nodes.join('')
  } else {
    const pad = Math.max(10, Math.round(fontSize * 0.7))
    body = `<text x="${width - pad}" y="${height - pad}" font-family="${WATERMARK_FONT_FAMILY}" font-size="${fontSize}" fill="${escapeXml(color)}" fill-opacity="${opacity}" text-anchor="end" dominant-baseline="auto">${escaped}</text>`
  }

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${body}</svg>`
  return Buffer.from(svg, 'utf8')
}

async function buildImageWatermarkOverlays(
  baseWidth: number,
  baseHeight: number,
  watermarkImagePath: string,
  options: Record<string, unknown>,
  heicConverter?: (inputPath: string, outputPath: string) => Promise<void>
): Promise<sharp.OverlayOptions[]> {
  const opacity = clamp(
    options.watermarkOpacity === undefined ? 0.6 : Number(options.watermarkOpacity),
    0,
    1
  )
  const position = String(options.watermarkPosition ?? 'bottom-right')

  const loaded = await loadImageAsSharp(watermarkImagePath, options, heicConverter)
  try {
    const oriented = await loaded.pipeline
      .clone()
      .ensureAlpha()
      .png()
      .toBuffer({ resolveWithObject: true })

    const safeBaseW = Math.max(1, baseWidth)
    const safeBaseH = Math.max(1, baseHeight)
    const rawTargetW = Math.round(safeBaseW * 0.35)
    const rawTargetH = Math.round(safeBaseH * 0.35)
    const maxWmWidth = Math.max(
      1,
      Math.min(safeBaseW, safeBaseW >= 48 ? Math.max(16, rawTargetW) : rawTargetW)
    )
    const maxWmHeight = Math.max(
      1,
      Math.min(safeBaseH, safeBaseH >= 48 ? Math.max(16, rawTargetH) : rawTargetH)
    )

    let wmPipeline = sharp(oriented.data)
    if (oriented.info.width > maxWmWidth || oriented.info.height > maxWmHeight) {
      wmPipeline = wmPipeline.resize({
        width: maxWmWidth,
        height: maxWmHeight,
        fit: 'inside'
      })
    }

    const { data, info } = await wmPipeline
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true })

    if (opacity < 1) {
      for (let i = 3; i < data.length; i += 4) {
        data[i] = Math.round(data[i] * opacity)
      }
    }

    const wmPng = await sharp(data, {
      raw: { width: info.width, height: info.height, channels: 4 }
    })
      .png()
      .toBuffer()

    if (position === 'center') {
      return [
        {
          input: wmPng,
          left: Math.max(0, Math.round((safeBaseW - info.width) / 2)),
          top: Math.max(0, Math.round((safeBaseH - info.height) / 2))
        }
      ]
    }

    if (position === 'tile') {
      const stepX = info.width + Math.max(24, Math.round(info.width * 0.5))
      const stepY = info.height + Math.max(24, Math.round(info.height * 0.5))
      const overlays: sharp.OverlayOptions[] = []
      for (let y = 0; y < safeBaseH; y += stepY) {
        for (let x = 0; x < safeBaseW; x += stepX) {
          overlays.push({ input: wmPng, left: x, top: y })
        }
      }
      return overlays
    }

    const rawPad = Math.max(10, Math.round(Math.min(safeBaseW, safeBaseH) * 0.02))
    const maxSafePad = Math.max(
      0,
      Math.floor(Math.min(safeBaseW - info.width, safeBaseH - info.height) / 4)
    )
    const pad = Math.min(rawPad, maxSafePad)
    return [
      {
        input: wmPng,
        left: Math.max(0, safeBaseW - info.width - pad),
        top: Math.max(0, safeBaseH - info.height - pad)
      }
    ]
  } finally {
    if (loaded.cleanup) {
      await loaded.cleanup()
    }
  }
}

async function runStitch(
  inputPaths: string[],
  outputDir: string,
  options: Record<string, unknown>,
  cb?: EngineCallbacks,
  heicConverter?: (inputPath: string, outputPath: string) => Promise<void>
): Promise<{ outputPaths: string[]; outputSizeBytes: number }> {
  const direction = options.direction === 'horizontal' ? 'horizontal' : 'vertical'
  const gap = Math.max(0, Math.round(Number(options.gap) || 0))
  const backgroundColor = parseColor(options.backgroundColor, '#ffffff')
  const alignWidth = options.alignWidth !== false
  const firstDefaultFmt = resolveDefaultWritableFormat(path.extname(inputPaths[0]))
  const format = normalizeFormat(options.format, firstDefaultFmt)
  const quality = clamp(Number(options.quality) || 90, 1, 100)
  const stripMetadata = options.stripMetadata === true

  const items: Array<{ buf: Buffer; width: number; height: number }> = []
  let targetCrossDim = 0

  for (let i = 0; i < inputPaths.length; i += 1) {
    throwIfAborted(cb?.signal)
    cb?.onProgress?.(Math.round((i / inputPaths.length) * 60), `Loading image ${i + 1}/${inputPaths.length}`)
    const loaded = await loadImageAsSharp(inputPaths[i], options, heicConverter)
    try {
      // Materialize after EXIF auto-rotation so width/height reflect real upright orientation
      const oriented = await loaded.pipeline
        .clone()
        .ensureAlpha()
        .png()
        .toBuffer({ resolveWithObject: true })
      const origW = oriented.info.width
      const origH = oriented.info.height

      if (i === 0) {
        targetCrossDim = direction === 'vertical' ? origW : origH
      }

      let finalBuf = oriented.data
      let finalW = origW
      let finalH = origH
      if (alignWidth && targetCrossDim > 0) {
        if (direction === 'vertical' && origW !== targetCrossDim) {
          const resized = await sharp(oriented.data)
            .resize({ width: targetCrossDim })
            .ensureAlpha()
            .png()
            .toBuffer({ resolveWithObject: true })
          finalBuf = resized.data
          finalW = resized.info.width
          finalH = resized.info.height
        } else if (direction === 'horizontal' && origH !== targetCrossDim) {
          const resized = await sharp(oriented.data)
            .resize({ height: targetCrossDim })
            .ensureAlpha()
            .png()
            .toBuffer({ resolveWithObject: true })
          finalBuf = resized.data
          finalW = resized.info.width
          finalH = resized.info.height
        }
      }

      items.push({ buf: finalBuf, width: finalW, height: finalH })
    } finally {
      if (loaded.cleanup) {
        await loaded.cleanup()
      }
    }
  }

  throwIfAborted(cb?.signal)
  cb?.onProgress?.(70, 'Stitching images')

  const totalGap = gap * Math.max(0, items.length - 1)
  const canvasWidth =
    direction === 'vertical'
      ? Math.max(...items.map((it) => it.width))
      : items.reduce((sum, it) => sum + it.width, 0) + totalGap
  const canvasHeight =
    direction === 'vertical'
      ? items.reduce((sum, it) => sum + it.height, 0) + totalGap
      : Math.max(...items.map((it) => it.height))

  let cursor = 0
  const composites: sharp.OverlayOptions[] = items.map((it) => {
    const left =
      direction === 'vertical' ? Math.round((canvasWidth - it.width) / 2) : cursor
    const top =
      direction === 'vertical' ? cursor : Math.round((canvasHeight - it.height) / 2)
    cursor += (direction === 'vertical' ? it.height : it.width) + gap
    return { input: it.buf, left, top }
  })

  const stitchedPng = await sharp({
    create: {
      width: canvasWidth,
      height: canvasHeight,
      channels: 4,
      background: backgroundColor
    }
  })
    .composite(composites)
    .png()
    .toBuffer()

  const outputBuf = await encodeImageBuffer(sharp(stitchedPng), {
    format,
    quality,
    stripMetadata,
    backgroundColor,
    icoSizes: sanitizeIcoSizes(options.icoSizes)
  })

  const firstBase = path.parse(inputPaths[0]).name
  const outPath = getUniqueOutputPath(outputDir, `${firstBase}_stitched`, format)
  await fsp.writeFile(outPath, outputBuf)

  cb?.onProgress?.(100, 'Completed')
  return { outputPaths: [outPath], outputSizeBytes: outputBuf.length }
}

export async function runImageTask(
  type: 'image-convert' | 'image-compress' | 'image-edit',
  inputPaths: string[],
  outputDir: string,
  options: Record<string, unknown>,
  cb?: EngineCallbacks,
  heicConverter?: (inputPath: string, outputPath: string) => Promise<void>
): Promise<{ outputPaths: string[]; outputSizeBytes: number }> {
  if (inputPaths.length === 0) {
    return { outputPaths: [], outputSizeBytes: 0 }
  }

  await fsp.mkdir(outputDir, { recursive: true })

  if (type === 'image-edit' && options.editMode === 'stitch') {
    return runStitch(inputPaths, outputDir, options, cb, heicConverter)
  }

  const outputPaths: string[] = []
  let outputSizeBytes = 0

  for (let i = 0; i < inputPaths.length; i += 1) {
    throwIfAborted(cb?.signal)
    const inputPath = inputPaths[i]
    const parsed = path.parse(inputPath)
    const inputExt = normalizeFormat(parsed.ext, 'png')
    const baseProgress = Math.round((i / inputPaths.length) * 100)
    cb?.onProgress?.(baseProgress, `Processing ${parsed.base}`)

    const loaded = await loadImageAsSharp(inputPath, options, heicConverter)
    try {
      let outBuf: Buffer
      let outFormat: string
      const backgroundColor = parseColor(options.backgroundColor, '#ffffff')

      if (type === 'image-convert') {
        outFormat = normalizeFormat(options.format, 'png')
        const quality = clamp(Number(options.quality) || 88, 1, 100)
        const stripMetadata = options.stripMetadata === true
        const icoSizes = sanitizeIcoSizes(options.icoSizes)

        outBuf = await encodeImageBuffer(loaded.pipeline, {
          format: outFormat,
          quality,
          stripMetadata,
          backgroundColor,
          icoSizes
        })
      } else if (type === 'image-compress') {
        const mode = options.mode === 'target-size' ? 'target-size' : 'quality'
        const keepFormat = options.keepFormat !== false
        const rawOutFormat =
          !keepFormat && options.format
            ? normalizeFormat(options.format, inputExt)
            : normalizeFormat(options.format ?? inputExt, inputExt)
        if (rawOutFormat === 'heic' || rawOutFormat === 'heif') {
          outFormat = 'jpg'
        } else if (rawOutFormat === 'svg' || (keepFormat && rawOutFormat === 'ico')) {
          outFormat = 'png'
        } else {
          outFormat = rawOutFormat
        }
        const stripMetadata = options.stripMetadata !== false
        const pngPalette = options.pngPalette !== false
        const quality = clamp(Number(options.quality) || 75, 1, 100)
        const icoSizes = sanitizeIcoSizes(options.icoSizes)

        if (mode === 'target-size') {
          const targetSizeKB = Math.max(1, Number(options.targetSizeKB) || 500)
          const targetBytes = targetSizeKB * 1024
          const { data: basePng, info } = await loaded.pipeline
            .clone()
            .png()
            .toBuffer({ resolveWithObject: true })
          outBuf = await compressToTargetSize(basePng, info.width, info.height, targetBytes, {
            format: outFormat,
            stripMetadata,
            backgroundColor,
            pngPalette,
            icoSizes
          })
        } else {
          outBuf = await encodeImageBuffer(loaded.pipeline, {
            format: outFormat,
            quality,
            stripMetadata,
            backgroundColor,
            pngPalette,
            icoSizes,
            mozjpeg: true
          })
        }
      } else {
        // image-edit: transform mode
        outFormat = normalizeFormat(options.format, resolveDefaultWritableFormat(inputExt))
        const quality = clamp(Number(options.quality) || 90, 1, 100)
        const stripMetadata = options.stripMetadata === true

        // Materialize as PNG after EXIF auto-rotation so raw BMP pipelines work
        // and subsequent user rotate() does not overwrite EXIF auto-orientation
        const baseOriented = await (
          !stripMetadata ? loaded.pipeline.clone().withMetadata() : loaded.pipeline.clone()
        )
          .png()
          .toBuffer({ resolveWithObject: true })

        const rotateDeg = Number(options.rotate) || 0
        const hasFlip = options.flipV === true || options.flipH === true
        let preMeta = baseOriented

        if (rotateDeg !== 0 || hasFlip) {
          let stepPipeline = sharp(baseOriented.data)
          if (rotateDeg !== 0) {
            stepPipeline = stepPipeline.rotate(rotateDeg)
          }
          if (options.flipV === true) {
            stepPipeline = stepPipeline.flip()
          }
          if (options.flipH === true) {
            stepPipeline = stepPipeline.flop()
          }
          preMeta = await (!stripMetadata ? stepPipeline.withMetadata() : stepPipeline)
            .png()
            .toBuffer({ resolveWithObject: true })
        }

        const curW = preMeta.info.width
        const curH = preMeta.info.height
        let pipeline = sharp(preMeta.data)

        const resizeMode = String(options.resizeMode ?? 'none')
        let didResize = false
        if (resizeMode === 'width' && Number(options.width) > 0) {
          pipeline = pipeline.resize({ width: Math.round(Number(options.width)) })
          didResize = true
        } else if (resizeMode === 'height' && Number(options.height) > 0) {
          pipeline = pipeline.resize({ height: Math.round(Number(options.height)) })
          didResize = true
        } else if (resizeMode === 'max-edge' && Number(options.maxEdge) > 0) {
          const edge = Math.round(Number(options.maxEdge))
          pipeline = pipeline.resize({ width: edge, height: edge, fit: 'inside', withoutEnlargement: true })
          didResize = true
        } else if (resizeMode === 'percent' && Number(options.percent) > 0) {
          const ratio = clamp(Number(options.percent) / 100, 0.01, 10)
          pipeline = pipeline.resize({
            width: Math.max(1, Math.round(curW * ratio)),
            height: Math.max(1, Math.round(curH * ratio)),
            fit: 'fill'
          })
          didResize = true
        }

        const transformed = didResize
          ? await (!stripMetadata ? pipeline.withMetadata() : pipeline)
              .png()
              .toBuffer({ resolveWithObject: true })
          : preMeta
        const overlays: sharp.OverlayOptions[] = []

        const watermarkText =
          typeof options.watermarkText === 'string' ? options.watermarkText.trim() : ''
        if (watermarkText.length > 0) {
          overlays.push({
            input: buildTextWatermarkSvg(
              transformed.info.width,
              transformed.info.height,
              watermarkText,
              options
            ),
            top: 0,
            left: 0
          })
        }

        const watermarkImagePath =
          typeof options.watermarkImagePath === 'string' ? options.watermarkImagePath.trim() : ''
        if (watermarkImagePath.length > 0 && fs.existsSync(watermarkImagePath)) {
          const imgOverlays = await buildImageWatermarkOverlays(
            transformed.info.width,
            transformed.info.height,
            watermarkImagePath,
            options,
            heicConverter
          )
          overlays.push(...imgOverlays)
        }

        const finalSource =
          overlays.length > 0
            ? sharp(
                await (!stripMetadata
                  ? sharp(transformed.data).composite(overlays).withMetadata()
                  : sharp(transformed.data).composite(overlays)
                )
                  .png()
                  .toBuffer()
              )
            : sharp(transformed.data)

        outBuf = await encodeImageBuffer(finalSource, {
          format: outFormat,
          quality,
          stripMetadata,
          backgroundColor,
          icoSizes: sanitizeIcoSizes(options.icoSizes)
        })
      }

      const outPath = getUniqueOutputPath(outputDir, parsed.name, outFormat)
      await fsp.writeFile(outPath, outBuf)
      outputPaths.push(outPath)
      outputSizeBytes += outBuf.length

      cb?.onProgress?.(Math.round(((i + 1) / inputPaths.length) * 100), `Saved ${path.basename(outPath)}`)
    } finally {
      if (loaded.cleanup) {
        await loaded.cleanup()
      }
    }
  }

  return { outputPaths, outputSizeBytes }
}
