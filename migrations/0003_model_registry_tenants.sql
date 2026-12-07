-- Assigns existing model rows to the "local" tenant.
ALTER TABLE "chats" DROP CONSTRAINT "chats_model_connection_id_model_connections_model_connection_id_fk";--> statement-breakpoint
ALTER TABLE "model_roles" DROP CONSTRAINT "model_roles_model_connection_id_model_connections_model_connection_id_fk";--> statement-breakpoint
ALTER TABLE "model_connections" DROP CONSTRAINT "model_connections_pkey";--> statement-breakpoint
ALTER TABLE "model_roles" DROP CONSTRAINT "model_roles_pkey";--> statement-breakpoint
ALTER TABLE "model_connections" ADD COLUMN "tenant_id" text DEFAULT 'local' NOT NULL;--> statement-breakpoint
ALTER TABLE "model_connections" ALTER COLUMN "tenant_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "model_roles" ADD COLUMN "tenant_id" text DEFAULT 'local' NOT NULL;--> statement-breakpoint
ALTER TABLE "model_roles" ALTER COLUMN "tenant_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "model_connections" ADD CONSTRAINT "model_connections_tenant_id_model_connection_id_pk" PRIMARY KEY("tenant_id","model_connection_id");--> statement-breakpoint
ALTER TABLE "model_roles" ADD CONSTRAINT "model_roles_tenant_id_model_role_id_pk" PRIMARY KEY("tenant_id","model_role_id");--> statement-breakpoint
ALTER TABLE "model_roles" ADD CONSTRAINT "model_roles_connection_fk" FOREIGN KEY ("tenant_id","model_connection_id") REFERENCES "public"."model_connections"("tenant_id","model_connection_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
-- Chat provider options are applied per request from the chosen connection's kind.
UPDATE "model_roles" SET "settings" = '{}'::jsonb;--> statement-breakpoint
CREATE TABLE "model_registry_revisions" (
	"tenant_id" text PRIMARY KEY NOT NULL,
	"revision" bigint NOT NULL
);--> statement-breakpoint
INSERT INTO "model_registry_revisions" ("tenant_id", "revision") SELECT 'local', "revision" FROM "model_registry_revision";--> statement-breakpoint
DROP TABLE "model_registry_revision";
