# Import related feedback tables over REST

Use this Bun script when a migration needs individual votes, comments, threaded replies or private notes. It reads **intermediate CSV**. Convert vendor exports to the columns below first. The [packaged Quackback CLI](../../packages/cli/README.md) can inspect vendor files and plan, apply and verify eligible posts and help articles. Its `--posts-only` flag leaves the related tables out.

This script makes individual requests to the REST API. Each accepted request is a real write. There is no atomic commit for the whole file, preview on the server or automatic undo. Practice in a disposable workspace with a private board first.

## Check the files offline

Run from a checkout with Bun and the workspace dependencies installed. Keep private exports outside the checkout. Substitute your own directory for `/path/to/export`.

```sh
source_dir=/path/to/export
bun --no-env-file scripts/import/cli.ts intermediate \
  --posts "$source_dir/posts.csv" \
  --comments "$source_dir/comments.csv" \
  --votes "$source_dir/votes.csv" \
  --notes "$source_dir/notes.csv" \
  --board features --dry-run --verbose
```

Only `--posts` is required. Remove any unused file flags. Each post needs a board in its row or through `--board`. A row's board wins. The offline check needs no account or credentials. It validates structure, types, dates, lengths, IDs, references and comment threads. It cannot confirm permissions, destination names or existing records. Include `--incremental` in a dry run to check its extra timestamp and uniqueness requirements.

## Write to a workspace

Create an admin API key under **Admin → Settings → API Keys**. Set `QUACKBACK_API_KEY` using your secret manager and `QUACKBACK_URL` to the HTTPS origin, such as `https://feedback.example.org`. Loopback development servers can use HTTP. The script also accepts `--quackback-url` and `--quackback-key`. Prefer the environment to keep keys out of shell history. If present, values in the repository's `.env` fill unset variables. Check the destination before continuing.

Create the target boards, statuses and tags first. Review each board's visibility. The importer resolves all named destinations before writing. An unknown or ambiguous destination stops the batch.

Run the checked command without `--dry-run` when ready. `--verbose` (or `-v`) adds progress and row diagnostics. A nonzero exit may follow successful writes. Check the destination before retrying. A rejected request can be retried after a rate limit. Reads can retry server errors. A server error on a write is reported without resubmitting it because the first request might have committed.

## CSV fields

Use UTF-8 with one header row. Quote fields containing delimiters, double quotes or newlines, and double any quote inside a quoted field. Header names normalize to camel case, so `author_email` and `Author Email` represent the same column. Repeated or unknown columns fail validation. Optional fields may be blank. Use `true`, `false`, `1` or `0` for booleans. Dates must be real calendar dates, either `YYYY-MM-DD` (UTC) or ISO 8601 timestamps with an offset or `Z`.

| File           | Required columns                                            | Optional columns                                                                                                                                        |
| -------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `posts.csv`    | `id`, `title` (up to 200 characters), `body` (up to 10,000) | `board`, `status`, `moderation`, `tags`, `author_email`, `author_name`, `created_at`, `vote_count`, `roadmap`, `response`, `response_at`, `response_by` |
| `comments.csv` | `post_id`, `body` (up to 5,000)                             | `id`, `parent_id`, `is_private`, `author_email`, `author_name`, `is_staff`, `created_at`                                                                |
| `votes.csv`    | `post_id`, `voter_email`                                    | `created_at`                                                                                                                                            |
| `notes.csv`    | `post_id`, `body` (up to 5,000)                             | `author_email`, `author_name`, `created_at`                                                                                                             |

- Post IDs must be unique. Every child must reference a post included in this run. For replies, give each parent a unique comment `id` and put that value in `parent_id` on the reply. The importer orders the thread and rejects cycles, missing parents, cross-post replies and public replies under private comments.
- Use the board slug and an existing status slug. Quote comma-separated `tags` in CSV. Only published posts are supported. Blank `moderation` means published. Separate restricted posts before migrating.
- Authors are identified by email. `author_name` is accepted for compatibility and does not rename a customer. Posts and comments without an author email are attributed to the importing account. A private comment with a named author requires a current team member. Notes always become private comments and fall back to the importing account when the email does not match a team member. `is_staff` grants no privileges.
- Each row in `votes.csv` represents a voter. The API can also count the author's vote. A repeated proxy vote does not add a second vote, even if the request is counted as processed. `vote_count`, roadmap and official response fields are accepted for compatibility and are not applied.

## Resume with care

The importer asks the server to require import mode on every request. A rejected key or permission stops the batch. Older servers can silently ignore that request. The importer checks returned dates, verifies attributed replies and reads back the author email when a post receipt lacks the author ID. A mismatch stops subsequent writes. Check the last write and earlier records before retrying.

The list of posts can exclude merged posts, posts deleted more than 30 days ago and test accounts. A replay can recreate them. The server returns formatted Markdown for comments. Differences in escaping between the CSV and that Markdown can prevent a match and create duplicates.

`--incremental` is a best-effort match because the legacy REST endpoints do not persist the intermediate source IDs. It requires `created_at` on posts, comments and notes. It reads all pages of active and restorable posts. Deleted matches stay deleted and receive no new children.

Posts match by board, normalized title and UTC creation day. Comments and notes match within a post by parent, privacy, normalized body and UTC minute. Normalization trims, lowercases and collapses whitespace. Repeated matches can be ambiguous. Distinct authors with the same text can collide, and edits to the identifying fields can cause duplicates. Check matches before resuming. Incremental runs skip identified rows and can add new replies. They do not synchronize edits.

## Test the importer

```sh
bun --no-env-file test ./scripts/import/core/api-importer.test.mjs
bun run cli:test:workspaces --platforms legacy legacyvalidation legacypages
```

The second command needs the [disposable local QA setup](../../apps/web/scripts/cli-qa/README.md). It checks real REST writes and replays, profile preservation, private replies, and pagination with a synthetic workspace.
