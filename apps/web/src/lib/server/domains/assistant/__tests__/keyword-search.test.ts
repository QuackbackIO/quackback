import { describe, it, expect } from 'vitest'
import { sql } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { KEYWORD_MAX_TERMS, keywordMatchArms, keywordSearch, keywordTerms } from '../keyword-search'
import { keywordSearchTerms } from '@/lib/shared/keyword-terms'

describe('keywordTerms', () => {
  it('splits a question into its lowercased words, without common or short ones', () => {
    expect(keywordTerms('How do I reset my Router password?')).toEqual([
      'reset',
      'router',
      'password',
    ])
  })

  it('splits on every character that is not a letter or digit', () => {
    expect(keywordTerms(`router&power|reset!:'"()<->*%_\\lamp`)).toEqual([
      'router',
      'power',
      'reset',
      'lamp',
    ])
  })

  it('deduplicates words', () => {
    expect(keywordTerms('Router router ROUTER lamp')).toEqual(['router', 'lamp'])
  })

  it('keeps letters from any script, and two-letter words outside ASCII', () => {
    expect(keywordTerms('Wie setze ich das Passwort zurück?')).toEqual([
      'setze',
      'passwort',
      'zurück',
    ])
    expect(keywordTerms('비번 변경')).toEqual(['비번', '변경'])
  })

  it('keeps a word with combining marks whole, and composes decomposed accents', () => {
    expect(keywordTerms('पासवर्ड रीसेट')).toEqual(['पासवर्ड', 'रीसेट'])
    expect(keywordTerms('café menu')).toEqual(['café', 'menu'])
  })

  it('keeps English words that are common words in another language', () => {
    expect(keywordTerms('delete a comment, pour die van mit')).toEqual([
      'delete',
      'comment',
      'pour',
      'die',
      'van',
      'mit',
    ])
  })

  it('keeps the common words when they are all the question has', () => {
    expect(keywordTerms('is it on')).toEqual(['is', 'it', 'on'])
  })

  it('has no words for a question of only punctuation', () => {
    expect(keywordTerms(`%_&|!:'"()`)).toEqual([])
    expect(keywordSearch(`%_&|!:'"()`)).toBeNull()
  })

  it('caps the number of words searched', () => {
    const words = Array.from({ length: 30 }, (_, i) => `word${i}`)
    expect(keywordTerms(words.join(' '))).toEqual(words.slice(0, KEYWORD_MAX_TERMS))
  })
})

describe('keywordTerms for languages written without spaces', () => {
  it('splits a Chinese question into its words, without function words', () => {
    expect(keywordTerms('如何申请退款？')).toEqual(['申请', '退款'])
  })

  it('splits a Japanese question into its words, without particles', () => {
    expect(keywordTerms('パスワードをリセットする方法')).toEqual(['パスワード', 'リセット', '方法'])
  })

  it('splits a Thai question into its words, without function words', () => {
    expect(keywordTerms('รีเซ็ตรหัสผ่านของบัญชี')).toEqual(['รีเซ็ต', 'รหัส', 'ผ่าน', 'บัญชี'])
  })

  it('keeps Latin words beside Chinese ones, each searched its own way', () => {
    expect(keywordSearchTerms('export CSV 如何导出文件')).toEqual([
      { text: 'export', kind: 'word' },
      { text: 'csv', kind: 'word' },
      { text: '导出', kind: 'substring' },
      { text: '文件', kind: 'substring' },
    ])
    expect(keywordTerms('export CSV 如何导出文件')).toEqual(['export', 'csv', '导出', '文件'])
  })

  it('has no words for a Japanese question of only particles', () => {
    expect(keywordTerms('これはそれです')).toEqual([])
    expect(keywordSearch('これはそれです')).toBeNull()
  })

  it('leaves the substring words out on request, keeping the full-text ones', () => {
    expect(keywordSearch('如何申请退款', { substrings: false })).toBeNull()
    const mixed = keywordSearch('export CSV 如何导出文件', { substrings: false })
    expect(mixed?.terms).toEqual(['export', 'csv'])
    expect(mixed?.patterns).toEqual([])
    expect(keywordSearch('export CSV 如何导出文件')?.patterns).toEqual(['%导出%', '%文件%'])
  })

  it('gives the full-text and the substring words separate match arms', () => {
    const dialect = new PgDialect()
    const arms = (query: string) =>
      keywordMatchArms(keywordSearch(query), sql`tsv`, sql`txt`).map(
        (arm) => dialect.sqlToQuery(arm).sql
      )
    expect(arms('export csv')).toEqual([expect.stringContaining('tsv @@')])
    const mixed = arms('export CSV 如何导出文件')
    expect(mixed).toHaveLength(2)
    expect(mixed[0]).toContain('tsv @@')
    expect(mixed[0]).not.toContain('LIKE')
    expect(mixed[1]).toMatch(/^\(txt LIKE \$1 OR txt LIKE \$2\)$/)
    expect(arms('如何申请退款')).toEqual(['(txt LIKE $1 OR txt LIKE $2)'])
  })

  it('keeps the full-text words when the substring words are left out of a long question', () => {
    const katakana = [
      'メール',
      'ログイン',
      'アカウント',
      'エクスポート',
      'ボタン',
      'ファイル',
      'カテゴリー',
      'ダウンロード',
      'ユーザー',
      'テンプレート',
      'パスワード',
      'リセット',
    ]
    const question = `csv sso api ${katakana.join(' ')}`
    expect(keywordTerms(question)).toHaveLength(KEYWORD_MAX_TERMS)
    expect(keywordSearch(question, { substrings: false })?.terms).toEqual(['csv', 'sso', 'api'])
  })

  it('joins a Chinese word the segmenter splits into single characters', () => {
    expect(keywordTerms('重置')).toEqual(['重置'])
    expect(keywordTerms('如何重置密码')).toEqual(['重置', '密码'])
    expect(keywordTerms('请问客服电话')).toEqual(['客服', '电话'])
    expect(keywordTerms('我要退货')).toEqual(['退货'])
  })

  it('splits a Traditional Chinese question, without function words', () => {
    expect(keywordTerms('我的帳號怎麼註銷')).toEqual(['帳號', '註銷'])
  })

  it('never joins single Han characters in a Japanese question', () => {
    expect(keywordTerms('パスワードを重置する')).toEqual(['パスワード'])
  })

  it('never searches a Thai function word that sits inside other words', () => {
    expect(keywordTerms('ขอคืนเงิน')).toEqual(['คืน', 'เงิน'])
    expect(keywordTerms('ลบบัญชี')).toEqual(['ลบ', 'บัญชี'])
  })

  it('keeps the longest words of a long question, the first among equals, in question order', () => {
    // Katakana loanwords of two to six characters: ten of four or more,
    // three of three, two of two.
    const words = [
      'メモ',
      'メール',
      'ログイン',
      'アカウント',
      'エクスポート',
      'ペン',
      'ボタン',
      'ファイル',
      'カテゴリー',
      'ダウンロード',
      'ユーザー',
      'テンプレート',
      'パスワード',
      'リセット',
      'ケーキ',
    ]
    const kept = words.filter((w) => !['メモ', 'ペン', 'ケーキ'].includes(w))
    expect(kept).toHaveLength(KEYWORD_MAX_TERMS)
    expect(keywordTerms(words.join(' '))).toEqual(kept)
  })
})
