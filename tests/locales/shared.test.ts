import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("commands/shared locale", () => {
	it("defines the /info embed description that @wolfstar/shared-http-pieces leaves to the bot", () => {
		const shared = JSON.parse(
			readFileSync(
				new URL(
					"../../src/locales/en-US/commands/shared.json",
					import.meta.url,
				),
				"utf8",
			),
		) as Record<string, unknown>;

		expect(shared.infoEmbedDescription).toEqual(expect.any(String));
		expect(shared.infoEmbedDescription).not.toBe("");
	});
});
