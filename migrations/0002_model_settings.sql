ALTER TABLE "chats" ADD COLUMN "model_connection_id" text;--> statement-breakpoint
ALTER TABLE "chats" ADD COLUMN "model_name" text;--> statement-breakpoint
ALTER TABLE "model_connections" ADD COLUMN "last_test_status" text DEFAULT 'untested' NOT NULL;--> statement-breakpoint
ALTER TABLE "model_connections" ADD COLUMN "last_test_reason" text;--> statement-breakpoint
ALTER TABLE "model_connections" ADD COLUMN "last_tested_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "chats" ADD CONSTRAINT "chats_model_connection_id_model_connections_model_connection_id_fk" FOREIGN KEY ("model_connection_id") REFERENCES "public"."model_connections"("model_connection_id") ON DELETE set null ON UPDATE no action;