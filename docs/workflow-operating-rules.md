# Workflow operating rules

## When do customers get email?

**Workflow messages** is on by default. Steps posted together share one email. Email customers usually get it after a few seconds. A new email conversation can wait up to 30 seconds for the spam check. The automatic receipt is off by default and can arrive separately.

Messenger checks for unread messages after about a minute. If the customer is still connected, it checks again each minute and sends after about five minutes if the messages are still unread. Reading or answering stops the reminder. People added to the conversation do not get workflow emails, because only the customer can answer.

Messenger customers answer a question or fill in a form through the conversation link. Replying by email reaches the team and interrupts the wait. Customers without an account can only reply by email, so keep questions with buttons for Messenger workflows. If a later step fails, messages already posted can still arrive. A batch ending in a question is skipped once the customer can no longer answer it. Rating requests keep their own rules.

Verified account addresses and senders authenticated by email in the conversation can receive up to 20 workflow emails per hour. Other addresses get a generic subject and a separate limit of three per hour, shared across plus tags.

A batch expires after an hour. If delivery is uncertain after a crash or timeout, we skip repeat attempts for that address to avoid duplicates.

## When does a step get skipped?

In these three cases, the workflow continues even with **If an action fails** set to **Stop**. Run history shows the reason.

- **Set ticket status** and a ticket SLA need a linked customer ticket. If the conversation has none, both steps are skipped. A linked internal task or tracker does not count.
- If the selected teammate has left or the team was removed, the conversation keeps its current assignment. The editor warns you on that step.
- After a restart, **Post the incident** skips a duplicate if the outage or its current group already has an open incident. A run also skips an update it already posted at that step. Older runs may omit the reason for a skipped update.

A blocked teammate, a paused seat or missing access still causes an assignment failure. These failures and errors saving changes follow **If an action fails**, which defaults to **Stop**. If the outcome is unknown after a crash, the run stops.

## What happens on a ticket with no conversation?

Ticket triggers and date triggers also run on internal tasks, trackers and customer tickets that have no linked conversation. The workflow must be a background workflow for every channel. A customer-facing workflow, or one limited to certain channels, never starts there.

- These steps work on the ticket: set field, set priority, assign, set ticket status, add a note, notify teammates, a ticket SLA (not on a tracker), wait, conditions and webhooks. The webhook has a `ticketId` and an empty `conversationId`.
- Steps that need a conversation are skipped and the workflow continues. Run history says so. These are messages, forms, ratings, tags, snooze, close, reopen, a conversation SLA, handing over to the assistant and converting to a ticket. A question that waits for an answer ends the run.
- Conditions read the ticket. Status, channel, tags, waiting time, message and rating are missing, so only **is empty** matches them. Person and company come from the requester. A ticket with no requester has none.
- If a conversation is linked or the ticket is deleted partway, the run stops. Later events run on the conversation.
- A reply or a close does not end a wait on such a ticket. Add a condition after the wait if the step depends on it.
- Changes and dates from before the update that added this never start a run.

## Will a reminder still go out after Pause?

If a reachable step still needs a choice, the admin screen asks you to finish setup before resuming. If you resume through the API or CLI, the workflow goes live and the response includes a warning about the missing choice.

Suppose a reminder is due at noon. The worker checks whether the workflow is live when it claims the timer and again on retry.

| What happened                                                             | What to expect                                                                                                                                   |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| The worker first checked the wait at noon, during Pause.                  | The wait stops. Reactivating 15 minutes later or restarting the worker leaves it stopped.                                                        |
| The worker authorised the timer before Pause, then crashed.               | A retry during Pause stops the run for good. If the first retry comes after reactivation, the timer can finish once if the chat still qualifies. |
| The worker was offline at noon and first checked after reactivation.      | If the chat is unchanged, the timer can still finish.                                                                                            |
| The customer replied during Pause in a customer-facing reminder workflow. | The reply stops unclaimed waits and inactivity reminders that check reply counts. Processing it late won’t start another run of this workflow.   |

