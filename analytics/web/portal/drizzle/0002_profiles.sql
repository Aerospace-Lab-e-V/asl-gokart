CREATE TABLE "portal"."profile_picture" (
	"user_id" text PRIMARY KEY NOT NULL,
	"version" uuid NOT NULL,
	"webp" "bytea" NOT NULL,
	"kart_jpeg" "bytea" NOT NULL
);
--> statement-breakpoint
ALTER TABLE "portal"."user" ADD COLUMN "nickname" text;--> statement-breakpoint
ALTER TABLE "portal"."profile_picture" ADD CONSTRAINT "profile_picture_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "portal"."user"("id") ON DELETE cascade ON UPDATE no action;