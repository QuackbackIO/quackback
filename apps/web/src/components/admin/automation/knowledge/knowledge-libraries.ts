/**
 * The Knowledge tab's three libraries, loaded together as one lazy chunk the
 * first time a library opens. One chunk, not one per view: every chunk name
 * lands in the route manifest every admin page downloads.
 */
export { DocumentsView } from './documents-view'
export { SnippetsView } from './snippets-view'
export { WebsitesView } from './websites-view'
