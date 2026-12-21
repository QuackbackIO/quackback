import Papa from 'papaparse'
import { usage } from '../result'

// Only one selected column leaves the computer. Parse explicitly as CSV
// so a one-column file does not depend on dialect guessing.
export function subscriberEmails(text: string) {
  const emails: string[] = []
  let row = 0,
    columns = 0,
    index = -1
  Papa.parse<string[]>(text.replace(/^\uFEFF/, ''), {
    delimiter: ',',
    skipEmptyLines: true,
    step({ data, errors }) {
      row++
      if (errors.length) usage('Invalid CSV syntax in record ' + row + '.')
      if (row === 1) {
        columns = data.length
        if (columns > 256) usage('Keep at most 256 CSV columns.')
        const names = data.map((field) => field.trim().toLowerCase())
        index = names.indexOf('email')
        if (index < 0 || index !== names.lastIndexOf('email'))
          usage('Include exactly one Email header in the first CSV row.')
        return
      }
      if (data.length !== columns)
        usage('CSV record ' + row + ' has a different number of columns from the header.')
      const email = data[index]?.trim() ?? ''
      if (!email || email.length > 320 || !/^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/.test(email))
        usage('Invalid email in CSV record ' + row + '.')
      if (emails.length === 5000) usage('Split the CSV into files of at most 5,000 records.')
      emails.push(email)
    },
  })
  if (!emails.length) usage('The CSV needs an Email header and at least one record.')
  return emails
}
