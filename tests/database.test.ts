import type { Database } from "#lib/database";
import {
	claimSocialConnectionRefresh,
	consumeOAuthState,
	countGuildSubscriptions,
	countSocialSources,
	countSocialSubscriptions,
	createDatabase,
	createGuildSubscriptionWithinLimit,
	createOAuthState,
	createSocialSubscription,
	deleteExpiredOAuthStates,
	deleteGuildSubscription,
	deleteOrphanedSocialSources,
	deleteSocialSubscription,
	deleteTwitchSubscription,
	fetchGuildSubscription,
	fetchGuildSubscriptions,
	fetchNotificationsEnabled,
	fetchSocialSubscriptions,
	fetchTwitchSubscription,
	fetchWebSubLease,
	getDatabaseErrorCode,
	saveSocialConnection,
	setNotificationsEnabled,
	SocialProviderName,
	TwitchSubscriptionType,
	updateGuildSubscription,
	updateSocialSources,
	updateSocialSubscription,
	updateTwitchSubscriptions,
} from "#lib/database";
import { createSocialStore } from "#social/store";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

// Runs against a real Postgres whose schema `prisma db update` applied. It empties every table,
// so the URL must name a database kept for tests.
const Url = process.env["DATABASE_TEST_URL"];
const Guild = 1n;

