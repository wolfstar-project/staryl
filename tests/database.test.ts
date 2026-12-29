import type { Database } from "#lib/database";
import {
	createDatabase,
	getDatabaseErrorCode,
	SocialProviderName,
	TwitchSubscriptionType,
} from "#lib/database";
import { createSocialStore } from "#social/store";
import { createGuildSubscriptionWithinLimit } from "#twitch/subscriptions";
import { container } from "@wolfstar/http-framework";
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
		container.prisma = database;
	});
	afterAll(async () => {
		await database.$disconnect();
		await sql.end();
	});
	beforeEach(async () => {
		await sql.query(
			"TRUNCATE guild, social_source, twitch_subscriptions, social_connection, social_oauth_state RESTART IDENTITY CASCADE",
		);
	});

	const twitch = (streamerId: string) => ({
		create: {
			streamerId,
			subscriptionId: `sub-${streamerId}`,
			subscriptionType: TwitchSubscriptionType.StreamOnline,
		},
	});

	const follow = (channelId: bigint, target = "feed", guildId = Guild) =>
		database.guildSocialSubscription.create({
			data: {
				channelId,
				message: null,
				filters: {},
				seenItemIds: ["a"],
				guild: {
					connectOrCreate: {
						where: { id: guildId },
						create: { id: guildId },
					},
				},
				source: {
					connectOrCreate: {
						where: {
							provider_target: { provider: SocialProviderName.Rss, target },
						},
						create: {
							provider: SocialProviderName.Rss,
							target,
							displayName: `name of ${target}`,
							nextCheckAt: new Date(Date.now() - 1000),
						},
					},
				},
			},
			select: null,
		});

	it("stores a Twitch event under Twitch's own name and reads it back under ours", async () => {
		await createGuildSubscriptionWithinLimit(
			Guild,
			2n,
			"hello",
			twitch("10"),
			5,
		);

		expect(
			await value(
				'SELECT "subscriptionType"::text AS value FROM twitch_subscriptions',
			),
		).toBe("stream.online");
		const found = await database.twitchSubscription.findFirst({
			where: {
				streamerId: "10",
				subscriptionType: TwitchSubscriptionType.StreamOnline,
			},
			include: { guildSubscription: true },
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
			["1", "2", "3", "4", "5"].map((streamer) =>
				createGuildSubscriptionWithinLimit(
					Guild,
					2n,
					null,
					twitch(streamer),
					2,
				),
			),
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
		const mine = await database.guildSocialSubscription.findMany({
			where: { guildId: Guild, source: { provider: SocialProviderName.Rss } },
			include: { source: true },
			orderBy: { createdAt: "asc" },
		});
		expect(mine.map((row) => row.source.displayName)).toEqual([
			"name of feed",
			"name of feed",
		]);
		expect(
			await database.guildSocialSubscription.count({
				where: { guildId: Guild, source: { provider: SocialProviderName.X } },
			}),
		).toBe(0);
	});

	it("names a taken key and a missing row", async () => {
		await follow(1n);
		await follow(2n);
		const key = { guildId: Guild, channelId: 1n, sourceId: 1n };

		const taken = await database.guildSocialSubscription
			.update({
				where: { guildId_channelId_sourceId: key },
				data: { channelId: 2n },
			})
			.catch(getDatabaseErrorCode);
		const gone = await database.guildSocialSubscription
			.delete({
				where: { guildId_channelId_sourceId: { ...key, channelId: 7n } },
				select: null,
			})
			.catch(getDatabaseErrorCode);

		expect(taken).toBe("unique-violation");
		expect(gone).toBe("record-not-found");
	});

	it("moves a subscription and answers with the moved row", async () => {
		await follow(1n);

		const moved = await database.guildSocialSubscription.update({
			where: {
				guildId_channelId_sourceId: {
					guildId: Guild,
					channelId: 1n,
					sourceId: 1n,
				},
			},
			data: { channelId: 4n, message: undefined },
			include: { source: true },
		});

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

		const removed = await database.socialSource.deleteMany({
			where: { id: { in: [1n, 2n] }, subscriptions: { none: {} } },
		});

		expect(removed).toEqual({ count: 1 });
		expect(await value("SELECT target AS value FROM social_source")).toBe(
			"kept",
		);
	});

	it("keeps the guild's switch", async () => {
		const read = () =>
			database.guild.findUnique({
				where: { id: Guild },
				select: { notificationsEnabled: true },
			});
		const set = (notificationsEnabled: boolean) =>
			database.guild.upsert({
				where: { id: Guild },
				create: { id: Guild, notificationsEnabled },
				update: { notificationsEnabled },
				select: { id: true },
			});

		expect(await read()).toBeNull();
		await set(false);
		expect(await read()).toEqual({ notificationsEnabled: false });
		await set(true);
		expect(await read()).toEqual({ notificationsEnabled: true });
	});

	it("gives a token refresh to one process at a time", async () => {
		const key = { provider: SocialProviderName.TikTok, target: "1:2" };
		const data = {
			guildId: Guild,
			displayName: "name",
			credentials: "sealed",
			expiresAt: new Date(),
			refreshingUntil: null,
		};
		await database.socialConnection.upsert({
			where: { provider_target: key },
			create: { ...key, ...data },
			update: data,
		});
		const claim = () =>
			database.socialConnection.updateMany({
				where: {
					...key,
					credentials: "sealed",
					OR: [
						{ refreshingUntil: null },
						{ refreshingUntil: { lt: new Date() } },
					],
				},
				data: { refreshingUntil: new Date(Date.now() + 60_000) },
			});

		expect(await claim()).toEqual({ count: 1 });
		expect(await claim()).toEqual({ count: 0 });
	});

	it("consumes a connection state once, and only before it expires", async () => {
		const state = (id: string, expiresAt: Date) =>
			database.socialOAuthState.create({
				data: {
					id,
					provider: SocialProviderName.TikTok,
					guildId: Guild,
					channelId: 2n,
					userId: "3",
					filters: {},
					message: null,
					expiresAt,
				},
			});
		await state("live", new Date(Date.now() + 60_000));
		await state("old", new Date(Date.now() - 60_000));
		const consume = (id: string) =>
			database.socialOAuthState.deleteMany({
				where: { id, expiresAt: { gt: new Date() } },
			});

		expect(await consume("old")).toEqual({ count: 0 });
		expect(await consume("live")).toEqual({ count: 1 });
		expect(await consume("live")).toEqual({ count: 0 });
		expect(
			await database.socialOAuthState.deleteMany({
				where: { expiresAt: { lt: new Date() } },
			}),
		).toEqual({ count: 1 });
	});

	it("edits and removes a Twitch follow, then the row nobody uses", async () => {
		await createGuildSubscriptionWithinLimit(Guild, 2n, null, twitch("10"), 5);
		await createGuildSubscriptionWithinLimit(
			Guild,
			3n,
			null,
			{ connect: { id: 1n } },
			5,
		);
		const key = { guildId: Guild, channelId: 2n, subscriptionId: 1n };
		const where = { guildId_channelId_subscriptionId: key };

		await database.guildSubscription.update({
			where,
			data: { message: "hi" },
		});
		expect(
			await database.guildSubscription.findUnique({
				where,
				include: { twitchSubscription: true },
			}),
		).toMatchObject({
			message: "hi",
			twitchSubscription: { streamerId: "10" },
		});
		expect(
			await database.guildSubscription.count({ where: { guildId: Guild } }),
		).toBe(2);
		expect(
			await database.guildSubscription.findMany({
				where: { guildId: Guild, channelId: 3n },
				include: { twitchSubscription: true },
			}),
		).toMatchObject([
			{ twitchSubscription: { subscriptionType: "StreamOnline" } },
		]);

		expect(
			await database.twitchSubscription.updateMany({
				where: { subscriptionId: "sub-10" },
				data: { subscriptionId: "new", revokedReason: null },
			}),
		).toEqual({ count: 1 });
		await database.guildSubscription.delete({ where, select: null });
		await database.guildSubscription.delete({
			where: {
				guildId_channelId_subscriptionId: { ...key, channelId: 3n },
			},
			select: null,
		});
		await database.twitchSubscription.delete({
			where: { id: 1n },
			select: null,
		});
		expect(
			await database.twitchSubscription.findFirst({ where: { id: 1n } }),
		).toBeNull();
	});

	it("records a WebSub request against the channel it was made for", async () => {
		await follow(1n, "channel");
		const where = { provider: SocialProviderName.Rss, target: "channel" };
		const requestedAt = new Date();

		await database.socialSource.updateMany({
			where,
			data: { websubRequestedAt: requestedAt },
		});
		expect(await database.socialSource.count({ where })).toBe(1);
		expect(
			await database.socialSource.findUnique({
				where: { provider_target: where },
				select: { websubExpiresAt: true, websubRequestedAt: true },
			}),
		).toMatchObject({ websubRequestedAt: requestedAt });
		expect(
			await database.socialSource.updateMany({
				where: { ...where, websubRequestedAt: requestedAt },
				data: { websubRequestedAt: null },
			}),
		).toEqual({ count: 1 });
	});
});
