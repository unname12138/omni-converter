import { mkdir, writeFile } from 'node:fs/promises'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)
const buildDir = resolve(__dirname, '..', 'build')

const iconSvg = `
<svg width="256" height="256" viewBox="0 0 256 256" fill="none" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="bg" x1="24" y1="16" x2="232" y2="240" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#3B82F6" />
      <stop offset="50%" stop-color="#4F46E5" />
      <stop offset="100%" stop-color="#06B6D4" />
    </linearGradient>
    <linearGradient id="card1" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.98" />
      <stop offset="100%" stop-color="#E0E7FF" stop-opacity="0.92" />
    </linearGradient>
    <linearGradient id="accent" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#38BDF8" />
      <stop offset="100%" stop-color="#FFFFFF" />
    </linearGradient>
    <filter id="shadow" x="28" y="34" width="200" height="204" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB">
      <feDropShadow dx="0" dy="8" stdDeviation="10" flood-color="#1E1B4B" flood-opacity="0.28" />
    </filter>
  </defs>

  <!-- Rounded squircle background -->
  <rect x="12" y="12" width="232" height="232" rx="54" fill="url(#bg)" />
  <rect x="14" y="14" width="228" height="228" rx="52" stroke="#FFFFFF" stroke-opacity="0.22" stroke-width="4" />

  <!-- Subtle radial highlight -->
  <circle cx="76" cy="64" r="78" fill="#FFFFFF" fill-opacity="0.08" />

  <!-- Stylized conversion ring + dual arrows -->
  <g filter="url(#shadow)">
    <!-- Top arc arrow -->
    <path
      d="M72 114C72 78.6538 100.654 50 136 50C156.92 50 175.495 60.0398 187.185 75.5631"
      stroke="url(#accent)"
      stroke-width="18"
      stroke-linecap="round"
    />
    <path
      d="M192 46L194 84L156 80"
      stroke="#FFFFFF"
      stroke-width="16"
      stroke-linecap="round"
      stroke-linejoin="round"
    />

    <!-- Bottom arc arrow -->
    <path
      d="M184 142C184 177.346 155.346 206 120 206C99.0804 206 80.5051 195.96 68.8147 180.437"
      stroke="#FFFFFF"
      stroke-width="18"
      stroke-linecap="round"
    />
    <path
      d="M64 210L62 172L100 176"
      stroke="#FFFFFF"
      stroke-width="16"
      stroke-linecap="round"
      stroke-linejoin="round"
    />

    <!-- Center layered file diamond/badge -->
    <rect x="92" y="92" width="72" height="72" rx="18" fill="url(#card1)" />
    <path
      d="M114 114H142M114 128H142M114 142H130"
      stroke="#4F46E5"
      stroke-width="8"
      stroke-linecap="round"
    />
  </g>
</svg>
`

/**
 * Pack an array of PNG buffers into a valid Windows PNG-in-ICO file.
 * @param {Array<{ size: number, data: Buffer }>} entries
 * @returns {Buffer}
 */
function buildIco(entries) {
  const headerSize = 6
  const dirEntrySize = 16
  const header = Buffer.alloc(headerSize + entries.length * dirEntrySize)

  // ICONDIR
  header.writeUInt16LE(0, 0) // Reserved
  header.writeUInt16LE(1, 2) // Image type: 1 = ICO
  header.writeUInt16LE(entries.length, 4) // Number of images

  let offset = header.length
  entries.forEach((entry, index) => {
    const pos = headerSize + index * dirEntrySize
    const dim = entry.size >= 256 ? 0 : entry.size
    header.writeUInt8(dim, pos) // Width (0 = 256)
    header.writeUInt8(dim, pos + 1) // Height (0 = 256)
    header.writeUInt8(0, pos + 2) // Color count
    header.writeUInt8(0, pos + 3) // Reserved
    header.writeUInt16LE(1, pos + 4) // Color planes
    header.writeUInt16LE(32, pos + 6) // Bits per pixel
    header.writeUInt32LE(entry.data.length, pos + 8) // Size of PNG data
    header.writeUInt32LE(offset, pos + 12) // Offset to PNG data
    offset += entry.data.length
  })

  return Buffer.concat([header, ...entries.map((e) => e.data)])
}

async function main() {
  await mkdir(buildDir, { recursive: true })
  const svgBuffer = Buffer.from(iconSvg)

  // High-res 256x256 PNG
  const png256 = await sharp(svgBuffer, { density: 144 })
    .resize(256, 256)
    .png({ compressionLevel: 9 })
    .toBuffer()

  const pngPath = resolve(buildDir, 'icon.png')
  await writeFile(pngPath, png256)

  // Multi-resolution ICO (PNG-in-ICO format supported by Windows Vista+ and electron-builder)
  const sizes = [16, 24, 32, 48, 64, 128, 256]
  const entries = await Promise.all(
    sizes.map(async (size) => ({
      size,
      data:
        size === 256
          ? png256
          : await sharp(png256).resize(size, size).png({ compressionLevel: 9 }).toBuffer()
    }))
  )

  const icoBuffer = buildIco(entries)
  const icoPath = resolve(buildDir, 'icon.ico')
  await writeFile(icoPath, icoBuffer)

  console.log(`Generated ${pngPath} (${png256.length} bytes)`)
  console.log(`Generated ${icoPath} (${icoBuffer.length} bytes)`)
}

main().catch((err) => {
  console.error('Failed to generate icons:', err)
  process.exit(1)
})
