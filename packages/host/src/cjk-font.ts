import { execFile } from 'node:child_process'
import { readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import * as path from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const FONTCONFIG_TIMEOUT_MS = 1_500

function isStandaloneSfnt(buf: Uint8Array): boolean {
  if (buf.byteLength < 12) return false
  const b0 = buf[0]
  const b1 = buf[1]
  const b2 = buf[2]
  const b3 = buf[3]
  if (b0 === 0x00 && b1 === 0x01 && b2 === 0x00 && b3 === 0x00) return true
  const tag = String.fromCharCode(b0!, b1!, b2!, b3!)
  return tag === 'OTTO' || tag === 'true' || tag === 'typ1'
}

function isTtcHeader(buf: Uint8Array): boolean {
  return buf.byteLength >= 16
    && buf[0] === 0x74 // 't'
    && buf[1] === 0x74 // 't'
    && buf[2] === 0x63 // 'c'
    && buf[3] === 0x66 // 'f'
}

/**
 * Unpack one SFNT face (`faceIndex`, default `0`) from a TrueType Collection (`ttcf` `.ttc`/`.otc`)
 * into a standalone `.ttf`/`.otf` `Buffer` embeddable by `pdf-lib` and `@pdf-lib/fontkit`.
 * If `input` is already a standalone `.ttf`/`.otf` SFNT buffer, returns it unchanged.
 */
export function ttcToTtf(input: Buffer | Uint8Array, faceIndex = 0): Buffer {
  const src = Buffer.isBuffer(input) ? input : Buffer.from(input.buffer, input.byteOffset, input.byteLength)
  if (isStandaloneSfnt(src)) return src
  if (!isTtcHeader(src)) {
    throw new Error('Invalid TrueType Collection header (expected ttcf)')
  }
  const numFonts = src.readUInt32BE(8)
  if (!Number.isInteger(faceIndex) || faceIndex < 0 || faceIndex >= numFonts) {
    throw new Error(`TTC face index ${faceIndex} out of range (numFonts=${numFonts})`)
  }
  if (12 + numFonts * 4 > src.length) {
    throw new Error('Truncated TTC offset table')
  }
  const faceOffset = src.readUInt32BE(12 + faceIndex * 4)
  if (faceOffset + 12 > src.length) {
    throw new Error('Truncated TTC face header')
  }
  const numTables = src.readUInt16BE(faceOffset + 4)
  const dirEnd = faceOffset + 12 + numTables * 16
  if (numTables === 0 || dirEnd > src.length) {
    throw new Error('Invalid TTC face table directory')
  }

  interface TableEntry {
    tag: string
    recOffset: number
    checkSum: number
    srcOffset: number
    length: number
    paddedLength: number
  }

  const tables: TableEntry[] = []
  let dataBytes = 0
  for (let i = 0; i < numTables; i += 1) {
    const recOffset = faceOffset + 12 + i * 16
    const tag = src.toString('ascii', recOffset, recOffset + 4)
    const checkSum = src.readUInt32BE(recOffset + 4)
    const srcOffset = src.readUInt32BE(recOffset + 8)
    const length = src.readUInt32BE(recOffset + 12)
    if (srcOffset + length > src.length) {
      throw new Error(`TTC table '${tag}' exceeds buffer bounds`)
    }
    const paddedLength = (length + 3) & ~3
    tables.push({ tag, recOffset, checkSum, srcOffset, length, paddedLength })
    dataBytes += paddedLength
  }

  const headerAndDirBytes = 12 + numTables * 16
  const out = Buffer.alloc(headerAndDirBytes + dataBytes)
  src.copy(out, 0, faceOffset, faceOffset + 12)

  let dstOffset = headerAndDirBytes
  let headDstOffset = -1
  let headLength = 0
  for (let i = 0; i < numTables; i += 1) {
    const entry = tables[i]!
    const outRec = 12 + i * 16
    src.copy(out, outRec, entry.recOffset, entry.recOffset + 4) // tag
    out.writeUInt32BE(entry.checkSum, outRec + 4)
    out.writeUInt32BE(dstOffset, outRec + 8)
    out.writeUInt32BE(entry.length, outRec + 12)
    if (entry.length > 0) {
      src.copy(out, dstOffset, entry.srcOffset, entry.srcOffset + entry.length)
    }
    if (entry.tag === 'head') {
      headDstOffset = dstOffset
      headLength = entry.length
    }
    dstOffset += entry.paddedLength
  }

  // Recompute `head.checkSumAdjustment` so strict SFNT parsers validate whole-font checksum.
  if (headDstOffset >= 0 && headLength >= 12) {
    out.writeUInt32BE(0, headDstOffset + 8)
    let sum = 0
    for (let pos = 0; pos < out.length; pos += 4) {
      sum = (sum + out.readUInt32BE(pos)) >>> 0
    }
    const adjustment = (0xb1b0afba - sum) >>> 0
    out.writeUInt32BE(adjustment, headDstOffset + 8)
  }

  return out
}

const USER_LINUX_FONT_FILENAMES = [
  'NotoSansCJKsc-Regular.otf',
  'NotoSansSC-Regular.otf',
  'NotoSansSC-Regular.ttf',
  'SourceHanSansSC-Regular.otf',
  'SourceHanSansCN-Regular.otf',
  'NotoSansCJK-Regular.otf',
  'NotoSansCJK-Regular.ttc',
  'wqy-microhei.ttc',
  'wqy-zenhei.ttc',
] as const

const USER_LINUX_FONT_SUBDIRS = ['', 'noto-cjk', 'noto', 'adobe-source-han-sans'] as const

function dedupeStrings(items: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of items) {
    const item = raw.trim()
    if (item === '' || seen.has(item)) continue
    seen.add(item)
    out.push(item)
  }
  return out
}

