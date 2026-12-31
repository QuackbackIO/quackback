const wrap = 'word-break:break-word;overflow-wrap:anywhere;'
const styles = {
  img: 'display:block;max-width:100%;height:auto;border-radius:8px;',
  pre: `white-space:pre-wrap;${wrap}`,
  code: wrap,
  table: `width:100%;table-layout:fixed;border-collapse:collapse;${wrap}`,
}

/**
 * Mail has no app stylesheet. Only style the serialized body, leaving the
 * layout tables and brand images alone. The serializer escapes attribute
 * values, so a literal > always ends the opening tag.
 */
export function emailBodyHtml(html: string): string {
  return html.replace(/<(img|pre|code|table)\b[^>]*>/g, (tag, name: keyof typeof styles) => {
    if (tag.includes(' style="')) {
      // Preformatted email text already has pre-wrap. Keep any image width.
      const extra = name === 'pre' ? wrap : styles[name]
      return tag.replace(' style="', ` style="${extra}`)
    }
    return tag.replace(`<${name}`, `<${name} style="${styles[name]}"`)
  })
}
