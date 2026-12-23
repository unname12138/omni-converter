// @ts-check
'use strict'

const fs = require('node:fs')
const path = require('node:path')
const ResEdit = require('resedit')

/**
 * Parse a semver string like "1.0.0" or "1.2.3-beta.1" into [major, minor, patch, build].
 * @param {string} version
 * @returns {[number, number, number, number]}
 */
function parseVersionTuple(version) {
  const core = String(version || '1.0.0').split('-')[0]
  const parts = core.split('.').map((n) => {
    const parsed = Number.parseInt(n, 10)
    return Number.isFinite(parsed) && parsed >= 0 ? Math.min(65535, parsed) : 0
  })
  return [parts[0] || 0, parts[1] || 0, parts[2] || 0, parts[3] || 0]
}

/**
 * Stamp custom icon and Windows PE VersionInfo onto the packaged executable using pure-JS resedit.
 * Preserves existing PE resources (including electron-builder's ELECTRONASAR integrity entry)
 * and avoids winCodeSign / rcedit EndUpdateResourceW failures on Windows without admin privileges.
 *
 * @param {string} exePath
 * @param {string} iconPath
 * @param {{ productName: string, productFilename: string, version: string }} meta
 */
function stampWindowsExecutable(exePath, iconPath, meta) {
  const exeData = fs.readFileSync(exePath)
  const exe = ResEdit.NtExecutable.from(exeData, { ignoreCert: true })
  const res = ResEdit.NtExecutableResource.from(exe)

  // 1. Replace application icon group(s) with build/icon.ico
  const iconFile = ResEdit.Data.IconFile.from(fs.readFileSync(iconPath))
  const iconDataList = iconFile.icons.map((item) => item.data)
  const existingGroups = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries)

  if (existingGroups.length > 0) {
    for (const group of existingGroups) {
      ResEdit.Resource.IconGroupEntry.replaceIconsForResource(
        res.entries,
        group.id,
        group.lang,
        iconDataList
      )
    }
  } else {
    ResEdit.Resource.IconGroupEntry.replaceIconsForResource(res.entries, 1, 1033, iconDataList)
  }

  // 2. Update VS_VERSIONINFO fixed info + strings
  const viList = ResEdit.Resource.VersionInfo.fromEntries(res.entries)
  const vi = viList.length > 0 ? viList[0] : ResEdit.Resource.VersionInfo.createEmpty()
  const existingLangs = vi.getAllLanguagesForStringValues()
  const targetLang =
    existingLangs.length > 0 ? existingLangs[0] : { lang: 1033, codepage: 1200 }

  const [major, minor, patch, build] = parseVersionTuple(meta.version)
  vi.setFileVersion(major, minor, patch, build, targetLang.lang)
  vi.setProductVersion(major, minor, patch, build, targetLang.lang)

  const versionStrings = {
    ProductName: meta.productName,
    FileDescription: 'OmniConvert 全能格式转换器',
    CompanyName: 'OmniConvert',
    OriginalFilename: `${meta.productFilename}.exe`,
    InternalName: meta.productName,
    LegalCopyright: 'Copyright © OmniConvert',
    FileVersion: meta.version,
    ProductVersion: meta.version
  }

  const langsToUpdate = existingLangs.length > 0 ? existingLangs : [targetLang]
  for (const langEntry of langsToUpdate) {
    vi.setStringValues(langEntry, versionStrings)
  }
  vi.outputToResourceEntries(res.entries)

  // 3. Emit updated PE executable via temp file + atomic rename
  res.outputResource(exe)
  const newBinary = Buffer.from(exe.generate())
  const tmpPath = `${exePath}.tmp`
  fs.writeFileSync(tmpPath, newBinary)
  fs.renameSync(tmpPath, exePath)
}

/**
 * Electron-builder afterPack hook:
 * 1. Strips any non-target ffprobe-static binaries from app.asar.unpacked (defense-in-depth).
 * 2. Stamps custom icon and Windows PE VersionInfo onto OmniConvert.exe.
 *
 * @param {import('electron-builder').AfterPackContext} context
 */
module.exports = async function afterPack(context) {
  const { electronPlatformName, appOutDir, packager } = context
  const projectDir = packager.projectDir
  const productFilename = packager.appInfo.productFilename || 'OmniConvert'
  const productName = packager.appInfo.productName || 'OmniConvert'
  const version = packager.appInfo.version || '1.0.0'

  // 1. Prune non-target ffprobe-static binaries in app.asar.unpacked if any slipped through
  const ffprobeBinDir = path.join(
    appOutDir,
    'resources',
    'app.asar.unpacked',
    'node_modules',
    'ffprobe-static',
    'bin'
  )
  if (fs.existsSync(ffprobeBinDir)) {
    const pruneTargets = [
      path.join(ffprobeBinDir, 'darwin'),
      path.join(ffprobeBinDir, 'linux'),
      path.join(ffprobeBinDir, 'win32', 'ia32')
    ]
    for (const dir of pruneTargets) {
      if (fs.existsSync(dir)) {
        fs.rmSync(dir, { recursive: true, force: true })
        console.log(`[afterPack] Pruned unused ffprobe-static dir: ${path.relative(appOutDir, dir)}`)
      }
    }
  }

  // 2. Stamp Windows executable icon & PE VersionInfo metadata
  if (electronPlatformName !== 'win32') {
    return
  }

  const exePath = path.join(appOutDir, `${productFilename}.exe`)
  const iconPath = path.resolve(projectDir, 'build', 'icon.ico')

  if (!fs.existsSync(exePath)) {
    throw new Error(`[afterPack] Packaged executable not found: ${exePath}`)
  }
  if (!fs.existsSync(iconPath)) {
    throw new Error(`[afterPack] Application icon not found: ${iconPath}`)
  }

  stampWindowsExecutable(exePath, iconPath, { productName, productFilename, version })

  console.log(
    `[afterPack] Stamped icon & PE metadata (${productName} ${version}) onto ${path.basename(exePath)}`
  )
}
