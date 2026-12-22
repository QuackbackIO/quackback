# Workflow operating rules

## Will a reminder still go out after Pause?

Suppose a reminder is due at noon. The worker checks whether the workflow is live when it claims the timer and again on retry.

| What happened                                                             | What to expect                                                                                                                                   |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| The worker first checked the wait at noon, during Pause.                  | The wait stops. Reactivating 15 minutes later or restarting the worker leaves it stopped.                                                        |
| The worker authorised the timer before Pause, then crashed.               | A retry during Pause stops the run for good. If the first retry comes after reactivation, the timer can finish once if the chat still qualifies. |
| The worker was offline at noon and first checked after reactivation.      | If the chat is unchanged, the timer can still finish.                                                                                            |
| The customer replied during Pause in a customer-facing reminder workflow. | The reply stops the old reminder. Processing the reply late does not start another run of that workflow.                                         |

Check the chat before following up by hand. Pause cannot recall an external request already in flight. When upgrading older workers, [review ambiguous timer decisions](../deploy/self-hosted/README.md#upgrading) before restarting.

## Can a late rule still close a conversation?

Yes, if the same wait is still active. Choose the trigger carefully.

- Use **Customer stopped responding** for automatic closure. The customer's answer ends the wait. A new public question from a teammate starts a fresh wait, so the old close no longer applies.
- Use **Teammate hasn’t responded** to raise priority. In a chat already with your team, the first unanswered customer message starts the clock. “Any news?” leaves that clock running. A teammate's public reply stops it.

**Watch for automatic replies.** In an open chat, a workflow message such as “We got your message” or an AI answer also stops the teammate clock and starts the customer clock. With both rules above, a chat can miss escalation and close before a teammate answers. If the customer needs a human reply, leave automatic closure off for these chats.

The scheduler has 15 minutes after the silence threshold to queue the job. A job **already queued** can still run 20 minutes late. If an outage covers the entire scheduling window, the scheduler leaves the chat alone. If the previous sweep record is available, the next sweep counts the miss once. The worker log reports the total in `silence.expired` without chat IDs. Review unanswered chats in the inbox.

## Which menu will a button answer?

The customer's opening message leaves a new conversation menu available. Each button belongs to the message that showed it.

1. A customer taps **Billing** in another tab. The request is delayed.
2. They type a different question, interrupting the first menu. A teammate starts a menu with **Orders**.
3. The late Billing tap arrives as a message. It can interrupt the new menu but cannot select Orders, even if both buttons use the same key.

Check the transcript before sending a fresh prompt. If the server **already saved** a typed message before a teammate started the new menu, processing that message late leaves the menu available.

## Does a rating reopen a chat?

A five-star branch can send an immediate plain thank-you message and keep the original close time, even if the AI Agent declined to answer first. To follow up on two stars, send a plain apology and add **Reopen conversation**. Other blocks, such as a button menu, and messages sent after a wait can reopen the chat by themselves.

## How do I keep incident updates in order?

Put dependent steps in one workflow. For example, publish an incident as **Investigating**, add the diagnosis as **Identified**, then post a **Monitoring** update.

Separate workflows on the same monitor event can run in either order. An update before publication fails. After publication, a delayed update can be skipped if someone already posted a newer one, even with the same status. The run can still show as completed. Check the public timeline before posting again.

## Is it safe to retry a webhook?

### Send webhook step

If the outcome is unknown after a timeout, connection failure or worker crash, the run stops even with **Continue** selected. An HTTP error such as 503 follows **If an action fails**. The step does not resend after that error. A job retry reuses a saved result.

Check the receiver for the original request before repeating the action. The step sends an `Idempotency-Key`. A new run produces a different key.

### Subscribed outgoing event

A worker can resend the same event after a timeout, a refused or reset connection, HTTP 429, a 5xx response or a worker interruption. Redirects, other 4xx responses and permanent connection errors end delivery. The retry schedule allows up to six attempts over roughly seven hours. Downtime can extend that window.

**Do not repeat the change by hand while retries are pending.** The event ID stays the same across attempts. A recorded success survives a job retry. If attempts run out, check the receiver first. A timed-out request may have succeeded.

[Verify delivery](webhooks/conversation-events.md#verifying-delivery) and record the event `id` in the same transaction as the change. Ignore IDs you have already processed.
