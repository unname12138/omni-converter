import { execFile } from 'node:child_process'
import fsSync from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import sharp from 'sharp'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getUniqueOutputPath, runImageTask } from '../../src/main/engines/imageEngine'

const execFileAsync = promisify(execFile)

let tmpDir = ''
let samplePng = ''
let sampleAlphaPng = ''
let sampleNoisyPng = ''
let sampleSecondPng = ''
let sampleSvg = ''
let watermarkPng = ''
let sampleBmp = ''
let sampleIco = ''
let sampleDib32Ico = ''
let sampleTif = ''
let portraitExifJpg = ''
let tinyPng = ''
let realHeic = ''

function buildSyntheticDibIco(
  width: number,
  height: number,
  rgb: [number, number, number],
  bitCount: 24 | 32 = 32
): Buffer {
  const headerSize = 40
  const bytesPerPixel = bitCount / 8
  const rowStride = Math.ceil((width * bytesPerPixel) / 4) * 4
  const xorSize = rowStride * height
  const andRowStride = Math.ceil(width / 32) * 4
  const andSize = andRowStride * height
  const dibSize = headerSize + xorSize + andSize

  const dib = Buffer.alloc(dibSize)
  dib.writeUInt32LE(headerSize, 0)
  dib.writeInt32LE(width, 4)
  dib.writeInt32LE(height * 2, 8) // ICO DIB height = 2x for XOR + AND masks
  dib.writeUInt16LE(1, 12) // planes
  dib.writeUInt16LE(bitCount, 14)
  dib.writeUInt32LE(0, 16) // BI_RGB
  dib.writeUInt32LE(xorSize + andSize, 20)

  // Bottom-up BGRA/BGR rows
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const pos = headerSize + y * rowStride + x * bytesPerPixel
      dib[pos] = rgb[2] // B
      dib[pos + 1] = rgb[1] // G
      dib[pos + 2] = rgb[0] // R
      if (bitCount === 32) {
        dib[pos + 3] = 255 // A
      }
    }
  }

  const icoHeader = Buffer.alloc(6 + 16)
  icoHeader.writeUInt16LE(0, 0) // reserved
  icoHeader.writeUInt16LE(1, 2) // ICO
  icoHeader.writeUInt16LE(1, 4) // 1 entry
  icoHeader.writeUInt8(width >= 256 ? 0 : width, 6)
  icoHeader.writeUInt8(height >= 256 ? 0 : height, 7)
  icoHeader.writeUInt16LE(1, 10)
  icoHeader.writeUInt16LE(bitCount, 12)
  icoHeader.writeUInt32LE(dib.length, 14)
  icoHeader.writeUInt32LE(22, 18)

  return Buffer.concat([icoHeader, dib])
}

async function createNoisyPng(filePath: string, width: number, height: number): Promise<void> {
  const buf = Buffer.allocUnsafe(width * height * 3)
  let seed = 123456789
  for (let i = 0; i < buf.length; i += 1) {
    seed = (seed * 1664525 + 1013904223) >>> 0
    buf[i] = (seed >>> 24) & 0xff
  }
  await sharp(buf, { raw: { width, height, channels: 3 } }).png().toFile(filePath)
}

