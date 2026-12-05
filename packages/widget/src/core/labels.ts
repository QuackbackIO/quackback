/**
 * Accessible names the SDK puts on the host page, in the visitor's language.
 * Covers the languages the widget itself ships; anything else reads English.
 */

/** Traditional Chinese script, or a region that writes it. */
const TRADITIONAL_CHINESE = /^zh-(hant|hk|mo|tw)(-|$)/

/** The entry for a locale tag: the exact tag, then its language. Only the
 *  table's own entries count, so a tag like "constructor" reads English. */
export function forLocale<T>(table: Record<string, T>, locale: string | undefined): T | undefined {
  let tag = (locale ?? '').toLowerCase().replace(/_/g, '-')
  if (TRADITIONAL_CHINESE.test(tag)) tag = 'zh-tw'
  const own = (key: string) =>
    Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined
  return own(tag) ?? own(tag.split('-')[0]!)
}

/** The panel's (and its frame's) accessible name. */
const PANEL_TITLE: Record<string, string> = {
  ar: 'مساعدة',
  de: 'Hilfe',
  es: 'Ayuda',
  fr: 'Aide',
  nl: 'Hulp',
  pl: 'Pomoc',
  pt: 'Ajuda',
  ru: 'Помощь',
  th: 'ความช่วยเหลือ',
  uk: 'Допомога',
  it: 'Aiuto',
  zh: '帮助',
  'zh-tw': '說明',
  sv: 'Hjälp',
  da: 'Hjælp',
  nb: 'Hjelp',
  no: 'Hjelp',
  fi: 'Ohjeet',
  tr: 'Yardım',
  id: 'Bantuan',
  in: 'Bantuan',
  ro: 'Ajutor',
  hu: 'Súgó',
}

export function panelTitle(locale: string | undefined): string {
  return forLocale(PANEL_TITLE, locale) ?? 'Help'
}

export interface LauncherLabels {
  open: string
  close: string
  /** The closed button's name with the unread count the badge shows. */
  unread: (name: string, count: number) => string
  /** The closed button's name while the badge is a dot for new updates. */
  updates: (name: string) => string
}

const LAUNCHER_LABELS: Record<string, LauncherLabels> = {
  en: {
    open: 'Open help',
    close: 'Close help',
    unread: (n, c) => `${n}, ${c} unread`,
    updates: (n) => `${n}, new updates`,
  },
  ar: {
    open: 'فتح المساعدة',
    close: 'إغلاق المساعدة',
    unread: (n, c) => `${n}، ${c} غير مقروءة`,
    updates: (n) => `${n}، تحديثات جديدة`,
  },
  de: {
    open: 'Hilfe öffnen',
    close: 'Hilfe schließen',
    unread: (n, c) => `${n}, ${c} ungelesen`,
    updates: (n) => `${n}, neue Updates`,
  },
  es: {
    open: 'Abrir ayuda',
    close: 'Cerrar ayuda',
    unread: (n, c) => `${n}, ${c} sin leer`,
    updates: (n) => `${n}, novedades`,
  },
  fr: {
    open: "Ouvrir l'aide",
    close: "Fermer l'aide",
    unread: (n, c) => `${n}, ${c} non lus`,
    updates: (n) => `${n}, nouveautés`,
  },
  nl: {
    open: 'Help openen',
    close: 'Help sluiten',
    unread: (n, c) => `${n}, ${c} ongelezen`,
    updates: (n) => `${n}, nieuwe updates`,
  },
  pl: {
    open: 'Otwórz pomoc',
    close: 'Zamknij pomoc',
    unread: (n, c) => `${n}, nieprzeczytane: ${c}`,
    updates: (n) => `${n}, nowe aktualizacje`,
  },
  pt: {
    open: 'Abrir ajuda',
    close: 'Fechar ajuda',
    unread: (n, c) => `${n}, ${c} não lidas`,
    updates: (n) => `${n}, novidades`,
  },
  ru: {
    open: 'Открыть помощь',
    close: 'Закрыть помощь',
    unread: (n, c) => `${n}, непрочитанных: ${c}`,
    updates: (n) => `${n}, есть обновления`,
  },
  th: {
    open: 'เปิดความช่วยเหลือ',
    close: 'ปิดความช่วยเหลือ',
    unread: (n, c) => `${n}, ยังไม่ได้อ่าน ${c} รายการ`,
    updates: (n) => `${n}, มีอัปเดตใหม่`,
  },
  uk: {
    open: 'Відкрити допомогу',
    close: 'Закрити допомогу',
    unread: (n, c) => `${n}, непрочитаних: ${c}`,
    updates: (n) => `${n}, є оновлення`,
  },
  it: {
    open: 'Apri aiuto',
    close: 'Chiudi aiuto',
    unread: (n, c) => `${n}, ${c} non letti`,
    updates: (n) => `${n}, novità`,
  },
  zh: {
    open: '打开帮助',
    close: '关闭帮助',
    unread: (n, c) => `${n}，${c} 条未读`,
    updates: (n) => `${n}，有新动态`,
  },
  'zh-tw': {
    open: '開啟說明',
    close: '關閉說明',
    unread: (n, c) => `${n}，${c} 則未讀`,
    updates: (n) => `${n}，有新動態`,
  },
  sv: {
    open: 'Öppna hjälp',
    close: 'Stäng hjälp',
    unread: (n, c) => `${n}, ${c} olästa`,
    updates: (n) => `${n}, nyheter`,
  },
  da: {
    open: 'Åbn hjælp',
    close: 'Luk hjælp',
    unread: (n, c) => `${n}, ${c} ulæste`,
    updates: (n) => `${n}, nyheder`,
  },
  nb: {
    open: 'Åpne hjelp',
    close: 'Lukk hjelp',
    unread: (n, c) => `${n}, ${c} uleste`,
    updates: (n) => `${n}, nyheter`,
  },
  no: {
    open: 'Åpne hjelp',
    close: 'Lukk hjelp',
    unread: (n, c) => `${n}, ${c} uleste`,
    updates: (n) => `${n}, nyheter`,
  },
  fi: {
    open: 'Avaa ohjeet',
    close: 'Sulje ohjeet',
    unread: (n, c) => `${n}, lukemattomia: ${c}`,
    updates: (n) => `${n}, uusia päivityksiä`,
  },
  tr: {
    open: 'Yardımı açın',
    close: 'Yardımı kapatın',
    unread: (n, c) => `${n}, ${c} okunmamış`,
    updates: (n) => `${n}, yeni güncellemeler`,
  },
  id: {
    open: 'Buka bantuan',
    close: 'Tutup bantuan',
    unread: (n, c) => `${n}, ${c} belum dibaca`,
    updates: (n) => `${n}, pembaruan baru`,
  },
  in: {
    open: 'Buka bantuan',
    close: 'Tutup bantuan',
    unread: (n, c) => `${n}, ${c} belum dibaca`,
    updates: (n) => `${n}, pembaruan baru`,
  },
  ro: {
    open: 'Deschideți ajutorul',
    close: 'Închideți ajutorul',
    unread: (n, c) => `${n}, necitite: ${c}`,
    updates: (n) => `${n}, noutăți`,
  },
  hu: {
    open: 'Súgó megnyitása',
    close: 'Súgó bezárása',
    unread: (n, c) => `${n}, ${c} olvasatlan`,
    updates: (n) => `${n}, új frissítések`,
  },
}

export function launcherLabels(locale: string | undefined): LauncherLabels {
  return forLocale(LAUNCHER_LABELS, locale) ?? LAUNCHER_LABELS.en!
}
