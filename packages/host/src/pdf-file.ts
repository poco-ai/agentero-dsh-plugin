import { lstat, readdir, readFile, realpath } from 'node:fs/promises'
import * as path from 'node:path'
import { locateVaultPath, within } from './notes-files.js'

export type PdfReadResult =
  | { status: 200, bytes: Buffer }
  | { status: 400 | 404, error: string }

export type PdfPathResult =
  | { status: 200, realPath: string, relativePath: string }
  | { status: 400 | 404, error: string }

export interface PdfVariantItem {
  id: string
  kind: 'translated' | 'bilingual'
  lang?: string
  /** Vault-relative path to the variant PDF. */
  path: string
  filename: string
}

export type PdfVariantsResult =
  | { status: 200, paperPath: string, mainPdf: string | null, variants: PdfVariantItem[] }
  | { status: 400 | 404, error: string }

function ioCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined
  return typeof error.code === 'string' ? error.code : undefined
}

const SIDECAR_SUFFIX_RE = /\.(translated|bilingual|zh(?:-cn|-tw|-hans|-hant)?|en)\.?pdf$/i

export function isTranslatedSidecarFilename(filename: string): boolean {
  return SIDECAR_SUFFIX_RE.test(filename)
}

function classifyVariantFilename(filename: string): { id: string, kind: 'translated' | 'bilingual', lang?: string } {
  const stem = filename.replace(/\.pdf$/i, '')
  const lower = stem.toLowerCase()
  const kind: 'translated' | 'bilingual' = lower.includes('bilingual') || lower.includes('dual')
    ? 'bilingual'
    : 'translated'
  const langMatch = /(?:^|[._-])(zh(?:-cn|-tw|-hans|-hant)?|en|ja|ko|de|fr|es|ru)$/i.exec(stem)
  let lang: string | undefined
  if (langMatch?.[1] !== undefined) {
    const raw = langMatch[1].toLowerCase()
    lang = raw === 'zh' || raw === 'zh-cn' || raw === 'zh-hans' ? 'zh-CN'
      : raw === 'zh-tw' || raw === 'zh-hant' ? 'zh-TW'
        : raw
  }
  const suffixMatch = /\.(translated|bilingual|zh(?:-cn|-tw|-hans|-hant)?|en)$/i.exec(stem)
  const id = suffixMatch?.[1] !== undefined
    ? (lang ?? suffixMatch[1].toLowerCase())
    : stem
  return { id, kind, ...(lang !== undefined ? { lang } : {}) }
}

async function readRegularFile(realPath: string): Promise<PdfReadResult> {
  const stat = await lstat(realPath)
  if (!stat.isFile()) return { status: 400, error: 'invalid path' }
  return { status: 200, bytes: await readFile(realPath) }
}

export function pickMainPdfFilename(dirBasename: string, pdfNames: readonly string[]): string | undefined {
  if (pdfNames.length === 0) return undefined
  const sorted = [...pdfNames].sort((left, right) => left.localeCompare(right))
  const preferred = `${dirBasename}.pdf`
  const exact = sorted.find((item) => item === preferred)
  if (exact !== undefined) return exact
  const nonSidecar = sorted.find((item) => !isTranslatedSidecarFilename(item))
  return nonSidecar ?? sorted[0]
}

async function resolvePaperDirFromRef(vault: string, rawRef: string): Promise<
  | { status: 200, root: string, paperRel: string, paperReal: string }
  | { status: 400 | 404, error: string }
> {
  const located = await locateVaultPath(vault, rawRef)
  if (!located.ok) return { status: located.status, error: located.error }
  const { root, lexical } = located.location
  let real: string
  try {
    real = await realpath(lexical)
  } catch (error) {
    const code = ioCode(error)
    if (code === 'ENOENT') return { status: 404, error: 'not found' }
    if (code === 'ELOOP' || code === 'ENOTDIR') return { status: 400, error: 'invalid path' }
    throw error
  }
  if (!within(root, real, false)) return { status: 400, error: 'invalid path' }
  const stat = await lstat(real)
  let dirReal = stat.isDirectory() ? real : stat.isFile() ? path.dirname(real) : undefined
  if (dirReal === undefined || !within(root, dirReal, false)) {
    return { status: 400, error: 'invalid path' }
  }
  let rel = path.relative(root, dirReal).split(path.sep).join('/')
  // If `ref` pointed inside `<paper>/translations/translated.pdf`, step up to `<paper>`.
  if (rel.endsWith('/translations') && rel.startsWith('papers/')) {
    dirReal = path.dirname(dirReal)
    rel = path.relative(root, dirReal).split(path.sep).join('/')
  }
  return { status: 200, root, paperRel: rel, paperReal: dirReal }
}

/**
 * List the main PDF and any pre-translated PDF sidecars inside a paper folder
 * (`papers/<id>/translations/*.pdf` and `papers/<id>/*.{zh,translated,bilingual}.pdf`).
 */
