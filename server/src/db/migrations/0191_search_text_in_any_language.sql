-- The words were counted under English rules, so every book is read again. The indexer does it on its own.
TRUNCATE "text_search_files", "text_search_passages";
--> statement-breakpoint
CREATE TABLE "text_search_words" (
	"word" text PRIMARY KEY NOT NULL,
	"ndoc" integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE "text_search_lexemes" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "text_search_vocab" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "text_search_lexemes" CASCADE;--> statement-breakpoint
DROP TABLE "text_search_vocab" CASCADE;--> statement-breakpoint
DROP INDEX "text_search_passages_tsv_idx";--> statement-breakpoint
CREATE INDEX "text_search_words_trgm_idx" ON "text_search_words" USING gin ("word" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "text_search_passages_tsv_idx" ON "text_search_passages" USING gin (to_tsvector('public.bookorbit_text'::regconfig, "body"));