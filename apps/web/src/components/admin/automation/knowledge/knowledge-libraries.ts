/**
 * The Training page's three libraries (Documents, Websites, Q&A), loaded
 * together as one lazy chunk once the page opens. One chunk, not one per
 * section: every chunk name lands in the route manifest every admin page
 * downloads. The inbox's Improve answer loads its Q&A dialog from here too,
 * when used, so the dialog the two share is not split into a chunk of its own.
 */
export { DocumentsView } from './documents-view'
export { default as ImproveAnswerDialog } from './improve-answer-dialog'
export { SnippetsView } from './snippets-view'
export { WebsitesView } from './websites-view'