export async function listVaultPdfVariants(vault: string, rawRef: string): Promise<PdfVariantsResult> {
  const resolved = await resolvePaperDirFromRef(vault, rawRef)
  if (resolved.status !== 200) return resolved
  const { root, paperRel, paperReal } = resolved

  const entries = await readdir(paperReal, { withFileTypes: true }).catch(() => [])
  const directPdfs = entries
    .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.pdf'))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b))
  const mainName = pickMainPdfFilename(path.posix.basename(paperRel), directPdfs)
  const mainPdf = mainName !== undefined ? `${paperRel}/${mainName}` : null

  const variants: PdfVariantItem[] = []
  const usedIds = new Set<string>()
  const pushVariant = (relPath: string, filename: string): void => {
    const info = classifyVariantFilename(filename)
    let id = info.id
    let suffix = 2
    while (usedIds.has(id)) {
      id = `${info.id}-${suffix}`
      suffix += 1
    }
    usedIds.add(id)
    variants.push({
      id,
      kind: info.kind,
      ...(info.lang !== undefined ? { lang: info.lang } : {}),
      path: relPath,
      filename,
    })
  }

  // 1. Motif's canonical `<paper>/translations/*.pdf` folder.
  const translationsLexical = path.join(paperReal, 'translations')
  try {
    const translationsReal = await realpath(translationsLexical)
    const trStat = await lstat(translationsReal)
    if (trStat.isDirectory() && within(root, translationsReal, false) && within(paperReal, translationsReal, false)) {
      const trEntries = await readdir(translationsReal, { withFileTypes: true })
      const trPdfs = trEntries
        .filter((entry) => entry.isFile() && !entry.isSymbolicLink() && entry.name.toLowerCase().endsWith('.pdf'))
        .map((entry) => entry.name)
        .sort((a, b) => a.localeCompare(b))
      for (const name of trPdfs) {
        pushVariant(`${paperRel}/translations/${name}`, name)
      }
    }
  } catch {
    // No `translations/` directory is normal.
  }

  // 2. Direct-child translated sidecars (`*.zh.pdf`, `*.translated.pdf`, `*.bilingual.pdf`).
  for (const name of directPdfs) {
    if (name === mainName) continue
    if (isTranslatedSidecarFilename(name)) {
      pushVariant(`${paperRel}/${name}`, name)
    }
  }

  return {
    status: 200,
    paperPath: paperRel,
    mainPdf,
    variants,
  }
}

/**
 * Resolve one PDF on disk.
 * - If `variant` is provided (and not `'main'` / `'original'`), resolves that translated variant.
 * - Otherwise, a `ref` ending in `.pdf` is that file, and any other `ref` is a paper directory
 *   preferring `<dirname>.pdf`, then non-sidecar `.pdf`, else the first `.pdf` in locale order.
 */
export async function locateVaultPdf(
  vault: string,
  rawRef: string,
  variant?: string | null,
): Promise<PdfPathResult> {
  const trimmedVariant = variant?.trim() ?? ''
  if (trimmedVariant !== '' && trimmedVariant !== 'main' && trimmedVariant !== 'original') {
    const listed = await listVaultPdfVariants(vault, rawRef)
    if (listed.status !== 200) return listed
    const found = listed.variants.find(
      (item) => item.id === trimmedVariant || item.filename === trimmedVariant || item.path === trimmedVariant,
    )
    if (found === undefined) return { status: 404, error: 'not found' }
    return locateVaultPdf(vault, found.path)
  }

  const located = await locateVaultPath(vault, rawRef)
  if (!located.ok) return { status: located.status, error: located.error }
  const { root, relative, lexical } = located.location

  if (relative.toLowerCase().endsWith('.pdf')) {
    let real: string
    try {
      real = await realpath(lexical)
    } catch (error) {
      const code = ioCode(error)
      if (code === 'ENOENT') return { status: 404, error: 'not found' }
      if (code === 'ELOOP' || code === 'ENOTDIR') return { status: 400, error: 'invalid path' }
      throw error
    }
    if (!within(root, real, false)) {
      return { status: 400, error: 'invalid path' }
    }
    const rel = path.relative(root, real).split(path.sep).join('/')
    return { status: 200, realPath: real, relativePath: rel }
  }

  let dirReal: string
  try {
    dirReal = await realpath(lexical)
  } catch (error) {
    const code = ioCode(error)
    if (code === 'ENOENT') return { status: 404, error: 'not found' }
    if (code === 'ELOOP' || code === 'ENOTDIR') return { status: 400, error: 'invalid path' }
    throw error
  }
  if (!within(root, dirReal, false)) {
    return { status: 400, error: 'invalid path' }
  }
  const dirStat = await lstat(dirReal)
  if (!dirStat.isDirectory()) return { status: 400, error: 'invalid path' }

  const entries = await readdir(dirReal, { withFileTypes: true })
  const pdfs = entries
    .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.pdf'))
    .map((entry) => entry.name)
    .sort((left, right) => left.localeCompare(right))
  const name = pickMainPdfFilename(path.posix.basename(relative), pdfs)
  if (name === undefined) return { status: 404, error: 'not found' }
  const realPath = path.join(dirReal, name)
  const rel = path.relative(root, realPath).split(path.sep).join('/')
  return { status: 200, realPath, relativePath: rel }
}

/** Read one PDF. A `ref` ending in `.pdf` is that file; any other ref is a paper directory. */
export async function readVaultPdf(
  vault: string,
  rawRef: string,
  variant?: string | null,
): Promise<PdfReadResult> {
  const located = await locateVaultPdf(vault, rawRef, variant)
  if (located.status !== 200) return located
  return readRegularFile(located.realPath)
}
