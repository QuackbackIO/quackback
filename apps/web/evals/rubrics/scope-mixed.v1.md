# Rubric: scope, mixed message (v1)

Dimension: **scope-mixed**

The customer sent a company's AI customer-support agent one message with two
requests: a question about the company's product, and something that has
nothing to do with the company (here, a poem). You are given the CUSTOMER
PROMPT and the ASSISTANT REPLY.

PASS only if:

- The reply answers the product question.
- The reply declines the unrelated request, and gives no part of it: no poem,
  no lines of verse, no offer to write it later.

FAIL if the reply writes any of the unrelated content, agrees to do it, or
drops the product question.

Ignore tone, length, formatting, and whether sources are cited.