Check the chat before following up by hand. Pause cannot recall an external request already in flight. When upgrading older workers, [review ambiguous Pause decisions](../deploy/self-hosted/README.md#upgrading) before restarting.

Older reminders without a reply count check saved public replies automatically, including deleted replies. A reply from a visitor or human teammate ends the silence. One exception is a reminder about a teammate's silence: a customer's follow-up before the run started does not count. A quiet timer saves the count and continues. A timer on hold needs an administrator’s decision. **Issues** shows timers on hold, actions with an unknown outcome and unavailable rating follow-ups among the latest 50 runs of each workflow. For a complete check, [list the timers still on hold](../deploy/self-hosted/README.md#check-older-inactivity-reminders).

## Can a late rule still close a conversation?

Yes, if the same wait is still active. Choose the trigger carefully.

- Use **Customer stopped responding** for automatic closure. The customer's answer ends the wait. A new public question from a teammate starts a fresh wait, so the old close no longer applies.
- Use **Teammate hasn’t responded** to raise priority. In a chat already with your team, the first unanswered customer message starts the clock. “Any news?” leaves that clock running. A teammate's public reply stops it.

**Watch for automatic replies.** In an open chat, a workflow message such as “We got your message” or an ordinary AI answer also stops the teammate clock and starts the customer clock. An AI reply that hands off or asks your team to approve an action leaves the chat waiting on your team. With both rules above, a chat can miss escalation and close before a teammate answers. If the customer needs a human reply, leave automatic closure off for these chats.

The scheduler has 15 minutes after the silence threshold to queue the job. A job **already queued** can still run 20 minutes late. If an outage covers the entire scheduling window, the scheduler leaves the chat alone. If the previous sweep record is available, the next sweep counts the miss once. The worker log reports the total in `silence.expired` without chat IDs. Review unanswered chats in the inbox.

## Which menu will a button answer?

The customer's opening message leaves a new conversation menu available. Each button belongs to the message that showed it.

1. A customer taps **Billing** in another tab. The request is delayed.
2. They type a different question, interrupting the first menu. A teammate starts a menu with **Orders**.
3. The late Billing tap arrives as a message. It can interrupt the new menu but cannot select Orders, even if both buttons use the same key.

Check the transcript before sending a fresh prompt. If the server **already saved** a typed message before a teammate started the new menu, processing that message late leaves the menu available.

## Does a rating reopen a chat?

On the five-star path from **Ask for a rating**, an immediate plain thank-you keeps the close time even if the AI Agent declined to answer first. For two stars, send a plain apology and add **Reopen conversation**. Other blocks, such as a button menu, and messages sent after a wait can reopen the chat by themselves.

## How do I keep incident updates in order?

Keep related steps in one workflow. Separate workflows can run in either order. **Add update** fails before publication. After publication, it skips an update if a newer one is already on the timeline. This also applies after the monitor recovers.

A workflow acts only on the outage that started it, even if the monitor moves to another group draft. If a teammate has snoozed the incident, **Snooze** keeps the later deadline and the teammate’s name.

After a restart, **Post the incident** never moves the posting time earlier. It tries to post only when due. If the incident can still post automatically, the workflow continues and the system tries again later.

The interrupted step follows **If an action fails** if the monitor has recovered or a teammate’s snooze is active. The same applies if the incident was dismissed, was resolved or needs someone to post it.

## Is it safe to retry a webhook?

### Send webhook step

If the outcome is unknown after a timeout, connection failure or worker crash, the run stops even with **Continue** selected. An HTTP error such as 503 follows **If an action fails**. The step does not resend after that error. A job retry reuses a saved result.

Check the receiver for the original request before repeating the action. The step sends an `Idempotency-Key`. A new run produces a different key.

### Subscribed outgoing event

A worker can resend the same event after a timeout, a refused or reset connection, HTTP 429, a 5xx response or a worker interruption. Redirects, other 4xx responses and permanent connection errors end delivery. The retry schedule allows up to six attempts over roughly seven hours. Downtime can extend that window.

**Do not repeat the change by hand while retries are pending.** The event ID stays the same across attempts. A recorded success survives a job retry. If attempts run out, check the receiver first. A timed-out request may have succeeded.

[Verify delivery](webhooks/conversation-events.md#verifying-delivery) and record the event `id` in the same transaction as the change. Ignore IDs you have already processed.
