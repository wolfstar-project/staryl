import { DefaultSocialFilters } from "#social/filters";
import { addSocialSubscription } from "#social/subscriptions";
import { ok } from "@sapphire/result";
import { container } from "@wolfstar/http-framework";
import { expect, it, vi } from "vitest";
import { database } from "../../helpers/database.ts";

vi.mock(
	"#lib/database/guild/storage",
	async () => (await import("../../helpers/database.ts")).guildStorage,
);
vi.mock(
	"#lib/database/social/storage",
	async () => (await import("../../helpers/database.ts")).socialStorage,
);
const provider = vi.hoisted(() => ({
	name: "X",
	checkIntervalMs: 1000,
	supportedFilters: new Set(),
	getAuthRequirements: () => ({ satisfied: true, variables: [] }),
	validateTarget: vi.fn(),
	fetchLatest: vi.fn(),
}));
vi.mock("#social/registry", () => ({
	getSocialProvider: () => provider,
	SocialProviders: [provider],
}));
it.each([
	["new-account", false],
	["first-account", true],
])(
	"enforces two distinct accounts inside the transaction: %s",
	async (target, allowed) => {
		vi.clearAllMocks();
		provider.validateTarget.mockResolvedValue(
			ok({ target, displayName: target }),
		);
		provider.fetchLatest.mockResolvedValue(
			ok({ _tag: "Items", items: [], state: null }),
		);
		container.prisma = {
			orm: {},
			transaction: vi.fn((callback) => callback({ orm: {} })),
		} as never;
		database.countSocialSubscriptions.mockResolvedValue(2);
		database.fetchFirstSocialSubscription.mockResolvedValue(null);
		// Nothing outside the transaction; two accounts once it holds the lock.
		database.fetchSocialSubscriptions
			.mockResolvedValueOnce([])
			.mockResolvedValue([
				{ source: { provider: "X", target: "first-account" } },
				{ source: { provider: "X", target: "second-account" } },
			]);
		const result = await addSocialSubscription({
			guildId: 1n,
			channelId: 2n,
			providerName: "X",
			input: target,
			message: null,
			filters: DefaultSocialFilters,
		});
		expect(result.isOk()).toBe(allowed);
		expect(database.createSocialSubscription).toHaveBeenCalledTimes(
			allowed ? 1 : 0,
		);
		if (!allowed)
			expect(result.unwrapErr()).toBe("commands/social:addXLimitReached");
	},
);

it("rejects a third X account before spending any paid API reads", async () => {
	vi.clearAllMocks();
	container.prisma = { orm: {} } as never;
	database.countSocialSubscriptions.mockResolvedValue(2);
	database.fetchSocialSubscriptions.mockResolvedValue([
		{ source: { target: "1", displayName: "@one" } },
		{ source: { target: "2", displayName: "@two" } },
	]);
	const result = await addSocialSubscription({
		guildId: 1n,
		channelId: 2n,
		providerName: "X",
		input: "@three",
		message: null,
		filters: DefaultSocialFilters,
	});
	expect(result.unwrapErr()).toBe("commands/social:addXLimitReached");
	expect(provider.validateTarget).not.toHaveBeenCalled();
	expect(provider.fetchLatest).not.toHaveBeenCalled();
});
it("resolves a reused handle instead of following its previous owner", async () => {
	vi.clearAllMocks();
	container.prisma = { orm: {} } as never;
	database.countSocialSubscriptions.mockResolvedValue(2);
	database.fetchSocialSubscriptions.mockResolvedValue([
		{ source: { target: "1", displayName: "@reused" } },
		{ source: { target: "2", displayName: "@two" } },
	]);
	provider.validateTarget.mockResolvedValue(
		ok({ target: "3", displayName: "@reused" }),
	);
	const result = await addSocialSubscription({
		guildId: 1n,
		channelId: 2n,
		providerName: "X",
		input: "@reused",
		message: null,
		filters: DefaultSocialFilters,
	});
	expect(result.unwrapErr()).toBe("commands/social:addXLimitReached");
	expect(provider.validateTarget).toHaveBeenCalledWith("@reused");
	expect(provider.fetchLatest).not.toHaveBeenCalled();
});
