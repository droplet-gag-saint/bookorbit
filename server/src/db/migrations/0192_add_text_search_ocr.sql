CREATE TABLE "text_search_ocr_pages" (
	"file_id" integer NOT NULL,
	"page" integer NOT NULL,
	"size_bytes" bigint NOT NULL,
	"text" text NOT NULL,
	CONSTRAINT "text_search_ocr_pages_file_id_page_pk" PRIMARY KEY("file_id","page")
);
--> statement-breakpoint
ALTER TABLE "text_search_files" DROP CONSTRAINT "text_search_files_outcome_chk";--> statement-breakpoint
ALTER TABLE "text_search_files" ADD COLUMN "pages" integer;--> statement-breakpoint
ALTER TABLE "text_search_files" ADD CONSTRAINT "text_search_files_outcome_chk" CHECK ("text_search_files"."outcome" in ('indexed', 'unreadable', 'too-large', 'scanned'));