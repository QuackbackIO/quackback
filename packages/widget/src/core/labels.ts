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
  bn: 'সাহায্য',
  bg: 'Помощ',
  bs: 'Pomoć',
  ca: 'Ajuda',
  cs: 'Nápověda',
  de: 'Hilfe',
  el: 'Βοήθεια',
  es: 'Ayuda',
  fa: 'راهنما',
  fil: 'Tulong',
  et: 'Abi',
  fr: 'Aide',
  he: 'עזרה',
  hi: 'सहायता',
  ja: 'ヘルプ',
  ko: '도움말',
  ms: 'Bantuan',
  hr: 'Pomoć',
  lt: 'Pagalba',
  lv: 'Palīdzība',
  mn: 'Тусламж',
  nl: 'Hulp',
  pl: 'Pomoc',
  pt: 'Ajuda',
  ru: 'Помощь',
  sk: 'Pomoc',
  sl: 'Pomoč',
  sr: 'Помоћ',
  sw: 'Usaidizi',
  th: 'ความช่วยเหลือ',
  uk: 'Допомога',
  ur: 'مدد',
  vi: 'Trợ giúp',
  it: 'Aiuto',
  uz: 'Yordam',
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
  bn: {
    open: 'সাহায্য খুলুন',
    close: 'সাহায্য বন্ধ করুন',
    unread: (n, c) => `${n}, ${c}টি অপঠিত`,
    updates: (n) => `${n}, নতুন আপডেট`,
  },
  bg: {
    open: 'Отваряне на помощта',
    close: 'Затваряне на помощта',
    unread: (n, c) => `${n}, ${c} непрочетени`,
    updates: (n) => `${n}, нови актуализации`,
  },
  bs: {
    open: 'Otvori pomoć',
    close: 'Zatvori pomoć',
    unread: (n, c) => `${n}, nepročitano: ${c}`,
    updates: (n) => `${n}, novosti`,
  },
  ca: {
    open: 'Obre l’ajuda',
    close: 'Tanca l’ajuda',
    unread: (n, c) => `${n}, ${c} sense llegir`,
    updates: (n) => `${n}, novetats`,
  },
  cs: {
    open: 'Otevřít nápovědu',
    close: 'Zavřít nápovědu',
    unread: (n, c) => `${n}, nepřečteno: ${c}`,
    updates: (n) => `${n}, novinky`,
  },
  de: {
    open: 'Hilfe öffnen',
    close: 'Hilfe schließen',
    unread: (n, c) => `${n}, ${c} ungelesen`,
    updates: (n) => `${n}, neue Updates`,
  },
  el: {
    open: 'Άνοιγμα βοήθειας',
    close: 'Κλείσιμο βοήθειας',
    unread: (n, c) => `${n}, μη αναγνωσμένα: ${c}`,
    updates: (n) => `${n}, νέες ενημερώσεις`,
  },
  es: {
    open: 'Abrir ayuda',
    close: 'Cerrar ayuda',
    unread: (n, c) => `${n}, ${c} sin leer`,
    updates: (n) => `${n}, novedades`,
  },
  fa: {
    open: 'باز کردن راهنما',
    close: 'بستن راهنما',
    unread: (n, c) => `${n}، ${c} خوانده‌نشده`,
    updates: (n) => `${n}، به‌روزرسانی‌های جدید`,
  },
  fil: {
    open: 'Buksan ang tulong',
    close: 'Isara ang tulong',
    unread: (n, c) => `${n}, ${c} hindi pa nababasa`,
    updates: (n) => `${n}, may mga bagong update`,
  },
  et: {
    open: 'Ava abi',
    close: 'Sulge abi',
    unread: (n, c) => `${n}, ${c} lugemata`,
    updates: (n) => `${n}, uued uuendused`,
  },
  fr: {
    open: "Ouvrir l'aide",
    close: "Fermer l'aide",
    unread: (n, c) => `${n}, ${c} non lus`,
    updates: (n) => `${n}, nouveautés`,
  },
  he: {
    open: 'פתיחת העזרה',
    close: 'סגירת העזרה',
    unread: (n, c) => `${n}, ${c} שלא נקראו`,
    updates: (n) => `${n}, עדכונים חדשים`,
  },
  hi: {
    open: 'सहायता खोलें',
    close: 'सहायता बंद करें',
    unread: (n, c) => `${n}, ${c} अपठित`,
    updates: (n) => `${n}, नए अपडेट`,
  },
  ja: {
    open: 'ヘルプを開く',
    close: 'ヘルプを閉じる',
    unread: (n, c) => `${n}、未読${c}件`,
    updates: (n) => `${n}、新しい更新があります`,
  },
  ko: {
    open: '도움말 열기',
    close: '도움말 닫기',
    unread: (n, c) => `${n}, 읽지 않음 ${c}개`,
    updates: (n) => `${n}, 새 업데이트`,
  },
  ms: {
    open: 'Buka bantuan',
    close: 'Tutup bantuan',
    unread: (n, c) => `${n}, ${c} belum dibaca`,
    updates: (n) => `${n}, kemas kini baharu`,
  },
  hr: {
    open: 'Otvori pomoć',
    close: 'Zatvori pomoć',
    unread: (n, c) => `${n}, nepročitano: ${c}`,
    updates: (n) => `${n}, novosti`,
  },
  lt: {
    open: 'Atidaryti pagalbą',
    close: 'Uždaryti pagalbą',
    unread: (n, c) => `${n}, neperskaitytų: ${c}`,
    updates: (n) => `${n}, naujienos`,
  },
  lv: {
    open: 'Atvērt palīdzību',
    close: 'Aizvērt palīdzību',
    unread: (n, c) => `${n}, nelasītas: ${c}`,
    updates: (n) => `${n}, jaunumi`,
  },
  mn: {
    open: 'Тусламж нээх',
    close: 'Тусламж хаах',
    unread: (n, c) => `${n}, ${c} уншаагүй`,
    updates: (n) => `${n}, шинэ шинэчлэлт`,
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
  sk: {
    open: 'Otvoriť pomoc',
    close: 'Zavrieť pomoc',
    unread: (n, c) => `${n}, neprečítané: ${c}`,
    updates: (n) => `${n}, novinky`,
  },
  sl: {
    open: 'Odpri pomoč',
    close: 'Zapri pomoč',
    unread: (n, c) => `${n}, neprebrano: ${c}`,
    updates: (n) => `${n}, novosti`,
  },
  sr: {
    open: 'Отвори помоћ',
    close: 'Затвори помоћ',
    unread: (n, c) => `${n}, непрочитано: ${c}`,
    updates: (n) => `${n}, новости`,
  },
  sw: {
    open: 'Fungua usaidizi',
    close: 'Funga usaidizi',
    unread: (n, c) => `${n}, ${c} hazijasomwa`,
    updates: (n) => `${n}, masasisho mapya`,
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
  ur: {
    open: 'مدد کھولیں',
    close: 'مدد بند کریں',
    unread: (n, c) => `${n}، ${c} بغیر پڑھے`,
    updates: (n) => `${n}، نئی اپ ڈیٹس`,
  },
  vi: {
    open: 'Mở trợ giúp',
    close: 'Đóng trợ giúp',
    unread: (n, c) => `${n}, ${c} chưa đọc`,
    updates: (n) => `${n}, có cập nhật mới`,
  },
  it: {
    open: 'Apri aiuto',
    close: 'Chiudi aiuto',
    unread: (n, c) => `${n}, ${c} non letti`,
    updates: (n) => `${n}, novità`,
  },
  uz: {
    open: 'Yordamni ochish',
    close: 'Yordamni yopish',
    unread: (n, c) => `${n}, ${c} ta oʻqilmagan`,
    updates: (n) => `${n}, yangiliklar`,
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
