import type { AssistantCitationType } from './citation-types'

type Citation<T extends AssistantCitationType> = { type: T; id: string }

/**
 * Support models can miscopy a long article ID. Give each retrieved article
 * one short name for this attempt, even across searches. Only resolve exact
 * names we issued. The caller still checks every ID against the source ledger.
 */
export class ArticleReferences {
  private readonly ids: string[] = []

  add(id: string): string {
    const index = this.ids.indexOf(id)
    return 'A' + (index < 0 ? this.ids.push(id) : index + 1)
  }

  resolve<T extends AssistantCitationType>(citations: Citation<T>[]): Citation<T>[] {
    if (!this.ids.length) return citations
    return citations.map((citation) => {
      if (citation.type !== 'article' || !/^A[1-9]\d*$/.test(citation.id)) return citation
      const id = this.ids[Number(citation.id.slice(1)) - 1]
      return id ? { ...citation, id } : citation
    })
  }
}
