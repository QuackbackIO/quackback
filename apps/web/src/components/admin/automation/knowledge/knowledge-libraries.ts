/**
 * The Training page's three libraries (Documents, Websites, Q&A), loaded
 * together as one lazy chunk once the page opens. One chunk, not one per
 * section: every chunk name lands in the route manifest every admin page
 * downloads.
 */
export { DocumentsView } from './documents-view'
export { SnippetsView } from './snippets-view'
export { WebsitesView } from './websites-view'