export function defaultCjkFontCandidates(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): string[] {
  if (platform === 'darwin') {
    return [
      '/System/Library/Fonts/Supplemental/Arial Unicode.ttf',
      '/Library/Fonts/Arial Unicode.ttf',
      '/System/Library/Fonts/Supplemental/Songti.ttc',
      '/System/Library/Fonts/STHeiti Light.ttc',
      '/System/Library/Fonts/STHeiti Medium.ttc',
      '/System/Library/Fonts/PingFang.ttc',
      '/System/Library/Fonts/Hiragino Sans GB.ttc',
    ]
  }
  if (platform === 'win32') {
    const windir = env.WINDIR || env.SystemRoot || 'C:\\Windows'
    const fonts = path.join(windir, 'Fonts')
    return [
      path.join(fonts, 'msyh.ttf'),
      path.join(fonts, 'simhei.ttf'),
      path.join(fonts, 'arialuni.ttf'),
      path.join(fonts, 'NotoSansSC-Regular.otf'),
      path.join(fonts, 'msyh.ttc'),
      path.join(fonts, 'simsun.ttc'),
    ]
  }

  const userDirs: string[] = []
  const xdgDataHome = env.XDG_DATA_HOME?.trim()
  if (xdgDataHome) userDirs.push(path.posix.join(xdgDataHome, 'fonts'))
  if (home.trim() !== '') {
    userDirs.push(path.posix.join(home, '.local', 'share', 'fonts'))
    userDirs.push(path.posix.join(home, '.fonts'))
  }
  const userCandidates: string[] = []
  for (const dir of dedupeStrings(userDirs)) {
    for (const sub of USER_LINUX_FONT_SUBDIRS) {
      for (const file of USER_LINUX_FONT_FILENAMES) {
        userCandidates.push(sub === '' ? path.posix.join(dir, file) : path.posix.join(dir, sub, file))
      }
    }
  }

  return dedupeStrings([
    ...userCandidates,
    // Debian / Ubuntu
    '/usr/share/fonts/opentype/noto/NotoSansCJKsc-Regular.otf',
    '/usr/share/fonts/truetype/noto/NotoSansSC-Regular.otf',
    '/usr/share/fonts/truetype/noto/NotoSansSC-Regular.ttf',
    '/usr/share/fonts/opentype/noto/NotoSansSC-Regular.otf',
    '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.otf',
    '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc',
    '/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc',
    '/usr/share/fonts/truetype/wqy/wqy-microhei.ttc',
    '/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc',
    '/usr/share/fonts/truetype/arphic/uming.ttc',
    '/usr/share/fonts/truetype/arphic/ukai.ttc',
    // Arch Linux
    '/usr/share/fonts/noto-cjk/NotoSansCJKsc-Regular.otf',
    '/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc',
    '/usr/share/fonts/noto-cjk/NotoSerifCJK-Regular.ttc',
    '/usr/share/fonts/adobe-source-han-sans/SourceHanSansCN-Regular.otf',
    '/usr/share/fonts/adobe-source-han-sans/SourceHanSansSC-Regular.otf',
    '/usr/share/fonts/wenquanyi/wqy-microhei/wqy-microhei.ttc',
    '/usr/share/fonts/wenquanyi/wqy-zenhei/wqy-zenhei.ttc',
    // Fedora / RHEL / CentOS
    '/usr/share/fonts/google-noto-cjk/NotoSansCJKsc-Regular.otf',
    '/usr/share/fonts/google-noto-cjk/NotoSansCJK-Regular.ttc',
    '/usr/share/fonts/google-noto-cjk-fonts/NotoSansCJKsc-Regular.otf',
    '/usr/share/fonts/google-noto-cjk-fonts/NotoSansCJK-Regular.ttc',
    '/usr/share/fonts/google-noto-sans-cjk-fonts/NotoSansCJKsc-Regular.otf',
    '/usr/share/fonts/google-noto-sans-cjk-fonts/NotoSansCJK-Regular.ttc',
    '/usr/share/fonts/google-noto-sans-cjk-ttc-fonts/NotoSansCJK-Regular.ttc',
    '/usr/share/fonts/google-noto-sans-cjk-vf-fonts/NotoSansCJK-VF.otf.ttc',
    '/usr/share/fonts/google-noto-sans-cjk-vf-fonts/NotoSansCJK-VF.ttf.ttc',
    '/usr/share/fonts/wqy-microhei/wqy-microhei.ttc',
    '/usr/share/fonts/wqy-zenhei/wqy-zenhei.ttc',
    // openSUSE
    '/usr/share/fonts/opentype/NotoSansCJKsc-Regular.otf',
    '/usr/share/fonts/opentype/SourceHanSansCN-Regular.otf',
    '/usr/share/fonts/opentype/SourceHanSansSC-Regular.otf',
    '/usr/share/fonts/truetype/NotoSansCJKsc-Regular.otf',
    '/usr/share/fonts/truetype/NotoSansSC-Regular.otf',
    '/usr/share/fonts/truetype/NotoSansSC-Regular.ttf',
    '/usr/share/fonts/truetype/NotoSansCJK-Regular.ttc',
    '/usr/share/fonts/truetype/wqy-microhei.ttc',
    '/usr/share/fonts/truetype/wqy-zenhei.ttc',
  ])
}

