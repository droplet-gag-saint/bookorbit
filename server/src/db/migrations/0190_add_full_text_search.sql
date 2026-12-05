CREATE TABLE "text_search_files" (
	"file_id" integer PRIMARY KEY NOT NULL,
	"book_id" integer NOT NULL,
	"size_bytes" bigint,
	"mtime" timestamp with time zone,
	"index_version" smallint NOT NULL,
	"outcome" varchar(16) NOT NULL,
	"passages" integer DEFAULT 0 NOT NULL,
	"words" integer DEFAULT 0 NOT NULL,
	"indexed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "text_search_files_outcome_chk" CHECK ("text_search_files"."outcome" in ('indexed', 'unreadable', 'too-large'))
);
--> statement-breakpoint
CREATE TABLE "text_search_lexemes" (
	"lexeme" text PRIMARY KEY NOT NULL,
	"ndoc" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "text_search_passages" (
	"file_id" integer NOT NULL,
	"seq" integer NOT NULL,
	"book_id" integer NOT NULL,
	"section" integer NOT NULL,
	"start_cp" integer NOT NULL,
	"end_cp" integer NOT NULL,
	"words" integer NOT NULL,
	"chapter_title" text,
	"cfi" text,
	"body" text NOT NULL,
	CONSTRAINT "text_search_passages_file_id_seq_pk" PRIMARY KEY("file_id","seq")
);
--> statement-breakpoint
CREATE TABLE "text_search_vocab" (
	"word" text PRIMARY KEY NOT NULL,
	"ndoc" integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE "libraries" ADD COLUMN "full_text_search" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "text_search_files" ADD CONSTRAINT "text_search_files_file_id_book_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."book_files"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "text_search_passages" ADD CONSTRAINT "text_search_passages_file_id_text_search_files_file_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."text_search_files"("file_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "text_search_files_book_idx" ON "text_search_files" USING btree ("book_id");--> statement-breakpoint
CREATE INDEX "text_search_passages_book_idx" ON "text_search_passages" USING btree ("book_id");--> statement-breakpoint
CREATE INDEX "text_search_passages_tsv_idx" ON "text_search_passages" USING gin (to_tsvector('english'::regconfig, "body"));--> statement-breakpoint
CREATE INDEX "text_search_vocab_word_trgm_idx" ON "text_search_vocab" USING gin ("word" gin_trgm_ops);