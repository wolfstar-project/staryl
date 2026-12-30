/**
 * Stubs of every storage function of `#lib/database`. A test that stubs the database mocks the four
 * storage modules with them:
 *
 * ```ts
 * vi.mock("#lib/database/guild/storage", async () => (await import("../helpers/database.ts")).guildStorage);
 * ```
 *
 * The functions that run several queries under a transaction run them through the other stubs, so a
 * test sets what the database holds in one place. `database.test.ts` covers the real ones.
 */
import type {
	GuildSubscriptionCreateData,
	SocialSubscriptionCreateData,
} from "#lib/database";
import { vi } from "vitest";

export const guildStorage = {
	ensureGuild: vi.fn(),
	lockGuild: vi.fn(),
	fetchNotificationsEnabled: vi.fn(),
	setNotificationsEnabled: vi.fn(),
};

export const twitchStorage = {
	countGuildSubscriptions: vi.fn(),
	fetchGuildSubscriptions: vi.fn(),
	fetchGuildSubscription: vi.fn(),
	createGuildSubscription: vi.fn(),
	createGuildSubscriptionWithinLimit: vi.fn(
		async (_db: unknown, data: GuildSubscriptionCreateData, limit: number) => {
			await guildStorage.lockGuild(undefined, data.guildId);
			const count = await twitchStorage.countGuildSubscriptions(
				undefined,
				data.guildId,
			);
			if (count >= limit) return false;
			await twitchStorage.createGuildSubscription(_db, data);
			return true;
		},
	),
	updateGuildSubscription: vi.fn(),
	deleteGuildSubscription: vi.fn(),
	fetchTwitchSubscription: vi.fn(),
	createTwitchSubscription: vi.fn(),
	deleteTwitchSubscription: vi.fn(),
	updateTwitchSubscriptions: vi.fn(),
};

export const socialStorage = {
	countSocialSubscriptions: vi.fn(),
	fetchSocialSubscriptions: vi.fn(),
	fetchFirstSocialSubscription: vi.fn(),
	fetchSocialSubscription: vi.fn(),
	createSocialSubscription: vi.fn(),
	createSocialSubscriptionUnless: vi.fn(
		async (
			_db: unknown,
			data: SocialSubscriptionCreateData,
			refuse: (existing: unknown) => unknown,
		) => {
			await guildStorage.lockGuild(undefined, data.guildId);
			const refusal = refuse(
				await socialStorage.fetchSocialSubscriptions(undefined, {
					guildId: data.guildId,
				}),
			);
			if (refusal !== null) return refusal;
			await socialStorage.createSocialSubscription(_db, data);
			return null;
		},
	),
	updateSocialSubscription: vi.fn(),
	updateSocialDelivery: vi.fn(),
	deleteSocialSubscription: vi.fn(),
	fetchDueSources: vi.fn(),
	fetchWebSubLease: vi.fn(),
	countSocialSources: vi.fn(),
	updateSocialSources: vi.fn(),
	deleteOrphanedSocialSources: vi.fn(),
};

export const connectionStorage = {
	fetchSocialConnection: vi.fn(),
	saveSocialConnection: vi.fn(),
	claimSocialConnectionRefresh: vi.fn(),
	updateSocialConnections: vi.fn(),
	fetchOAuthState: vi.fn(),
	createOAuthState: vi.fn(),
	deleteExpiredOAuthStates: vi.fn(),
	consumeOAuthState: vi.fn(),
};

/** Every stub by its name, to set what a test reads and to check what it wrote. */
export const database = {
	...guildStorage,
	...twitchStorage,
	...socialStorage,
	...connectionStorage,
};
