// Decorative illustrations. Keep the meaning in adjacent text.
export function Spot({
  name,
  className = 'size-8 shrink-0',
}: {
  name:
    | 'feedback'
    | 'support'
    | 'guide'
    | 'status'
    | 'workflow'
    | 'map'
    | 'rest'
    | 'zip'
    | 'bell'
    | 'checkmail'
    | 'book'
    | 'team'
    | 'ribbon'
    | 'branding'
    | 'ai'
  className?: string
}) {
  switch (name) {
    case 'feedback':
      return (
        <svg
          className={className}
          viewBox="0 0 88 76"
          fill="none"
          stroke="#111"
          strokeWidth="3.3"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path
            fill="#9783ef"
            d="m21 54 8-35q2-9 12-9h26q11 0 9 10l-9 36q-2 9-12 9H29q-10 0-8-11Z"
          ></path>
          <rect fill="#c1b2ff" x="12" y="6" width="54" height="60" rx="12"></rect>
          <path strokeWidth="4.2" d="m25 33 14-12 14 12m-28 16 14-12 14 12"></path>
        </svg>
      )
    case 'support':
      return (
        <svg
          className={className}
          viewBox="0 0 88 76"
          fill="none"
          stroke="#111"
          strokeWidth="3.3"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path
            fill="#f6f6f7"
            d="M45 38q1-17 19-15 19 3 17 21-1 10-11 15l1 10-12-8q-17-3-14-23Z"
          ></path>
          <path
            fill="#f7cc29"
            d="M11 31Q11 8 37 7q30-1 31 23 2 23-27 26L23 67l2-13Q10 49 11 31Z"
          ></path>
          <path strokeWidth="4" d="M24 28h30M24 38h20"></path>
        </svg>
      )
    case 'guide':
      return (
        <svg
          className={className}
          aria-hidden="true"
          viewBox="0 0 48 44"
          fill="none"
          stroke="#111"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M3 11Q13 7 24 14 34 7 45 11v28q-11-4-21 1-12-5-21-1Z" fill="#82dcb1"></path>
          <path d="M6 6q10-2 18 5 8-7 18-5v27q-10-1-18 5-8-6-18-5Z" fill="#f6f6f7"></path>
          <path d="M24 11v27M11 14l7 2m-7 5 6 2"></path>
          <path d="M31 8q3-2 6-2v15l-3-2-3 4Z" fill="#f7cc29"></path>
        </svg>
      )
    case 'status':
      return (
        <svg
          className={className}
          viewBox="0 0 88 76"
          fill="none"
          stroke="#111"
          strokeWidth="3.3"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <circle fill="#82dcb1" cx="44" cy="38" r="31"></circle>
          <path strokeWidth="4" d="M3 39h28l9-16 9 31 8-15h28"></path>
        </svg>
      )
    case 'workflow':
      return (
        <svg
          className={className}
          aria-hidden="true"
          viewBox="0 0 48 44"
          fill="none"
          stroke="#111"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path className="dark:stroke-zinc-300" d="M10 9h22q7 0 7 7v14M10 9v26h23"></path>
          <circle cx="10" cy="9" r="7" fill="#f7cc29"></circle>
          <rect x="4" y="29" width="12" height="12" rx="3" fill="#82dcb1"></rect>
          <path d="m38 25 8 9-8 8-8-8Z" fill="#c1b2ff"></path>
        </svg>
      )
    case 'map':
      return (
        <svg
          className={className}
          aria-hidden="true"
          viewBox="0 0 96 78"
          fill="none"
          stroke="#141414"
          strokeWidth="3"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="m7 20 26-9 30 10 25-10v48l-25 9-30-10-26 10Z" fill="#fffdf5" />
          <path d="M33 11v47l30 10V21Z" fill="#c1b2ff" />
          <path d="M17 51q2-22 24-13t32-4" strokeDasharray="4 6" />
          <circle cx="17" cy="51" r="6" fill="#82dcb1" />
          <path d="M72 39Q49 16 71 5q15-3 16 10 1 9-15 24Z" fill="#f7cc29" />
          <circle cx="73" cy="17" r="4" fill="#fff" />
        </svg>
      )
    case 'rest':
      return (
        <svg
          className={className}
          aria-hidden="true"
          viewBox="0 0 96 78"
          fill="none"
          stroke="#141414"
          strokeWidth="3"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path stroke="#9783ef" d="M6 62q11 5 22 0t22 0 22 0 18 0M25 71h18m9 0h14" />
          <path
            fill="#f7cc29"
            d="M12 35q7 8 27 5-7-23 13-27 20-4 22 17l13 5-14 7q-4 20-32 18Q14 58 12 35Z"
          />
          <path d="M54 30q4 5 8 0M27 44q17-6 24 4-13 11-24-4Z" />
          <path d="m17 12 9-2-6 10 10-2M4 24l5-1-3 6 6-1" stroke="#9783ef" />
        </svg>
      )
    case 'zip':
      return (
        <svg
          className={className}
          aria-hidden="true"
          viewBox="0 0 96 78"
          fill="none"
          stroke="#141414"
          strokeWidth="3"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <g transform="rotate(-6 48 40)">
            <path d="M9 21q0-7 7-7h23l9 9h31q7 0 7 7v30q0 7-7 7H16q-7 0-7-7Z" fill="#f7cc29" />
            <path d="M9 33h77v27q0 7-7 7H16q-7 0-7-7Z" fill="#ffe88b" />
            <path d="M47 34v25m-5-21h5m0 5h5m-10 5h5m0 5h5" />
            <rect x="42" y="55" width="10" height="15" rx="4" fill="#c1b2ff" />
          </g>
        </svg>
      )
    case 'bell':
      return (
        <svg
          className={className}
          aria-hidden="true"
          viewBox="0 0 96 78"
          fill="none"
          stroke="#141414"
          strokeWidth="3"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <g transform="rotate(12 48 38)">
            <circle cx="47" cy="13" r="6" fill="#c1b2ff" />
            <circle cx="47" cy="59" r="9" fill="#fffdf5" />
            <path
              d="M16 52q9-7 9-20c0-27 44-27 44 0q0 13 9 20 5 7-4 7H20q-9 0-4-7Z"
              fill="#f7cc29"
            />
            <path d="M34 33q0-8 8-10" stroke="white" />
          </g>
          <path d="M13 14 8 8m4 16-8-1m16-14-1-6" stroke="#9783ef" />
        </svg>
      )
    case 'checkmail':
      return (
        <svg
          className={className}
          aria-hidden="true"
          viewBox="0 0 96 78"
          fill="none"
          stroke="#141414"
          strokeWidth="3"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <rect x="9" y="16" width="70" height="48" rx="6" fill="#fffdf5" />
          <path d="M12 20 44 44 76 20M12 61l23-22m41 22L53 39" />
          <circle cx="71" cy="51" r="19" fill="var(--primary)" />
          <path stroke="var(--primary-foreground)" d="m61 51 7 7 13-14" />
        </svg>
      )
    case 'book':
      return (
        <svg
          className={`${className} dark:stroke-zinc-900`}
          aria-hidden="true"
          viewBox="0 0 80 80"
          fill="none"
          stroke="currentColor"
          strokeWidth="3"
          strokeLinejoin="round"
        >
          <path d="M13 12h60v55H13q-7 0-7-8V20q0-8 7-8Z" fill="var(--primary)" />
          <path d="M18 12v55M8 59h65" />
          <path d="M44 12h16v28l-8-6-8 6Z" fill="#fff5cc" />
        </svg>
      )
    case 'team':
      return (
        <svg
          className={className}
          aria-hidden="true"
          viewBox="0 0 48 48"
          fill="none"
          stroke="#171719"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path fill="#ffe58a" d="M5 5h38v26L31 43H5Z" />
          <path d="M31 43V31h12M12 15h23M12 22h16" />
        </svg>
      )
    case 'ribbon':
      return (
        <svg
          className={className}
          aria-hidden="true"
          viewBox="0 0 48 48"
          fill="none"
          stroke="#171719"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path fill="#c1b2ff" d="M11 8q0-4 4-4h19q4 0 4 4v36L24 34 11 44Z" />
          <path d="M17 18l5 5 9-10" />
        </svg>
      )
    case 'branding':
      return (
        <svg
          className={className}
          aria-hidden="true"
          viewBox="0 0 48 44"
          fill="none"
          stroke="#111"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <g transform="rotate(-8 24 22)">
            <rect x="6" y="24" width="36" height="14" rx="4" fill="#82dcb1"></rect>
            <rect
              x="6"
              y="24"
              width="36"
              height="14"
              rx="4"
              transform="rotate(-36 13 31)"
              fill="#c1b2ff"
            ></rect>
            <rect x="6" y="3" width="14" height="35" rx="4" fill="#f7cc29"></rect>
            <path d="M6 14h14M6 24h14"></path>
            <circle cx="13" cy="31" r="2" fill="#f6f6f7"></circle>
          </g>
        </svg>
      )
    case 'ai':
      return (
        <svg
          className={className}
          aria-hidden="true"
          viewBox="0 0 48 44"
          fill="none"
          stroke="#111"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path fill="#c1b2ff" d="M20 3q4 16 18 20-14 3-18 18Q17 26 2 23 17 19 20 3Z"></path>
          <path fill="#f7cc29" d="M37 1q1.5 7 8 9-6.5 1.5-8 8-2-6.5-8-8 6-2 8-9Z"></path>
          <path d="m36 32 4 5M7 10l4 4"></path>
        </svg>
      )
  }
}