describe('imageEngine', () => {
  beforeAll(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'omniconvert-img-test-'))

    samplePng = path.join(tmpDir, 'sample.png')
    sampleAlphaPng = path.join(tmpDir, 'alpha.png')
    sampleNoisyPng = path.join(tmpDir, 'noisy.png')
    sampleSecondPng = path.join(tmpDir, 'second.png')
    sampleSvg = path.join(tmpDir, 'vector.svg')
    watermarkPng = path.join(tmpDir, 'wm.png')

    // Distinct asymmetric RGB image (red top-left, blue bottom-right)
    const w = 160
    const h = 120
    const rgb = Buffer.alloc(w * h * 3)
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const idx = (y * w + x) * 3
        rgb[idx] = Math.round((x / w) * 255)
        rgb[idx + 1] = Math.round((y / h) * 200)
        rgb[idx + 2] = x < w / 2 && y < h / 2 ? 20 : 220
      }
    }
    await sharp(rgb, { raw: { width: w, height: h, channels: 3 } }).png().toFile(samplePng)

    // Image with transparent pixels
    await sharp({
      create: {
        width: 100,
        height: 80,
        channels: 4,
        background: { r: 220, g: 50, b: 50, alpha: 0.5 }
      }
    })
      .png()
      .toFile(sampleAlphaPng)

    await createNoisyPng(sampleNoisyPng, 320, 240)

    await sharp({
      create: {
        width: 240,
        height: 100,
        channels: 3,
        background: { r: 40, g: 160, b: 90 }
      }
    })
      .png()
      .toFile(sampleSecondPng)

    await fs.writeFile(
      sampleSvg,
      '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"><rect width="120" height="80" fill="#2563eb"/><circle cx="60" cy="40" r="24" fill="#fbbf24"/></svg>',
      'utf8'
    )

    await sharp({
      create: {
        width: 40,
        height: 40,
        channels: 4,
        background: { r: 255, g: 255, b: 0, alpha: 0.8 }
      }
    })
      .png()
      .toFile(watermarkPng)

    // Portrait EXIF orientation=6 JPEG (stored 200x100, upright display 100x200)
    portraitExifJpg = path.join(tmpDir, 'portrait_exif6.jpg')
    await sharp({
      create: {
        width: 200,
        height: 100,
        channels: 3,
        background: { r: 200, g: 80, b: 40 }
      }
    })
      .jpeg({ quality: 92 })
      .withMetadata({ orientation: 6 })
      .toFile(portraitExifJpg)

    // Tiny 12x12 PNG for tiny-image watermark clamp testing
    tinyPng = path.join(tmpDir, 'tiny_12x12.png')
    await sharp({
      create: {
        width: 12,
        height: 12,
        channels: 4,
        background: { r: 30, g: 120, b: 220, alpha: 1 }
      }
    })
      .png()
      .toFile(tinyPng)

    // Sample .tif (3-letter extension)
    sampleTif = path.join(tmpDir, 'scan.tif')
    await sharp(samplePng).tiff().toFile(sampleTif)

    // Sample BMP and multi-size PNG-in-ICO
    const fixturesDir = path.join(tmpDir, 'fixtures')
    const bmpRes = await runImageTask('image-convert', [samplePng], fixturesDir, {
      format: 'bmp',
      backgroundColor: '#ffffff'
    })
    sampleBmp = bmpRes.outputPaths[0]

    const icoRes = await runImageTask('image-convert', [samplePng], fixturesDir, {
      format: 'ico',
      icoSizes: [16, 32, 64]
    })
    sampleIco = icoRes.outputPaths[0]

    // Synthetic 32-bit DIB-in-ICO (height=2x for XOR+AND masks)
    sampleDib32Ico = path.join(tmpDir, 'dib32.ico')
    await fs.writeFile(sampleDib32Ico, buildSyntheticDibIco(32, 32, [210, 60, 40], 32))

    // Generate a real HEIC file via python/.venv pillow_heif if available
    const venvPython = path.resolve(process.cwd(), 'python', '.venv', 'Scripts', 'python.exe')
    if (fsSync.existsSync(venvPython)) {
      const candidateHeic = path.join(tmpDir, 'real_sample.heic')
      try {
        await execFileAsync(
          venvPython,
          [
            '-c',
            [
              'import sys',
              'from PIL import Image',
              'import pillow_heif',
              'pillow_heif.register_heif_opener()',
              'img = Image.new("RGB", (120, 80), (45, 135, 225))',
              'img.save(sys.argv[1], format="HEIF")'
            ].join('; '),
            candidateHeic
          ],
          { windowsHide: true, timeout: 15000 }
        )
        if (fsSync.existsSync(candidateHeic)) {
          realHeic = candidateHeic
        }
      } catch {
        // Optional when pillow_heif is unavailable
      }
    }
  }, 30000)

  afterAll(async () => {
    if (tmpDir) {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })

  it('generates collision-free output paths', async () => {
    const dir = path.join(tmpDir, 'unique')
    await fs.mkdir(dir, { recursive: true })
    const p1 = getUniqueOutputPath(dir, 'demo', 'png')
    await fs.writeFile(p1, 'a')
    const p2 = getUniqueOutputPath(dir, 'demo', '.png')
    await fs.writeFile(p2, 'b')
    const p3 = getUniqueOutputPath(dir, 'demo', 'png')

    expect(path.basename(p1)).toBe('demo.png')
    expect(path.basename(p2)).toBe('demo (1).png')
    expect(path.basename(p3)).toBe('demo (2).png')
  })

  it('converts PNG to JPG, WebP, AVIF, BMP, TIFF, ICO, and GIF', async () => {
    const formats = ['jpg', 'webp', 'avif', 'bmp', 'tiff', 'ico', 'gif']
    const outDir = path.join(tmpDir, 'convert-all')
    const progressValues: number[] = []

    for (const format of formats) {
      const res = await runImageTask(
        'image-convert',
        [samplePng],
        outDir,
        { format, quality: 82 },
        { onProgress: (p) => progressValues.push(p) }
      )
      expect(res.outputPaths).toHaveLength(1)
      expect(res.outputSizeBytes).toBeGreaterThan(0)
      expect(path.extname(res.outputPaths[0]).toLowerCase()).toBe(`.${format}`)
    }

    expect(progressValues.some((v) => v === 100)).toBe(true)

    // Verify SVG rasterization + alpha flattening to JPG
    const svgRes = await runImageTask('image-convert', [sampleSvg], outDir, {
      format: 'jpg',
      density: 150,
      backgroundColor: '#ffffff'
    })
    const svgMeta = await sharp(svgRes.outputPaths[0]).metadata()
    expect(svgMeta.format).toBe('jpeg')
    expect((svgMeta.width ?? 0)).toBeGreaterThan(120)

    const alphaJpg = await runImageTask('image-convert', [sampleAlphaPng], outDir, {
      format: 'jpg',
      backgroundColor: '#ffffff'
    })
    const alphaMeta = await sharp(alphaJpg.outputPaths[0]).metadata()
    expect(alphaMeta.hasAlpha).toBe(false)
  })

  it('builds valid multi-size PNG-in-ICO header', async () => {
    const outDir = path.join(tmpDir, 'ico-test')
    const sizes = [16, 32, 48, 256]
    const res = await runImageTask('image-convert', [samplePng], outDir, {
      format: 'ico',
      icoSizes: sizes
    })
    const buf = await fs.readFile(res.outputPaths[0])

    expect(buf.readUInt16LE(0)).toBe(0) // reserved
    expect(buf.readUInt16LE(2)).toBe(1) // ICO type
    expect(buf.readUInt16LE(4)).toBe(sizes.length)

    sizes.forEach((size, idx) => {
      const base = 6 + idx * 16
      expect(buf.readUInt8(base)).toBe(size === 256 ? 0 : size)
      expect(buf.readUInt8(base + 1)).toBe(size === 256 ? 0 : size)
      const imgSize = buf.readUInt32LE(base + 8)
      const imgOffset = buf.readUInt32LE(base + 12)
      expect(imgSize).toBeGreaterThan(0)
      // Verify embedded payload starts with PNG magic signature
      expect(buf.subarray(imgOffset, imgOffset + 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))).toBe(true)
    })
  })

  it('round-trips BMP with accurate RGB channel order', async () => {
    const outDir = path.join(tmpDir, 'bmp-roundtrip')
    const toBmp = await runImageTask('image-convert', [samplePng], outDir, {
      format: 'bmp',
      backgroundColor: '#ffffff'
    })
    const bmpBuf = await fs.readFile(toBmp.outputPaths[0])
    expect(bmpBuf.subarray(0, 2).toString('ascii')).toBe('BM')

    const toPng = await runImageTask('image-convert', [toBmp.outputPaths[0]], outDir, {
      format: 'png'
    })
    const orig = await sharp(samplePng).raw().toBuffer({ resolveWithObject: true })
    const back = await sharp(toPng.outputPaths[0]).removeAlpha().raw().toBuffer({ resolveWithObject: true })

    expect(back.info.width).toBe(orig.info.width)
    expect(back.info.height).toBe(orig.info.height)
    // Sample a couple of pixels to ensure R/G/B weren't swapped
    for (const [x, y] of [
      [20, 20],
      [140, 100],
      [80, 60]
    ]) {
      const idx = (y * orig.info.width + x) * 3
      expect(back.data[idx]).toBe(orig.data[idx])
      expect(back.data[idx + 1]).toBe(orig.data[idx + 1])
      expect(back.data[idx + 2]).toBe(orig.data[idx + 2])
    }
  })

  it('uses heicConverter fallback for HEIC files and cleans up temp PNG', async () => {
    const fakeHeic = path.join(tmpDir, 'photo.heic')
    await fs.writeFile(fakeHeic, Buffer.from('not-a-real-heic-payload'))
    const outDir = path.join(tmpDir, 'heic-out')
    let createdTempPath = ''

    const res = await runImageTask(
      'image-convert',
      [fakeHeic],
      outDir,
      { format: 'png' },
      undefined,
      async (_inPath, outTempPng) => {
        createdTempPath = outTempPng
        await fs.copyFile(samplePng, outTempPng)
      }
    )

    expect(createdTempPath).not.toBe('')
    await expect(fs.access(createdTempPath)).rejects.toThrow()
    const meta = await sharp(res.outputPaths[0]).metadata()
    expect(meta.format).toBe('png')
    expect(meta.width).toBe(160)
  })

  it('compresses images to target size for JPG and PNG', async () => {
    const outDir = path.join(tmpDir, 'compress-target')
    const targetKB = 25
    const targetBytes = targetKB * 1024

    const jpgRes = await runImageTask('image-compress', [sampleNoisyPng], outDir, {
      mode: 'target-size',
      targetSizeKB: targetKB,
      keepFormat: false,
      format: 'jpg'
    })
    expect(jpgRes.outputSizeBytes).toBeLessThanOrEqual(targetBytes)

    const pngRes = await runImageTask('image-compress', [sampleNoisyPng], outDir, {
      mode: 'target-size',
      targetSizeKB: targetKB,
      keepFormat: true
    })
    expect(pngRes.outputSizeBytes).toBeLessThanOrEqual(targetBytes)
  })

  it('supports transform (resize, rotate, flip, Chinese text watermark, image watermark)', async () => {
    const outDir = path.join(tmpDir, 'edit-transform')
    const res = await runImageTask('image-edit', [samplePng], outDir, {
      editMode: 'transform',
      rotate: 90,
      flipH: true,
      resizeMode: 'width',
      width: 240,
      watermarkText: 'OmniConvert 测试水印 <2026>',
      watermarkColor: '#ffffff',
      watermarkOpacity: 0.6,
      watermarkSize: 20,
      watermarkPosition: 'tile',
      watermarkImagePath: watermarkPng,
      format: 'png'
    })

    const meta = await sharp(res.outputPaths[0]).metadata()
    expect(meta.width).toBe(240)
    // Original was 160x120; after 90deg rotate it is 120x160; scaled to width 240 -> height 320
    expect(meta.height).toBe(320)
  })

  it('supports vertical and horizontal image stitching', async () => {
    const outDir = path.join(tmpDir, 'edit-stitch')
    const vertRes = await runImageTask('image-edit', [samplePng, sampleSecondPng], outDir, {
      editMode: 'stitch',
      direction: 'vertical',
      gap: 10,
      alignWidth: true,
      backgroundColor: '#f3f4f6',
      format: 'png'
    })
    const vertMeta = await sharp(vertRes.outputPaths[0]).metadata()
    expect(vertMeta.width).toBe(160)
    // samplePng: 160x120; sampleSecondPng 240x100 scaled to width 160 -> height ~67; + gap 10
    expect(vertMeta.height).toBeGreaterThan(185)
    expect(vertMeta.height).toBeLessThan(200)

    const horizRes = await runImageTask('image-edit', [samplePng, sampleSecondPng], outDir, {
      editMode: 'stitch',
      direction: 'horizontal',
      gap: 8,
      alignWidth: true,
      format: 'png'
    })
    const horizMeta = await sharp(horizRes.outputPaths[0]).metadata()
    expect(horizMeta.height).toBe(120)
    // 160 + (240 * 1.2 = 288) + 8 = 456
    expect(horizMeta.width).toBe(456)
  })

  it('respects AbortSignal cancellation', async () => {
    const controller = new AbortController()
    controller.abort()
    const outDir = path.join(tmpDir, 'aborted')

    await expect(
      runImageTask('image-convert', [samplePng], outDir, { format: 'png' }, { signal: controller.signal })
    ).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('probes real pixel decoding for HEIC files and invokes heicConverter fallback cleanly', async () => {
    const outDir = path.join(tmpDir, 'heic-real-out')
    const venvPython = path.resolve(process.cwd(), 'python', '.venv', 'Scripts', 'python.exe')

    // Test with a real HEIC file generated via pillow_heif (where Windows libheif metadata() succeeds but pixel decode fails)
    if (realHeic && fsSync.existsSync(venvPython)) {
      let converterCalled = false
      let tempPathUsed = ''
      const realHeicConverter = async (inPath: string, outPng: string): Promise<void> => {
        converterCalled = true
        tempPathUsed = outPng
        await execFileAsync(
          venvPython,
          [
            '-c',
            [
              'import sys',
              'from PIL import Image, ImageOps',
              'import pillow_heif',
              'pillow_heif.register_heif_opener()',
              'with Image.open(sys.argv[1]) as im:',
              '    ImageOps.exif_transpose(im).save(sys.argv[2], format="PNG")'
            ].join('\n'),
            inPath,
            outPng
          ],
          { windowsHide: true, timeout: 15000 }
        )
      }

      const webpRes = await runImageTask(
        'image-convert',
        [realHeic],
        outDir,
        { format: 'webp', quality: 85 },
        undefined,
        realHeicConverter
      )
      expect(webpRes.outputPaths).toHaveLength(1)
      const webpMeta = await sharp(webpRes.outputPaths[0]).metadata()
      expect(webpMeta.format).toBe('webp')
      expect(webpMeta.width).toBe(120)
      expect(webpMeta.height).toBe(80)
      if (converterCalled) {
        await expect(fs.access(tempPathUsed)).rejects.toThrow()
      }

      // On Windows sharp lacks HEVC decoder plugin, so converter fallback must be called
      if (process.platform === 'win32') {
        expect(converterCalled).toBe(true)
      }

      // image-compress with keepFormat: true on .heic must output valid .jpg
      const compRes = await runImageTask(
        'image-compress',
        [realHeic],
        outDir,
        { mode: 'quality', quality: 80, keepFormat: true },
        undefined,
        realHeicConverter
      )
      expect(path.extname(compRes.outputPaths[0]).toLowerCase()).toBe('.jpg')
      const jpgMeta = await sharp(compRes.outputPaths[0]).metadata()
      expect(jpgMeta.format).toBe('jpeg')
      expect(jpgMeta.width).toBe(120)
      expect(jpgMeta.height).toBe(80)

      // Real HEIC as image watermark must also work and clean up temp PNG
      let wmTempPath = ''
      const wmRes = await runImageTask(
        'image-edit',
        [samplePng],
        outDir,
        {
          editMode: 'transform',
          watermarkImagePath: realHeic,
          watermarkPosition: 'bottom-right',
          format: 'png'
        },
        undefined,
        async (inPath, outPng) => {
          wmTempPath = outPng
          await realHeicConverter(inPath, outPng)
        }
      )
      expect(wmRes.outputPaths).toHaveLength(1)
      if (wmTempPath) {
        await expect(fs.access(wmTempPath)).rejects.toThrow()
      }
    } else {
      // Fallback assertion when pillow_heif venv is absent
      const fakeHeic = path.join(tmpDir, 'fallback_only.heic')
      await fs.writeFile(fakeHeic, Buffer.from('non-decodable-heic'))
      let called = false
      const res = await runImageTask(
        'image-convert',
        [fakeHeic],
        outDir,
        { format: 'webp' },
        undefined,
        async (_inPath, outPng) => {
          called = true
          await fs.copyFile(samplePng, outPng)
        }
      )
      expect(called).toBe(true)
      expect((await sharp(res.outputPaths[0]).metadata()).format).toBe('webp')
    }
  }, 30000)

  it('auto-rotates EXIF orientation=6 (200x100 -> 100x200) across compress, edit, and vertical stitch', async () => {
    const outDir = path.join(tmpDir, 'exif-orient')

    // Compress while stripping EXIF: pixels must already be rotated to 100x200
    const compRes = await runImageTask('image-compress', [portraitExifJpg], outDir, {
      mode: 'quality',
      quality: 80,
      stripMetadata: true,
      keepFormat: true
    })
    const compMeta = await sharp(compRes.outputPaths[0]).metadata()
    expect(compMeta.width).toBe(100)
    expect(compMeta.height).toBe(200)

    // image-edit transform without explicit rotate keeps upright 100x200
    const editRes = await runImageTask('image-edit', [portraitExifJpg], outDir, {
      editMode: 'transform',
      resizeMode: 'none',
      rotate: 0,
      format: 'png'
    })
    const editMeta = await sharp(editRes.outputPaths[0]).metadata()
    expect(editMeta.width).toBe(100)
    expect(editMeta.height).toBe(200)

    // image-edit transform WITH user rotate=90 rotates upright 100x200 to 200x100
    const editRot90 = await runImageTask('image-edit', [portraitExifJpg], outDir, {
      editMode: 'transform',
      resizeMode: 'none',
      rotate: 90,
      format: 'png'
    })
    const editRot90Meta = await sharp(editRot90.outputPaths[0]).metadata()
    expect(editRot90Meta.width).toBe(200)
    expect(editRot90Meta.height).toBe(100)

    // Vertical stitch of two orientation=6 photos (100x200 each) yields 100x400
    const stitchRes = await runImageTask(
      'image-edit',
      [portraitExifJpg, portraitExifJpg],
      outDir,
      {
        editMode: 'stitch',
        direction: 'vertical',
        gap: 0,
        alignWidth: true,
        format: 'png'
      }
    )
    const stitchMeta = await sharp(stitchRes.outputPaths[0]).metadata()
    expect(stitchMeta.width).toBe(100)
    expect(stitchMeta.height).toBe(400)
  })

  it('supports BMP edit transform, BMP/ICO/SVG watermarks, ICO input decoding, .tif/.svg/.ico compress, and 12x12 tiny-image watermark', async () => {
    const outDir = path.join(tmpDir, 'compat-edge')

    // BMP image-edit transform (previously crashed on raw-pixel toBuffer)
    const bmpEdit = await runImageTask('image-edit', [sampleBmp], outDir, {
      editMode: 'transform',
      rotate: 90,
      flipH: true,
      resizeMode: 'width',
      width: 120,
      format: 'png'
    })
    const bmpEditMeta = await sharp(bmpEdit.outputPaths[0]).metadata()
    expect(bmpEditMeta.width).toBe(120)
    expect(bmpEditMeta.height).toBe(160)

    // PNG-in-ICO input conversion picks largest size (64x64)
    const icoPngOut = await runImageTask('image-convert', [sampleIco], outDir, {
      format: 'png'
    })
    const icoPngMeta = await sharp(icoPngOut.outputPaths[0]).metadata()
    expect(icoPngMeta.width).toBe(64)
    expect(icoPngMeta.height).toBe(64)

    // DIB-in-ICO (32-bit BGRA with 2x XOR+AND height) input conversion preserves RGB accurately
    const dibIcoOut = await runImageTask('image-convert', [sampleDib32Ico], outDir, {
      format: 'png'
    })
    const dibPixels = await sharp(dibIcoOut.outputPaths[0])
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true })
    expect(dibPixels.info.width).toBe(32)
    expect(dibPixels.info.height).toBe(32)
    expect(dibPixels.data[0]).toBe(210) // R
    expect(dibPixels.data[1]).toBe(60) // G
    expect(dibPixels.data[2]).toBe(40) // B
    expect(dibPixels.data[3]).toBe(255) // A

    // BMP, ICO, and SVG watermarks all load cleanly via loadImageAsSharp
    for (const wmPath of [sampleBmp, sampleIco, sampleDib32Ico, sampleSvg]) {
      const wmEdit = await runImageTask('image-edit', [samplePng], outDir, {
        editMode: 'transform',
        watermarkImagePath: wmPath,
        watermarkPosition: 'center',
        watermarkOpacity: 0.5,
        format: 'png'
      })
      const meta = await sharp(wmEdit.outputPaths[0]).metadata()
      expect(meta.width).toBe(160)
      expect(meta.height).toBe(120)
    }

    // image-compress with keepFormat: true on .tif, .svg, and .ico
    const tifComp = await runImageTask('image-compress', [sampleTif], outDir, {
      mode: 'quality',
      quality: 80,
      keepFormat: true
    })
    expect(path.extname(tifComp.outputPaths[0]).toLowerCase()).toBe('.tiff')
    expect((await sharp(tifComp.outputPaths[0]).metadata()).format).toBe('tiff')

    const svgComp = await runImageTask('image-compress', [sampleSvg], outDir, {
      mode: 'quality',
      quality: 80,
      keepFormat: true
    })
    expect(path.extname(svgComp.outputPaths[0]).toLowerCase()).toBe('.png')
    expect((await sharp(svgComp.outputPaths[0]).metadata()).format).toBe('png')

    const icoComp = await runImageTask('image-compress', [sampleIco], outDir, {
      mode: 'quality',
      quality: 80,
      keepFormat: true
    })
    expect(path.extname(icoComp.outputPaths[0]).toLowerCase()).toBe('.png')
    expect((await sharp(icoComp.outputPaths[0]).metadata()).format).toBe('png')

    // 12x12 tiny image with 40x40 watermark across all positions (must never throw composite size error)
    for (const pos of ['bottom-right', 'center', 'tile'] as const) {
      const tinyWm = await runImageTask('image-edit', [tinyPng], outDir, {
        editMode: 'transform',
        watermarkImagePath: watermarkPng,
        watermarkPosition: pos,
        watermarkOpacity: 0.7,
        format: 'png'
      })
      const tinyMeta = await sharp(tinyWm.outputPaths[0]).metadata()
      expect(tinyMeta.width).toBe(12)
      expect(tinyMeta.height).toBe(12)
    }
  })
})
