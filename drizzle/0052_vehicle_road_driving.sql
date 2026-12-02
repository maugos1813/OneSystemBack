CREATE TABLE "vehicle_road_hourly" (
	"vehicle_id" uuid NOT NULL,
	"hour" timestamp with time zone NOT NULL,
	"moving_s" double precision NOT NULL,
	"known_s" double precision NOT NULL,
	"over_s" double precision NOT NULL,
	"km" double precision NOT NULL,
	"known_km" double precision NOT NULL,
	"over_km" double precision NOT NULL,
	"toll_stations" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vehicle_road_hourly_vehicle_id_hour_pk" PRIMARY KEY("vehicle_id","hour")
);
--> statement-breakpoint
CREATE TABLE "vehicle_speeding_stretches" (
	"vehicle_id" uuid NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"lat" double precision NOT NULL,
	"lng" double precision NOT NULL,
	"peak_speed" integer NOT NULL,
	"limit_kmh" integer NOT NULL,
	"duration_s" integer NOT NULL,
	CONSTRAINT "vehicle_speeding_stretches_vehicle_id_started_at_pk" PRIMARY KEY("vehicle_id","started_at")
);
--> statement-breakpoint
ALTER TABLE "vehicle_road_hourly" ADD CONSTRAINT "vehicle_road_hourly_vehicle_id_vehicles_id_fk" FOREIGN KEY ("vehicle_id") REFERENCES "public"."vehicles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vehicle_speeding_stretches" ADD CONSTRAINT "vehicle_speeding_stretches_vehicle_id_vehicles_id_fk" FOREIGN KEY ("vehicle_id") REFERENCES "public"."vehicles"("id") ON DELETE cascade ON UPDATE no action;
