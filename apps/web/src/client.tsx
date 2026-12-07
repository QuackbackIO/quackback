/**
 * The browser entry: the framework's default, except that a page in a
 * language the app ships formatting data for loads that data before it
 * hydrates, so its dates and numbers render as the server rendered them
 * (see lib/shared/intl-data). Every other page hydrates at once.
 */
import '@/lib/shared/intl-calendar-install'
import { StrictMode, startTransition } from 'react'
import { hydrateRoot } from 'react-dom/client'
import { StartClient } from '@tanstack/react-start/client'
import { formatDataReady, loadFormatData } from '@/lib/shared/intl-data'

function hydrate() {
  startTransition(() => {
    hydrateRoot(
      document,
      <StrictMode>
        <StartClient />
      </StrictMode>
    )
  })
}

// The page's language, and the browser's, which pages that follow the
// browser (the admin) format in.
const languages = [document.documentElement.lang, ...navigator.languages].filter(
  (tag) => tag && !formatDataReady(tag)
)
if (languages.length === 0) hydrate()
else
  Promise.all(languages.map(loadFormatData))
    .catch(() => undefined)
    .then(hydrate)
