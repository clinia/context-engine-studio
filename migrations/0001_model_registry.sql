CREATE TABLE "model_connections" (
	"model_connection_id" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"label" text NOT NULL,
	"sealed_settings" "bytea" NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "model_registry_revision" (
	"model_registry_revision_id" integer PRIMARY KEY NOT NULL,
	"revision" bigint NOT NULL,
	CONSTRAINT "model_registry_revision_singleton" CHECK ("model_registry_revision"."model_registry_revision_id" = 1)
);
--> statement-breakpoint
CREATE TABLE "model_roles" (
	"model_role_id" text PRIMARY KEY NOT NULL,
	"model_connection_id" text NOT NULL,
	"model_name" text NOT NULL,
	"settings" jsonb NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "model_roles" ADD CONSTRAINT "model_roles_model_connection_id_model_connections_model_connection_id_fk" FOREIGN KEY ("model_connection_id") REFERENCES "public"."model_connections"("model_connection_id") ON DELETE restrict ON UPDATE no action;