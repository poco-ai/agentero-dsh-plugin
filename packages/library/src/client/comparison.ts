import type { LibraryT, PaperRow } from './papers'

export interface ComparisonField {
  label: string
  values: string[]
}

/** Compare what is actually in the vault, without inferring missing metadata. */
export function comparisonFields(papers: PaperRow[], t: LibraryT): ComparisonField[] {
  const field = (label: string, select: (paper: PaperRow) => string) => ({ label, values: papers.map(select) })
  return [
    field(t('colAuthors'), p => p.authors),
    field(t('colYear'), p => p.year),
    field(t('colVenue'), p => p.venue),
    field(t('colTags'), p => p.tags.map(tag => tag.name).join(' · ')),
    field(t('fieldDoi'), p => p.doi),
    field(t('fieldArxiv'), p => p.arxivId),
    field(t('fieldAbstract'), p => p.abstract),
  ].filter(row => row.values.some(Boolean))
}

export function comparisonMarkdown(papers: PaperRow[], t: LibraryT): string {
  // Only escape the opening bracket. A paired backslash-bracket is a TeX delimiter in the editor.
  const escape = (value: string) => value.replace(/\s+/g, ' ').replace(/[\\|`*_\[<>$]/g, '\\$&')
  const row = (values: string[]) => '| ' + values.join(' | ') + ' |'
  const titles = papers.map(p => {
    const label = escape(p.title || p.openId)
    return /[\[\]|\r\n]/.test(p.openId) ? label : `[[${p.openId}\\|${label}]]`
  })
  return [
    row([t('colTitle'), ...titles]),
    row(Array(papers.length + 1).fill('---')),
    ...comparisonFields(papers, t).map(field => row([field.label, ...field.values.map(value => escape(value || '') || '—')])),
  ].join('\n')
}