export type FontconfigRunner = (
  command: 'fc-match' | 'fc-list',
  args: readonly string[],
) => Promise<string | null>

async function defaultFontconfigRunner(
  command: 'fc-match' | 'fc-list',
  args: readonly string[],
): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync(command, [...args], {
      timeout: FONTCONFIG_TIMEOUT_MS,
      maxBuffer: 512 * 1024,
      encoding: 'utf8',
      windowsHide: true,
    })
    return typeof stdout === 'string' ? stdout : ''
  } catch (error) {
    const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
    if (code === 'ENOENT') return null
    return ''
  }
}

function fontExtensionRank(filePath: string): number {
  const ext = path.extname(filePath).toLowerCase()
  if (ext === '.ttf' || ext === '.otf') return 0
  if (ext === '.ttc' || ext === '.otc') return 1
  return 2
}

function cjkFamilyPreferenceScore(filePath: string, family: string, style: string): number {
  const haystack = `${family} ${path.basename(filePath)}`.toLowerCase()
  const styleLower = style.toLowerCase()
  let score = 50
  if (haystack.includes('noto sans cjk sc') || haystack.includes('notosanscjksc') || haystack.includes('noto sans sc') || haystack.includes('notosanssc')) {
    score = 0
  } else if (haystack.includes('source han sans') || haystack.includes('sourcehansans')) {
    score = 5
  } else if (haystack.includes('noto sans cjk') || haystack.includes('notosanscjk')) {
    score = 10
  } else if (haystack.includes('wenquanyi') || haystack.includes('wqy')) {
    score = 15
  } else if (haystack.includes('sans') || haystack.includes('hei') || haystack.includes('gothic')) {
    score = 25
  } else if (haystack.includes('serif') || haystack.includes('song') || haystack.includes('ming') || haystack.includes('kai')) {
    score = 40
  }
  if (styleLower !== '' && !styleLower.includes('regular') && !styleLower.includes('normal') && !styleLower.includes('medium')) {
    score += 4
  }
  return score
}

function supportsChineseLang(langField: string): boolean {
  const trimmed = langField.trim().toLowerCase()
  if (trimmed === '') return false
  return trimmed.split('|').some((token) => {
    const lang = token.trim()
    return lang === 'zh' || lang.startsWith('zh-')
  })
}

const LINUX_FC_MATCH_QUERIES = [
  'Noto Sans CJK SC:style=Regular:lang=zh',
  'Noto Sans SC:style=Regular:lang=zh',
  'Source Han Sans SC:style=Regular:lang=zh',
  'Source Han Sans CN:style=Regular:lang=zh',
  'WenQuanYi Micro Hei:lang=zh',
  'WenQuanYi Zen Hei:lang=zh',
  ':lang=zh-cn:family=sans-serif',
  ':lang=zh:family=sans-serif',
] as const

