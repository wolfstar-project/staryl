import type { Database } from "#lib/database";
import { createDatabase } from "#lib/database";
import { envParseString } from "@wolfstar/env-utilities";
import { container } from "@wolfstar/http-framework";

// No default: a missing URL stops the boot instead of reaching for a database that is not there.
container.prisma = createDatabase(envParseString("DATABASE_URL"));

declare module "@sapphire/pieces" {
	interface Container {
		prisma: Database;
	}
}
