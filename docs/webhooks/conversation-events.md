# Conversation & message webhooks

Subscribe a webhook (Admin → Settings → Webhooks) to any of these topics. Topics
are opt-in: a webhook only receives the event types listed in its subscription.

## Topics

| Topic                             | Fired when                                                                                                       |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `conversation.created`            | A visitor starts a new conversation.                                                                             |
| `conversation.status_changed`     | A conversation moves between `open`/`snoozed`/`closed`.                                                          |
| `conversation.assigned`           | A conversation is assigned to or unassigned from an agent (includes auto-routing).                               |
| `conversation.priority_changed`   | A conversation's priority changes.                                                                               |
| `conversation.csat_submitted`     | A visitor submits their satisfaction rating. Fires once per survey.                                              |
| `conversation.csat_comment_added` | A visitor adds the optional free-text comment to their rating. Fires once per survey, only if a comment is left. |
| `conversation.csat_changed`       | A visitor changes a rating they already gave, from the rating link in an email. Fires on each real change.       |
| `message.created`                 | A visitor or agent sends a public message.                                                                       |
| `message.note_created`            | An agent adds an **internal note**. Private content — subscribe only if your endpoint should receive it.         |
| `message.deleted`                 | A public message is soft-deleted.                                                                                |
| `message.updated`                 | The author edits a public message. The payload carries the new body. Internal-note edits are not emitted.        |

Internal-note deletions are not emitted. System messages (e.g. "chat ended") are
represented by `conversation.*` events, not `message.created`. Anonymous visitors'
emails are never included (synthetic addresses are stripped to `null`). The widget
submits a CSAT rating and its optional comment as two separate calls, so they map to
two events: `conversation.csat_submitted` fires once when the rating is recorded, and
`conversation.csat_comment_added` fires once if the visitor later leaves a comment
(both payloads carry the immutable first rating; comment text appears only on the
comment event). A rating is only accepted once the conversation is closed, so
neither event fires for an open conversation.

The rating links in an email let a visitor change their rating later. Each change
to a different rating fires `conversation.csat_changed`, whose `data` carries the
new `rating`, the `previousRating` it replaced, the first `submittedAt` and the
`changedAt` time. Sending the same rating again fires nothing. Webhooks subscribed
to `conversation.csat_submitted` are not subscribed to changes: add the topic to
receive them. Workflows can start on a changed rating too.

`data.message.blockReplyKind` names the kind of conversation block a visitor message
answers (`csat`, `buttons`, `collect` or `collectReply`), and is `null` for every
other message. A rating given in the thread is a `message.created` with
`blockReplyKind: "csat"`. A block reply never reopens a closed conversation or its
ticket. On an open or snoozed conversation it behaves like any other reply.
`message.note_created` and `message.updated` carry the field by the same rule. Events
stored before the field existed omit it; treat a missing field as `null`.

## Payload envelope

```json
{
  "id": "evt_…",
  "type": "message.created",
  "createdAt": "2026-06-05T00:00:00.000Z",
  "data": { "message": { "…": "" }, "conversation": { "…": "" } }
}
```

## Verifying delivery

Each request carries `X-Quackback-Signature: sha256=<hex>` and `X-Quackback-Timestamp: <unix>`.

1. Recompute `HMAC-SHA256(secret, "<X-Quackback-Timestamp>.<raw body>")` and compare
   it to the signature using a constant-time comparison.
2. Reject requests whose timestamp is more than ~5 minutes old (replay protection).
   Never use a tolerance of `0`.
3. Deduplicate on the event `id` — delivery is **at-least-once**, so duplicates are possible.
4. Do not assume ordering. Order by the payload `createdAt`/`timestamp`; fetch current
   state via the read API when correctness depends on it (payloads are point-in-time snapshots).
5. Respond `2xx` quickly, then process asynchronously.
