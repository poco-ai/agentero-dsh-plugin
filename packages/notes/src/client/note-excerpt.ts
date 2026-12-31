/** Keep quoted PDF text literal. Escaping both brackets as Markdown would create a TeX delimiter. */
function literalQuote(quote: string): string {
  const text = quote.trim().replace(/\s+/g, ' ')
  if (/\[\[|\]\(|==|\\|`|^\[!|^\d+[.)] /.test(text)) {
    const fence = '`'.repeat(1 + Math.max(0, ...Array.from(text.matchAll(/`+/g), match => match[0].length)))
    return `${fence} ${text} ${fence}`
  }
  return text.replace(/[*_{}#+!|>$~<&\-]/g, '\\$&')
}

export function excerptMarkdown(quote: string, paper: string, page: number, label: string): string {
  const path = paper.replace(/[\\[\]|]/g, '\\$&')
  return `> ${literalQuote(quote)}\n\n[[${path}#page=${page}|${label}]]\n`
}
