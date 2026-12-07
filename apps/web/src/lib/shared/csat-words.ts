/**
 * The word for each CSAT face, low to high (index = rating - 1). One list for
 * every surface that names a rating: the customer reads these words,
 * translated, beside the faces in the Messenger, on the rating page, and (as
 * the email catalogue's own copies) in the rating emails.
 */
export const CSAT_RATING_MESSAGES = [
  { id: 'widget.csat.rating.veryBad', defaultMessage: 'Very bad' },
  { id: 'widget.csat.rating.bad', defaultMessage: 'Bad' },
  { id: 'widget.csat.rating.okay', defaultMessage: 'Okay' },
  { id: 'widget.csat.rating.good', defaultMessage: 'Good' },
  { id: 'widget.csat.rating.great', defaultMessage: 'Great' },
] as const

/** What a rating means on the team's own (English) surfaces. */
export const CSAT_WORDS: readonly string[] = CSAT_RATING_MESSAGES.map((m) => m.defaultMessage)