export async function discoverLinuxFontconfigCandidates(
  runner: FontconfigRunner = defaultFontconfigRunner,
): Promise<string[]> {
  const scored = new Map<string, { extRank: number, familyScore: number, order: number }>()
  let order = 0

  const record = (rawFile: string, family: string, style: string, bonus = 0): void => {
    const file = rawFile.trim()
    if (file === '') return
    const extRank = fontExtensionRank(file)
    if (extRank > 1) return
    const familyScore = cjkFamilyPreferenceScore(file, family, style) + bonus
    const prev = scored.get(file)
    if (prev === undefined || familyScore < prev.familyScore) {
      scored.set(file, { extRank, familyScore, order: prev?.order ?? order++ })
    }
  }

  const runCommand = async (
    cmd: 'fc-match' | 'fc-list',
    args: readonly string[],
  ): Promise<string | null> => {
    try {
      return await runner(cmd, args)
    } catch (error) {
      const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
      if (code === 'ENOENT') return null
      return ''
    }
  }

  // Query `fc-list :lang=zh` first (single subprocess; filters to Chinese-capable fonts natively).
  const listOut = await runCommand('fc-list', ['-f', '%{file}\t%{family}\t%{style}\t%{lang}\n', ':lang=zh'])
  if (listOut === null) {
    // Fontconfig binaries are unavailable (`ENOENT`); skip spawning further subprocesses.
    return []
  }
  for (const line of listOut.split(/\r?\n/)) {
    if (line.trim() === '') continue
    const parts = line.split('\t')
    const [file = '', family = '', style = '', lang] = parts
    if (lang !== undefined && lang.trim() !== '' && !supportsChineseLang(lang)) continue
    if (file) record(file, family, style, 2)
  }

  for (const pattern of LINUX_FC_MATCH_QUERIES) {
    const out = await runCommand('fc-match', ['-f', '%{file}\t%{family}\t%{style}\t%{lang}\n', pattern])
    if (out === null) break
    for (const line of out.split(/\r?\n/)) {
      if (line.trim() === '') continue
      const [file = '', family = '', style = '', lang = ''] = line.split('\t')
      // Reject non-CJK fallbacks (e.g., DejaVuSans.ttf with `lang=en`) that fc-match returns when a family is missing.
      if (!supportsChineseLang(lang)) continue
      if (file) record(file, family, style, 0)
    }
  }

  return [...scored.entries()]
    .sort(([, a], [, b]) => a.extRank - b.extRank || a.familyScore - b.familyScore || a.order - b.order)
    .map(([file]) => file)
}

let cachedSystemFont: Promise<{ path: string, bytes: Buffer } | null> | undefined

async function resolveFromCandidates(candidates: readonly string[]): Promise<{ path: string, bytes: Buffer } | null> {
  const ordered = dedupeStrings(candidates).sort((a, b) => fontExtensionRank(a) - fontExtensionRank(b))

  for (const candidate of ordered) {
    try {
      const st = await stat(candidate)
      if (!st.isFile() || st.size < 1024) continue
      const raw = await readFile(candidate)
      if (isStandaloneSfnt(raw)) {
        return { path: candidate, bytes: raw }
      }
      if (isTtcHeader(raw)) {
        const unpacked = ttcToTtf(raw, 0)
        if (isStandaloneSfnt(unpacked)) {
          return { path: candidate, bytes: unpacked }
        }
      }
    } catch {
      // Try next candidate.
    }
  }
  return null
}

export async function resolveSystemCjkFont(options: {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  homeDir?: string
  staticCandidates?: readonly string[]
  fontconfigRunner?: FontconfigRunner
} = {}): Promise<{ path: string, bytes: Buffer } | null> {
  const platform = options.platform ?? process.platform
  const staticCandidates = options.staticCandidates
    ?? defaultCjkFontCandidates(platform, options.env ?? process.env, options.homeDir ?? homedir())

  if (platform !== 'linux') {
    return resolveFromCandidates(staticCandidates)
  }

  // Prefer standalone `.ttf`/`.otf` static candidates without spawning fontconfig.
  const standaloneStatic = staticCandidates.filter(p => fontExtensionRank(p) === 0)
  const directStandalone = await resolveFromCandidates(standaloneStatic)
  if (directStandalone !== null) return directStandalone

  const fcCandidates = await discoverLinuxFontconfigCandidates(options.fontconfigRunner)
  return resolveFromCandidates([...fcCandidates, ...staticCandidates])
}

/**
 * Locate and load a valid system CJK `.ttf`/`.otf` font (unpacking `.ttc` face 0 when needed).
 * Default system lookup is cached in memory across requests.
 */
export function loadSystemCjkFont(
  explicitCandidates?: readonly string[],
): Promise<{ path: string, bytes: Buffer } | null> {
  if (explicitCandidates !== undefined) {
    return resolveFromCandidates(explicitCandidates)
  }
  if (cachedSystemFont === undefined) {
    const pending = resolveSystemCjkFont()
      .then((result) => {
        if (result === null && cachedSystemFont === pending) {
          cachedSystemFont = undefined
        }
        return result
      })
      .catch(() => {
        if (cachedSystemFont === pending) cachedSystemFont = undefined
        return null
      })
    cachedSystemFont = pending
  }
  return cachedSystemFont
}
