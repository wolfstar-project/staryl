import type { Contract } from "../../generated/prisma/contract.d.ts";
import postgres from "@prisma/orm-postgres/runtime";
import { contractFromJson } from "@prisma/orm-postgres/static";
import contractJson from "../../generated/prisma/contract.json" with { type: "json" };

export function createDatabase(url: string) {
	return postgres({
		url,
		contract: contractFromJson<Contract>(contractJson),
	});
}
