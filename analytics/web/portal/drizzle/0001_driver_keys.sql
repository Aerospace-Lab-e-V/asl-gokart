CREATE TYPE "portal"."drive_end" AS ENUM('MANUAL', 'SWITCHED', 'IDLE', 'POWER_OFF', 'OTHER_KART', 'KEY_UNLINKED', 'DEACTIVATED');--> statement-breakpoint
CREATE TABLE "portal"."drive" (
	"id" uuid PRIMARY KEY NOT NULL,
	"kart_id" text NOT NULL,
	"session_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"key_id" uuid,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"end_reason" "portal"."drive_end",
	"closed" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "portal"."driver_key" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"uid" text NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"linked_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "driver_key_uid_unique" UNIQUE("uid")
);
--> statement-breakpoint
CREATE TABLE "portal"."key_link_code" (
	"code" text PRIMARY KEY NOT NULL,
	"uid" text NOT NULL,
	"kart_id" text NOT NULL,
	"sign_in_id" uuid NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "key_link_code_uid_unique" UNIQUE("uid")
);
--> statement-breakpoint
ALTER TABLE "portal"."drive" ADD CONSTRAINT "drive_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "portal"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal"."drive" ADD CONSTRAINT "drive_key_id_driver_key_id_fk" FOREIGN KEY ("key_id") REFERENCES "portal"."driver_key"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal"."driver_key" ADD CONSTRAINT "driver_key_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "portal"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "drive_open_idx" ON "portal"."drive" USING btree ("kart_id","requested_at") WHERE NOT "portal"."drive"."closed";--> statement-breakpoint
CREATE INDEX "drive_started_idx" ON "portal"."drive" USING btree ("started_at");--> statement-breakpoint
CREATE INDEX "drive_user_idx" ON "portal"."drive" USING btree ("user_id","started_at");--> statement-breakpoint
CREATE INDEX "driver_key_user_idx" ON "portal"."driver_key" USING btree ("user_id");