describe.skipIf(!Url)("database on Postgres", () => {
	let database: Database;
	let sql: Client;
	const value = async (query: string) =>
		(await sql.query<{ value: unknown }>(query)).rows[0]?.value;

	beforeAll(async () => {
		sql = new Client({ connectionString: Url });
		await sql.connect();
		database = createDatabase(Url!);
	});
	afterAll(async () => {
		await database.close();
		await sql.end();
	});
	beforeEach(async () => {
		await sql.query(
			"TRUNCATE guild, social_source, twitch_subscriptions, social_connection, social_oauth_state RESTART IDENTITY CASCADE",
		);
	});

	const addTwitch = (channelId: bigint, streamerId: string, limit = 5) =>
		createGuildSubscriptionWithinLimit(
			database,
			{
				guildId: Guild,
				channelId,
				twitchSubscription: {
					streamerId,
					subscriptionId: `sub-${streamerId}`,
					subscriptionType: TwitchSubscriptionType.StreamOnline,
				},
			},
			limit,
		);

	const follow = (channelId: bigint, target = "feed", guildId = Guild) =>
		createSocialSubscription(database, {
			guildId,
			channelId,
			message: null,
			filters: {},
			seenItemIds: ["a"],
			source: {
				provider: SocialProviderName.Rss,
				target,
				displayName: `name of ${target}`,
				nextCheckAt: new Date(Date.now() - 1000),
			},
		});

	it("stores a Twitch event under Twitch's own name and reads it back under ours", async () => {
		await createGuildSubscriptionWithinLimit(
			database,
			{
				guildId: Guild,
				channelId: 2n,
				message: "hello",
				twitchSubscription: {
					streamerId: "10",
					subscriptionId: "sub-10",
					subscriptionType: TwitchSubscriptionType.StreamOnline,
				},
			},
			5,
		);

		expect(
			await value(
				'SELECT "subscriptionType"::text AS value FROM twitch_subscriptions',
			),
		).toBe("stream.online");
		const found = await fetchTwitchSubscription(database.orm, {
			streamerId: "10",
			subscriptionType: TwitchSubscriptionType.StreamOnline,
		});
		expect(found?.subscriptionType).toBe("StreamOnline");
		expect(found?.guildSubscription).toMatchObject([
			{
				channelId: 2n,
				message: "hello",
				guild: { notificationsEnabled: true },
			},
		]);
	});

	it("holds the limit when adds run at once, leaving no unused Twitch row", async () => {
		const added = await Promise.all(
			["1", "2", "3", "4", "5"].map((streamer) => addTwitch(2n, streamer, 2)),
		);

		expect(added.filter(Boolean)).toHaveLength(2);
		expect(
			await value("SELECT count(*)::int AS value FROM twitch_subscriptions"),
		).toBe(2);
	});

	it("shares one source between follows made at once, without renaming it", async () => {
		await Promise.all([follow(1n), follow(2n), follow(3n, "feed", 9n)]);

		expect(
			await value("SELECT count(*)::int AS value FROM social_source"),
		).toBe(1);
		const mine = await fetchSocialSubscriptions(
			database.orm,
			{ guildId: Guild, source: { provider: SocialProviderName.Rss } },
			{ oldestFirst: true },
		);
		expect(mine.map((row) => row.source.displayName)).toEqual([
			"name of feed",
			"name of feed",
		]);
		expect(
			await countSocialSubscriptions(database.orm, {
				guildId: Guild,
				source: { provider: SocialProviderName.X },
			}),
		).toBe(0);
	});

	it("names a taken key and a missing row", async () => {
		await follow(1n);
		await follow(2n);
		const key = { guildId: Guild, channelId: 1n, sourceId: 1n };

		const taken = await updateSocialSubscription(database.orm, key, {
			channelId: 2n,
		}).catch(getDatabaseErrorCode);
		const gone = await deleteSocialSubscription(database.orm, {
			...key,
			channelId: 7n,
		}).catch(getDatabaseErrorCode);

		expect(taken).toBe("unique-violation");
		expect(gone).toBe("record-not-found");
	});

	it("moves a subscription and answers with the moved row", async () => {
		await follow(1n);

		const moved = await updateSocialSubscription(
			database.orm,
			{ guildId: Guild, channelId: 1n, sourceId: 1n },
			{ channelId: 4n, message: undefined },
		);

		expect(moved).toMatchObject({
			channelId: 4n,
			seenItemIds: ["a"],
			source: { target: "feed" },
		});
	});

	it("lets one process claim a due source, and lists requested ones first", async () => {
		await follow(1n, "old");
		await follow(1n, "asked");
		await sql.query(
			"UPDATE social_source SET check_requested = true, next_check_at = now() + interval '1 day' WHERE target = 'asked'",
		);
		await sql.query(
			"INSERT INTO social_source (provider, target, display_name, next_check_at) VALUES ('Rss', 'unfollowed', 'x', now() - interval '1 day')",
		);
		const store = createSocialStore(database);
		const due = () =>
			store.findDueSources(SocialProviderName.Rss, new Date(), 10);

		const [first, second] = await due();
		expect([first?.target, second?.target]).toEqual(["asked", "old"]);
		expect(first?.subscriptions[0]?.guild.notificationsEnabled).toBe(true);

		const lease = new Date(Date.now() + 60_000);
		expect(await store.claimSource(first!, lease)).toBe(true);
		expect(await store.claimSource(first!, lease)).toBe(false);
		expect((await due()).map((source) => source.target)).toEqual(["old"]);

		await store.recordCheck(first!.id, lease, {
			lastCheckedAt: new Date(),
			nextCheckAt: new Date(Date.now() + 60_000),
			lastFailure: null,
			failureCount: 0,
			state: { etag: "1" },
		});
		await store.deferSource(first!.id, new Date(), true);
		expect(
			await value(
				"SELECT state IS NULL AND claimed_until IS NULL AS value FROM social_source WHERE target = 'asked'",
			),
		).toBe(true);
	});

	it("removes only the sources nothing follows", async () => {
		await follow(1n, "kept");
		await sql.query(
			"INSERT INTO social_source (provider, target, display_name, next_check_at) VALUES ('Rss', 'orphan', 'x', now())",
		);

		const removed = await deleteOrphanedSocialSources(database.orm, [1n, 2n]);

		expect(removed).toBe(1);
		expect(await value("SELECT target AS value FROM social_source")).toBe(
			"kept",
		);
	});

	it("keeps the guild's switch", async () => {
		const read = () => fetchNotificationsEnabled(database.orm, Guild);

		expect(await read()).toBe(true);
		expect(await setNotificationsEnabled(database, Guild, false)).toBe(true);
		expect(await read()).toBe(false);
		expect(await setNotificationsEnabled(database, Guild, true)).toBe(false);
		expect(await read()).toBe(true);
	});

	it("gives a token refresh to one process at a time", async () => {
		const key = { provider: SocialProviderName.TikTok, target: "1:2" };
		await saveSocialConnection(database.orm, key, {
			guildId: Guild,
			displayName: "name",
			credentials: "sealed",
			expiresAt: new Date(),
			refreshingUntil: null,
		});
		const claim = () =>
			claimSocialConnectionRefresh(
				database.orm,
				{ ...key, credentials: "sealed" },
				new Date(Date.now() + 60_000),
				new Date(),
			);

		expect(await claim()).toBe(1);
		expect(await claim()).toBe(0);
	});

	it("consumes a connection state once, and only before it expires", async () => {
		const state = (id: string, expiresAt: Date) =>
			createOAuthState(database.orm, {
				id,
				provider: SocialProviderName.TikTok,
				guildId: Guild,
				channelId: 2n,
				userId: "3",
				filters: {},
				message: null,
				expiresAt,
			});
		await state("live", new Date(Date.now() + 60_000));
		await state("old", new Date(Date.now() - 60_000));
		const consume = (id: string) =>
			consumeOAuthState(database.orm, id, new Date());

		expect(await consume("old")).toBe(0);
		expect(await consume("live")).toBe(1);
		expect(await consume("live")).toBe(0);
		expect(await deleteExpiredOAuthStates(database.orm, new Date())).toBe(1);
	});

	it("edits and removes a Twitch follow, then the row nobody uses", async () => {
		await addTwitch(2n, "10");
		await createGuildSubscriptionWithinLimit(
			database,
			{ guildId: Guild, channelId: 3n, twitchSubscription: { id: 1n } },
			5,
		);
		const key = { guildId: Guild, channelId: 2n, subscriptionId: 1n };

		await updateGuildSubscription(database.orm, key, { message: "hi" });
		expect(await fetchGuildSubscription(database.orm, key)).toMatchObject({
			message: "hi",
			twitchSubscription: { streamerId: "10" },
		});
		expect(await countGuildSubscriptions(database.orm, Guild)).toBe(2);
		expect(
			await fetchGuildSubscriptions(database.orm, Guild, { channelId: 3n }),
		).toMatchObject([
			{ twitchSubscription: { subscriptionType: "StreamOnline" } },
		]);

		expect(
			await updateTwitchSubscriptions(database.orm, "sub-10", {
				subscriptionId: "new",
				revokedReason: null,
			}),
		).toBe(1);
		await deleteGuildSubscription(database.orm, key);
		await deleteGuildSubscription(database.orm, { ...key, channelId: 3n });
		await deleteTwitchSubscription(database.orm, 1n);
		expect(await fetchTwitchSubscription(database.orm, { id: 1n })).toBeNull();
	});

	it("records a WebSub request against the channel it was made for", async () => {
		await follow(1n, "channel");
		const where = { provider: SocialProviderName.Rss, target: "channel" };
		const requestedAt = new Date();

		await updateSocialSources(database.orm, where, {
			websubRequestedAt: requestedAt,
		});
		expect(await countSocialSources(database.orm, where)).toBe(1);
		expect(await fetchWebSubLease(database.orm, where)).toMatchObject({
			websubRequestedAt: requestedAt,
		});
		expect(
			await updateSocialSources(
				database.orm,
				{ ...where, websubRequestedAt: requestedAt },
				{ websubRequestedAt: null },
			),
		).toBe(1);
	});
});
