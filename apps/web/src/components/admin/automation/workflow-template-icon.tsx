// Small spot illustrations in the same palette as /illustrations/workflow.svg.
// A shared outline and a distinct silhouette keep them legible at card size.
const yellow = '#f7cc29'
const mint = '#82dcb1'
const violet = '#c1b2ff'
const sky = '#90ccfa'
const coral = '#ffa58f'
const paper = '#fffdfa'

const drawings = {
  inbox: (
    <>
      <rect x="4" y="8" width="31" height="24" rx="4" fill={yellow} />
      <path d="m5.5 10 12 10a3 3 0 0 0 4 0l12-10" />
      <circle cx="30" cy="29" r="8" fill={paper} />
      <path d="M26 29h8m-3-3 3 3-3 3" />
    </>
  ),
  channels: (
    <>
      <path d="M9 13v10q0 7 7 7h8M11 10h13" stroke="currentColor" />
      <circle cx="9" cy="10" r="6" fill={yellow} />
      <rect x="23" y="4" width="13" height="12" rx="3" fill={mint} />
      <path d="m29.5 22 8 8-8 8-8-8z" fill={violet} />
    </>
  ),
  menu: (
    <>
      <path
        d="M9 5h21a5 5 0 0 1 5 5v13a5 5 0 0 1-5 5H18L8 35v-7a5 5 0 0 1-4-5V10a5 5 0 0 1 5-5Z"
        fill={violet}
      />
      <rect x="10" y="11" width="19" height="4" rx="2" fill={paper} />
      <rect x="10" y="19" width="13" height="4" rx="2" fill={yellow} />
    </>
  ),
  issues: (
    <>
      <path d="M5 9q0-3 3-3h25a2 2 0 0 1 1 4L23 22v10l-7 4V22L5 10Z" fill={sky} />
      <path d="M11 16h18" />
      <circle cx="30" cy="28" r="6" fill={yellow} />
    </>
  ),
  moon: (
    <>
      <path d="M31.8 26A15 15 0 0 1 14 5a15.5 15.5 0 1 0 17.8 21Z" fill={yellow} />
      <path
        d="M28 3c1.2 6 2.5 7.5 8 9-5.5 1.5-6.8 3-8 9-1.2-6-2.5-7.5-8-9 5.5-1.5 6.8-3 8-9Z"
        fill={violet}
      />
    </>
  ),
  deadline: (
    <>
      <path d="M17 4h6m-3 0v4m11 5 3-3m-2-2 4 4" stroke="currentColor" />
      <circle cx="20" cy="22" r="14" fill={paper} />
      <path d="M20 22V8a14 14 0 0 1 12.1 21Z" fill={coral} />
      <path d="m20 22 5-6" />
      <circle cx="20" cy="22" r="1.5" fill="#171717" />
    </>
  ),
  flag: (
    <>
      <path d="M8 7Q15 2 22 6T35 6l-3 9 3 8q-7 4-14 0t-13 0Z" fill={coral} />
      <path d="M8 5v30" stroke="currentColor" />
      <circle cx="8" cy="6" r="3" fill={yellow} />
    </>
  ),
  spark: (
    <>
      <path
        d="M16 5c2 11 4 14 14 16-10 2-12 5-14 16C14 26 12 23 2 21 12 19 14 16 16 5Z"
        fill={violet}
      />
      <path d="m31 3 2 5 5 2-5 2-2 5-2-5-5-2 5-2Z" fill={yellow} />
    </>
  ),
  star: (
    <>
      <path
        d="m20 3 5.5 10.5L37 15l-8.5 8.5L31 36l-11-6-11 6 2.5-12.5L3 15l11.5-1.5Z"
        fill={yellow}
      />
      <path d="M16 19v2m8-2v2m-6 3q2 2 4 0" />
    </>
  ),
  keyword: (
    <>
      <rect x="4" y="6" width="28" height="23" rx="5" fill={mint} />
      <path d="M10 13h15m-15 6h6m14 11 6 6" />
      <circle cx="25" cy="25" r="8" fill={paper} />
      <path d="M22 25h6" />
    </>
  ),
  urgent: (
    <>
      <path d="M19 4q1-1 2 0l15 15-7 7-9-9-9 9-7-7Z" fill={coral} />
      <path d="m7 33 13-13 13 13" stroke="currentColor" strokeWidth="3" />
    </>
  ),
  idle: (
    <>
      <path d="M9 5q0 10 8 15-8 5-8 15h22q0-10-8-15 8-5 8-15Z" fill={paper} />
      <path d="M12 13h16l-8 8ZM10 35l10-10 10 10Z" fill={sky} />
      <path d="M7 5h26M7 35h26" stroke="currentColor" strokeWidth="3" />
    </>
  ),
  rating: (
    <>
      <circle cx="20" cy="20" r="16" fill={yellow} />
      <path d="M14 14v4m12-4v4" strokeWidth="2.5" />
      <path d="M12 24q8 11 16 0" />
    </>
  ),
  ticket: (
    <>
      <path d="M4 9h32v6a5 5 0 0 0 0 10v6H4v-6a5 5 0 0 0 0-10Z" fill={mint} />
      <path d="M26 10v3m0 5v4m0 5v3m-14-10 3 3 6-7" />
    </>
  ),
}

export type TemplateIconName = keyof typeof drawings

export function TemplateIcon({ name }: { name: TemplateIconName }) {
  return (
    <svg
      viewBox="0 0 40 40"
      className="size-9 shrink-0 text-neutral-800 dark:text-neutral-300"
      aria-hidden="true"
      stroke="#191918"
      fill="none"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {drawings[name]}
    </svg>
  )
}
