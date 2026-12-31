-- @contract: additive
-- Per-item availability: whether the customer-facing Agent and the teammate
-- Copilot may use a document, web page, snippet or guidance rule.
--
-- Documents and web pages served both assistants until now, so both columns
-- default true and every existing row keeps answering where it did.
--
-- Snippets and guidance rules keep their legacy column (snippet `audience`,
-- guidance `agent`) as the answer for any row whose flags are still NULL:
-- every read goes through COALESCE(flag, legacy) in one owner per table
-- (assistant/knowledge-availability.ts), so behaviour is identical before,
-- during and after the startup backfill that fills the flags. No UPDATE here.
ALTER TABLE "assistant_documents" ADD COLUMN IF NOT EXISTS "available_to_agent" boolean DEFAULT true NOT NULL;
--> statement-breakpoint
ALTER TABLE "assistant_documents" ADD COLUMN IF NOT EXISTS "available_to_copilot" boolean DEFAULT true NOT NULL;
--> statement-breakpoint
ALTER TABLE "assistant_web_sources" ADD COLUMN IF NOT EXISTS "available_to_agent" boolean DEFAULT true NOT NULL;
--> statement-breakpoint
ALTER TABLE "assistant_web_sources" ADD COLUMN IF NOT EXISTS "available_to_copilot" boolean DEFAULT true NOT NULL;
--> statement-breakpoint
ALTER TABLE "assistant_snippets" ADD COLUMN IF NOT EXISTS "available_to_agent" boolean;
--> statement-breakpoint
ALTER TABLE "assistant_snippets" ADD COLUMN IF NOT EXISTS "available_to_copilot" boolean;
--> statement-breakpoint
ALTER TABLE "assistant_guidance_rules" ADD COLUMN IF NOT EXISTS "available_to_agent" boolean;
--> statement-breakpoint
ALTER TABLE "assistant_guidance_rules" ADD COLUMN IF NOT EXISTS "available_to_copilot" boolean;
