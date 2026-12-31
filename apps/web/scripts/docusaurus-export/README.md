# Review a static Docusaurus site

This repository tool prepares Markdown for the [Quackback CLI](../../../../packages/cli/README.md). Use it for an authorized **public, static Docusaurus** section with one sitemap when the regular 25-path website plan is too small. Private sites need an authorized source export. The tool never sends credentials or opens a Quackback workspace.

## Check without saving

Use a checkout with the workspace dependencies installed. Run from the repository root. Type one HTTPS root at the prompt, press Enter and send EOF with Ctrl+D. Reading from stdin keeps the address out of the command line and shell history.

```sh
bun --no-env-file apps/web/scripts/docusaurus-export/index.ts
```

A terminal shows the current stage, elapsed time and the number of selected sitemap paths processed. That count includes paths skipped during discovery. After five paths and five seconds, the exporter estimates the time left to read the site. Conversion and saving follow separately. The conversion summary tells you how many articles are ready. Progress uses standard error and never prints source URLs, page titles or content. Use `--no-progress` for a quiet terminal or `--progress` for periodic updates in a redirected log. Standard output remains one JSON object.

No `--out` means no articles, URLs or review file on disk. Standard output contains aggregate JSON, including `selected`, `articles`, `skipped`, `reasons`, `links`, `retained`, `media`, `descriptions`, `code`, `tables` and `needsReview`. The source site still sees requests. For a confidential rehearsal, use an isolated ephemeral runner with logging, persistent storage, backups and crash dumps disabled. A normal CLI plan sends content to the workspace and creates a private server preview. Use a disposable local server, database and working directory for a rehearsal that must leave no records.

| Exit | Meaning                                                                                                       |
| ---- | ------------------------------------------------------------------------------------------------------------- |
| 0    | Conversion checks passed for the selection. Inspect the result before staging it.                             |
| 11   | Review skipped pages, formatting, media or links back to the source. With `--out` a partial export can exist. |
| 1    | Access, scope, processing or writing failed. Discard any partial output directory.                            |

## Save a copy for review

Only save material you are allowed to retain. Use a new subdirectory of a private parent outside the source tree. The exporter creates the directories with mode `0700` and files with mode `0600`, subject to filesystem support. It refuses existing destinations.

```sh
umask 077
bun --no-env-file apps/web/scripts/docusaurus-export/index.ts --locale en --out ./export
```

Read `export/review.json` privately. It includes paths, titles, link destinations and code digests. Check the source inventory against `listed`, `outside` and `selected`, then review each skipped page. Pick a single locale matching the destination language. The locale option labels output and does no translation. A second run fetches the site again and may return a different selection.

- `--link-media` keeps supported images or media as links. It copies no media bytes. Review permissions and future availability at the original host.
- `--describe-embedded-images` substitutes a marked description for an embedded image with nonempty alternative text. It loses the visual. Other unsupported graphics require separate handling.
- Without the relevant option a page that needs one of those conversions is skipped. Review media even when other checks pass.
- Static disclosures may open, list items around code may become explicit text, nested headings may move to H3 and line breaks in table cells may flatten. Review these changes in the editor.
- The editor cannot combine inline code with other formatting. Linked code keeps the link and loses code styling. Other combinations keep code and lose emphasis. `simplifiedInlineCode` counts affected spans in the summary and per article in `review.json`. Check these articles before importing. The exporter skips an article if rewriting it changes the text, block structure or remaining visible formatting.

Use **only** `export/articles` as input. Keep the manifest, mapping and reports outside that directory. Keep filenames and the mapping's permanent source name stable for replay. Each filename derives from the source path. A page move can look like a new page.

```sh
quackback import inspect ./export/articles --from markdown --write-map ./articles.json
# Set source, authorId and targetCategoryId in articles.json.
quackback import inspect ./export/articles --from markdown --map ./articles.json
quackback import plan ./export/articles --from markdown --map ./articles.json --out ./plan.json
# After review and only for an authorized write
quackback import apply ./plan.json
quackback import verify "$RUN_ID" --report ./verification.json
```

Use the run ID returned by apply. The CLI creates **drafts**. Check code, tables, link targets, media and your publication audience before publishing separately. The plan is limited to 500 articles, 4 MiB of request data and 200,000 characters per article. Select smaller self-contained sections when needed. Linked pages must be in the same batch or retain an explicit original URL. A failed check should be investigated before any additional writes.

## What is verified

- Reads `/robots.txt` and a single `/sitemap.xml` at the origin. Reads at most 500 unique matching paths on the same origin. No links are followed beyond the sitemap. No navigation discovery, authenticated requests, script execution, media requests or redirect following. It supports simple public HTTPS paths and skips nested version paths.
- Spaces requests by at least a second, respects longer supported crawl delays and limits each response to 1 MiB. The aggregate limit is 128 MiB. New requests stop after 20 minutes. A login wall, server throttling, malformed sitemap or network failure can stop the conversion.
- Extracts the article body and checks the proposed Markdown with the help center editor parser. Compares code blocks in order, table counts and normalized cell text, normalized text fragments in order, and destination URLs. Checks for matching heading IDs. Skipped targets and unresolved local fragments can retain absolute source links.
- These checks can miss punctuation, whitespace, layout and visual changes. Repeated links are checked for destination presence. They cannot establish intent, authorization or visual equivalence. Always review the drafts.
- Run the converter tests with `node node_modules/vitest/vitest.mjs run apps/web/scripts/docusaurus-export/` from a development checkout configured for repository tests.
