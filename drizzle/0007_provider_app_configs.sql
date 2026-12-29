CREATE TABLE "provider_app_configs" (
	"provider" text PRIMARY KEY NOT NULL,
	"client_id" text NOT NULL,
	"client_secret_ciphertext" text NOT NULL,
	"api_key_ciphertext" text,
	"redirect_uri" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
