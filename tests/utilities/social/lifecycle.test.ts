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
const state = vi.hoisted(() => ({ saved: false }));
const provider = vi.hoisted(() => ({
	name: "YouTube",
	checkIntervalMs: 1000,
	supportedFilters: new Set(),
	getAuthRequirements: () => ({ satisfied: true, variables: [] }),
	validateTarget: vi.fn(),
	fetchLatest: vi.fn(),
	onSubscribed: vi.fn(),
}));
vi.mock("#social/registry", () => ({
	getSocialProvider: () => provider,
	SocialProviders: [provider],
}));
it("saves the baseline before a hub can verify the new source", async () => {
	state.saved = false;
	provider.validateTarget.mockResolvedValue(
		ok({ target: "channel", displayName: "Channel" }),
	);
	provider.fetchLatest.mockResolvedValue(
		ok({ _tag: "Items", items: [], state: null }),
	);
	provider.onSubscribed.mockImplementation(async () => {
		expect(state.saved).toBe(true);
		return ok(undefined);
	});
	container.prisma = { orm: {} } as never;
	database.countSocialSubscriptions.mockResolvedValue(0);
	database.fetchFirstSocialSubscription.mockResolvedValue(null);
	database.createSocialSubscription.mockImplementation(async () => {
		state.saved = true;
	});
	const result = await addSocialSubscription({
		guildId: 1n,
		channelId: 2n,
		providerName: "YouTube",
		input: "channel",
		message: null,
		filters: DefaultSocialFilters,
	});
	expect(result.isOk()).toBe(true);
	expect(provider.onSubscribed).toHaveBeenCalledWith("channel");
});
