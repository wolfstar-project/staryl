import {
	defineConfig,
	postgres15,
	postgresDriver,
} from "@prisma/orm-postgres/config";
import { setup as envRun } from "@wolfstar/env-utilities";
import { definePrismaConfig } from "prisma/config";

envRun(new URL("./src/.env", import.meta.url));

export default definePrismaConfig({
	orm: defineConfig({
		contract: {
			path: "src/contract.prisma",
			// The oldest PostgreSQL a deployed database runs:
			requiredCapabilities: [...postgres15, ...postgresDriver],
		},
		output: "src/generated/prisma",
		db: {
			// The CLI changes the schema, which a pooler in transaction mode cannot be trusted with:
			// production reaches Postgres through PgBouncer, so it sets a direct URL for the CLI.
			// `contract emit` needs no URL, so a missing one only fails the commands that connect.
			connection:
				process.env["DATABASE_DIRECT_URL"] || process.env["DATABASE_URL"] || "",
		},
	}),
});
