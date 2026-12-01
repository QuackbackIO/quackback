import { Head } from '@react-email/components'

/**
 * The head every email shares. The colour-scheme metas tell mail apps that
 * honour them the email is drawn for a light background, so dark mode leaves
 * the brand colours alone instead of inverting them.
 */
export function EmailHead() {
  return (
    <Head>
      <meta name="color-scheme" content="light" />
      <meta name="supported-color-schemes" content="light" />
    </Head>
  )
}
