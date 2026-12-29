import type { Scalars } from "@prisma/orm-postgres/components/runtime";
/**
 * The data access of the bot, over Prisma 8.
 *
 * It offers only the operations the bot makes, each with the shape it asks for, so a test can back
 * the whole database with plain stubs. Add an operation here before a caller needs a new one.
 */
import type { Contract, Models } from "../generated/prisma/contract.d.ts";
import { and, or } from "@prisma/orm-postgres/orm-client";
import postgres from "@prisma/orm-postgres/runtime";
import { contractFromJson } from "@prisma/orm-postgres/static";
import contractJson from "../generated/prisma/contract.json" with { type: "json" };

// oxlint-disable-next-line no-redeclare -- one name for the values and their type
export const SocialProviderName = {
	TikTok: "TikTok",
	Instagram: "Instagram",
	X: "X",
	Rss: "Rss",
	Reddit: "Reddit",
	Bluesky: "Bluesky",
	Mastodon: "Mastodon",
	YouTube: "YouTube",
	TwitchVideos: "TwitchVideos",
	TwitchClips: "TwitchClips",
} as const;
export type SocialProviderName =
	(typeof SocialProviderName)[keyof typeof SocialProviderName];

// oxlint-disable-next-line no-redeclare -- one name for the values and their type
export const TwitchSubscriptionType = {
	StreamOnline: "StreamOnline",
	StreamOffline: "StreamOffline",
} as const;
export type TwitchSubscriptionType =
	(typeof TwitchSubscriptionType)[keyof typeof TwitchSubscriptionType];

// The column stores Twitch's own event names; the bot and the guild API use the names above.
const StoredTwitchTypes = {
	StreamOnline: "stream.online",
	StreamOffline: "stream.offline",
} as const;

// The contract brands bounded text (`Varchar<200>`); the bot reads and writes plain strings.
type PlainText<V> = V extends { readonly __varcharLength: number } ? string : V;
type Row<Model> = { [K in keyof Scalars<Model>]: PlainText<Scalars<Model>[K]> };

export type SocialFailure = NonNullable<
	Row<Models.public_SocialSource>["lastFailure"]
>;
export type SocialDeliveryError = NonNullable<
	Row<Models.public_GuildSocialSubscription>["deliveryError"]
>;
export type JsonValue = Row<Models.public_SocialSource>["state"];
export type InputJsonValue = NonNullable<JsonValue>;

export type SocialSource = Row<Models.public_SocialSource>;
export type SocialConnection = Row<Models.public_SocialConnection>;
export type SocialOAuthState = Row<Models.public_SocialOAuthState>;
export type GuildSocialSubscription = Omit<
	Row<Models.public_GuildSocialSubscription>,
	"seenItemIds"
> & { seenItemIds: string[] };
export type GuildSubscription = Row<Models.public_GuildSubscription>;
export type TwitchSubscription = Omit<
	Row<Models.public_TwitchSubscription>,
	"subscriptionType"
> & { subscriptionType: TwitchSubscriptionType };

type NotificationSwitch = { guild: { notificationsEnabled: boolean } };
type GuildSubscriptionWithTwitch = GuildSubscription & {
	twitchSubscription: TwitchSubscription;
};
type TwitchSubscriptionWithGuilds = TwitchSubscription & {
	/** Empty unless the read asked for them. */
	guildSubscription: (GuildSubscription & NotificationSwitch)[];
};
type GuildSocialSubscriptionWithSource = GuildSocialSubscription & {
	source: SocialSource;
};
type SocialSourceWithSubscriptions = SocialSource & {
	subscriptions: (GuildSocialSubscription & NotificationSwitch)[];
};

/**
 * A write the database refused for a reason a caller answers: `unique-violation` when the row's key
 * is taken, `record-not-found` when the row to change is gone.
 */
export type DatabaseErrorCode = "unique-violation" | "record-not-found";

export function getDatabaseErrorCode(error: unknown): DatabaseErrorCode | null {
	if (typeof error !== "object" || error === null) return null;
	const { code, sqlState } = error as { code?: unknown; sqlState?: unknown };
	if (code === "record-not-found") return code;
	return code === "unique-violation" || sqlState === "23505"
		? "unique-violation"
		: null;
}

function assertFound<T>(row: T | null): T {
	if (row !== null) return row;
	throw Object.assign(new Error("The row to change does not exist"), {
		code: "record-not-found" satisfies DatabaseErrorCode,
	});
}

type Client = ReturnType<typeof createClient>;
type Transaction = Parameters<Parameters<Client["transaction"]>[0]>[0];
/** What a query runs on: the client, or an open transaction. */
type Runner = Pick<Client, "orm"> | Transaction;

/** Runs `work` atomically: in the open transaction, or in one of its own. */
type Atomic = <T>(work: (transaction: Transaction) => Promise<T>) => Promise<T>;

export interface GuildSubscriptionKey {
	guildId: bigint;
	channelId: bigint;
	subscriptionId: bigint;
}

export interface SocialRowKey {
	guildId: bigint;
	channelId: bigint;
	sourceId: bigint;
}

export interface SocialSourceKey {
	provider: SocialProviderName;
	target: string;
}

type Unique<T> = { where: T };
type SocialSourceFilter = Partial<
	Pick<
		SocialSource,
		| "id"
		| "provider"
		| "target"
		| "claimedUntil"
		| "lastCheckedAt"
		| "websubRequestedAt"
	>
>;
type ConnectOrCreateGuild = {
	connectOrCreate: { where: { id: bigint }; create: { id: bigint } };
};

export interface GuildSubscriptionCreateData {
	channelId: bigint;
	message?: string;
	guild: ConnectOrCreateGuild;
	twitchSubscription:
		| { connect: { id: bigint } }
		| {
				create: {
					streamerId: string;
					subscriptionId: string;
					subscriptionType: TwitchSubscriptionType;
				};
		  };
}
export type TwitchSubscriptionNestedInput =
	GuildSubscriptionCreateData["twitchSubscription"];

export interface GuildSocialSubscriptionCreateData {
	channelId: bigint;
	message: string | null;
	filters: InputJsonValue;
	seenItemIds: string[];
	guild: ConnectOrCreateGuild;
	source: {
		connectOrCreate: {
			where: { provider_target: SocialSourceKey };
			create: SocialSourceKey & {
				displayName: string;
				state?: InputJsonValue;
				nextCheckAt: Date;
			};
		};
	};
}

export interface SocialSubscriptionWhere {
	guildId: bigint;
	channelId?: bigint;
	source?: Partial<SocialSourceKey>;
}

/** Drops the keys a caller left `undefined`, which mean "do not touch" and not "clear". */
function defined<T extends object>(data: T) {
	return Object.fromEntries(
		Object.entries(data).filter(([, value]) => value !== undefined),
	) as T;
}

/** Equality on each named field, `null` meaning the column is empty. */
function equals<T extends object>(filter: T) {
	return filter as { [K in keyof T]: Exclude<T[K], undefined> };
}

function toSubscription<
	T extends Scalars<Models.public_GuildSocialSubscription>,
>(row: T) {
	const seenItemIds = (row.seenItemIds ?? []).filter((id) => id !== null);
	return { ...row, seenItemIds } as Omit<T, "seenItemIds"> & {
		seenItemIds: string[];
	};
}

function toTwitchSubscription<
	T extends Scalars<Models.public_TwitchSubscription>,
>(row: T) {
	const subscriptionType: TwitchSubscriptionType =
		row.subscriptionType === StoredTwitchTypes.StreamOnline
			? TwitchSubscriptionType.StreamOnline
			: TwitchSubscriptionType.StreamOffline;
	return { ...row, subscriptionType } as Omit<T, "subscriptionType"> & {
		subscriptionType: TwitchSubscriptionType;
	};
}

function createOperations(runner: Runner, atomic: Atomic) {
	const orm = () => runner.orm.public;
	const ensureGuild = (transaction: Transaction, { id }: { id: bigint }) =>
		transaction.orm.public.Guild.upsert({ create: { id }, update: {} });

	const socialSubscriptions = (where: SocialSubscriptionWhere) => {
		const { source, ...columns } = where;
		const rows = orm().GuildSocialSubscription.where(equals(columns));
		return source === undefined
			? rows
			: rows.where((row) => row.source.some(equals(source)));
	};
	const socialSubscription = (key: SocialRowKey) =>
		orm().GuildSocialSubscription.where(key);
	const readSocialSubscription = async (
		key: SocialRowKey,
	): Promise<GuildSocialSubscriptionWithSource | null> => {
		const row = await socialSubscription(key).include("source").first();
		return row && toSubscription({ ...row, source: row.source! });
	};

	const guildSubscription = (key: GuildSubscriptionKey) =>
		orm().GuildSubscription.where(key);
	const withTwitch = <
		T extends {
			twitchSubscription: Scalars<Models.public_TwitchSubscription> | null;
		},
	>(
		row: T,
	): GuildSubscriptionWithTwitch => ({
		...(row as unknown as GuildSubscriptionWithTwitch),
		// The foreign key is not null, so the row always has one.
		twitchSubscription: toTwitchSubscription(row.twitchSubscription!),
	});

	const socialSources = (where: SocialSourceFilter) =>
		orm().SocialSource.where(equals(where));

	return {
		guild: {
			findUnique: ({
				where,
			}: Unique<{ id: bigint }> & {
				select: { notificationsEnabled: true };
			}) => orm().Guild.where(where).select("notificationsEnabled").first(),
			upsert: ({
				create,
				update,
			}: Unique<{ id: bigint }> & {
				create: { id: bigint; notificationsEnabled: boolean };
				update: { notificationsEnabled: boolean };
				select: { id: true };
			}) => orm().Guild.upsert({ create, update }),
		},

		guildSubscription: {
			count: async ({ where }: Unique<{ guildId: bigint }>) => {
				const { total } = await orm()
					.GuildSubscription.where(where)
					.aggregate((aggregate) => ({ total: aggregate.count() }));
				return total;
			},
			findMany: async ({
				where,
				orderBy,
			}: Unique<{ guildId: bigint; channelId?: bigint }> & {
				include: { twitchSubscription: true };
				orderBy?: { subscriptionId: "asc" };
			}): Promise<GuildSubscriptionWithTwitch[]> => {
				const rows = orm()
					.GuildSubscription.where(equals(where))
					.include("twitchSubscription");
				const found = await (orderBy
					? rows.orderBy((row) => row.subscriptionId.asc()).all()
					: rows.all());
				return found.map(withTwitch);
			},
			findUnique: async ({
				where,
			}: Unique<{ guildId_channelId_subscriptionId: GuildSubscriptionKey }> & {
				include: { twitchSubscription: true };
			}): Promise<GuildSubscriptionWithTwitch | null> => {
				const row = await guildSubscription(
					where.guildId_channelId_subscriptionId,
				)
					.include("twitchSubscription")
					.first();
				return row && withTwitch(row);
			},
			create: ({ data }: { data: GuildSubscriptionCreateData; select: null }) =>
				atomic(async (transaction) => {
					const { channelId, message, guild, twitchSubscription } = data;
					const { id: guildId } = guild.connectOrCreate.create;
					await ensureGuild(transaction, guild.connectOrCreate.create);
					let subscriptionId: bigint;
					if ("connect" in twitchSubscription) {
						subscriptionId = twitchSubscription.connect.id;
					} else {
						const { subscriptionType, ...shared } = twitchSubscription.create;
						const created =
							await transaction.orm.public.TwitchSubscription.create({
								...shared,
								subscriptionType: StoredTwitchTypes[subscriptionType],
							});
						subscriptionId = created.id;
					}
					await transaction.orm.public.GuildSubscription.create(
						defined({ guildId, channelId, message, subscriptionId }),
					);
				}),
			update: async ({
				where,
				data,
			}: Unique<{ guildId_channelId_subscriptionId: GuildSubscriptionKey }> & {
				data: { channelId?: bigint; message?: string | null };
			}): Promise<GuildSubscription> => {
				const key = where.guildId_channelId_subscriptionId;
				const changes = defined(data);
				const rows = guildSubscription(key);
				// An edit with nothing to change still answers with the row.
				return assertFound(
					Object.keys(changes).length === 0
						? await rows.first()
						: await rows.updateFirst(changes),
				);
			},
			delete: async ({
				where,
			}: Unique<{ guildId_channelId_subscriptionId: GuildSubscriptionKey }> & {
				select: null;
			}) => {
				assertFound(
					await guildSubscription(
						where.guildId_channelId_subscriptionId,
					).deleteFirst(),
				);
			},
		},

		twitchSubscription: {
			findFirst: async ({
				where,
				include,
			}: Unique<{
				id?: bigint;
				streamerId?: string;
				subscriptionId?: string;
				subscriptionType?: TwitchSubscriptionType;
			}> & {
				include?: {
					guildSubscription:
						| true
						| {
								include: { guild: { select: { notificationsEnabled: true } } };
						  };
				};
			}): Promise<TwitchSubscriptionWithGuilds | null> => {
				const { subscriptionType, ...columns } = where;
				const row = await orm()
					.TwitchSubscription.where(
						equals(
							defined({
								...columns,
								subscriptionType:
									subscriptionType && StoredTwitchTypes[subscriptionType],
							}),
						),
					)
					.include("guildSubscription", (rows) =>
						// Small enough to read with the guild's switch whether or not it is asked for.
						rows.include("guild", (guild) =>
							guild.select("notificationsEnabled"),
						),
					)
					.first();
				if (!row) return null;
				const { guildSubscription: entries, ...subscription } = row;
				const followers = (include ? entries : []).map((entry) => ({
					...entry,
					guild: entry.guild!,
				}));
				return {
					...toTwitchSubscription(subscription),
					guildSubscription: followers,
				};
			},
			create: async ({
				data,
			}: {
				data: {
					streamerId: string;
					subscriptionId: string;
					subscriptionType: TwitchSubscriptionType;
				};
				select: null;
			}) => {
				const { subscriptionType, ...columns } = data;
				await orm().TwitchSubscription.create({
					...columns,
					subscriptionType: StoredTwitchTypes[subscriptionType],
				});
			},
			delete: async ({ where }: Unique<{ id: bigint }> & { select: null }) => {
				assertFound(await orm().TwitchSubscription.where(where).deleteFirst());
			},
			updateMany: async ({
				where,
				data,
			}: Unique<{ subscriptionId: string }> & {
				data: { subscriptionId?: string; revokedReason: string | null };
			}) => ({
				count: await orm()
					.TwitchSubscription.where(where)
					.updateAndCount(defined(data)),
			}),
		},

		guildSocialSubscription: {
			count: async ({ where }: Unique<SocialSubscriptionWhere>) => {
				const { total } = await socialSubscriptions(where).aggregate(
					(aggregate) => ({ total: aggregate.count() }),
				);
				return total;
			},
			findMany: async ({
				where,
				orderBy,
			}: Unique<SocialSubscriptionWhere> & {
				include: { source: true };
				orderBy?: { createdAt: "asc" };
			}): Promise<GuildSocialSubscriptionWithSource[]> => {
				const rows = socialSubscriptions(where).include("source");
				const found = await (orderBy
					? rows.orderBy((row) => row.createdAt.asc()).all()
					: rows.all());
				return found.map((row) =>
					toSubscription({ ...row, source: row.source! }),
				);
			},
			findFirst: async ({
				where,
			}: Unique<SocialSubscriptionWhere>): Promise<GuildSocialSubscription | null> => {
				const row = await socialSubscriptions(where).first();
				return row && toSubscription(row);
			},
			findUnique: async ({
				where,
			}: Unique<{ guildId_channelId_sourceId: SocialRowKey }> & {
				include: { source: true };
			}) => readSocialSubscription(where.guildId_channelId_sourceId),
			create: ({
				data,
			}: {
				data: GuildSocialSubscriptionCreateData;
				select: null;
			}) =>
				atomic(async (transaction) => {
					const { guild, source, ...columns } = data;
					const { id: guildId } = guild.connectOrCreate.create;
					await ensureGuild(transaction, guild.connectOrCreate.create);
					// An existing source stays as it is, and two adds at once share one row.
					const { id: sourceId } =
						await transaction.orm.public.SocialSource.upsert({
							create: defined(source.connectOrCreate.create),
							update: {},
							conflictOn: ["provider", "target"] as never,
						});
					await transaction.orm.public.GuildSocialSubscription.create({
						...columns,
						guildId,
						sourceId,
					});
				}),
			update: async ({
				where,
				data,
			}: Unique<{ guildId_channelId_sourceId: SocialRowKey }> & {
				data: {
					channelId?: bigint;
					message?: string | null;
					deliveryError?: SocialDeliveryError | null;
				};
				include?: { source: true };
			}): Promise<GuildSocialSubscriptionWithSource> => {
				const key = where.guildId_channelId_sourceId;
				const changes = defined(data);
				if (Object.keys(changes).length > 0) {
					assertFound(await socialSubscription(key).updateFirst(changes));
				}
				return assertFound(
					await readSocialSubscription({
						...key,
						channelId: data.channelId ?? key.channelId,
					}),
				);
			},
			updateMany: async ({
				where,
				data,
			}: Unique<SocialRowKey> & {
				data: {
					lastNotifiedId?: string;
					seenItemIds?: string[];
					deliveryError?: SocialDeliveryError | null;
				};
			}) => ({
				count: await socialSubscription(where).updateAndCount(defined(data)),
			}),
			delete: async ({
				where,
			}: Unique<{ guildId_channelId_sourceId: SocialRowKey }> & {
				select: null;
			}) => {
				assertFound(
					await socialSubscription(
						where.guildId_channelId_sourceId,
					).deleteFirst(),
				);
			},
		},

		socialSource: {
			/**
			 * The sources somebody follows that are due, or were asked for, and that no process is
			 * checking: requested ones first, then the most overdue.
			 */
			findDue: async (
				provider: SocialProviderName,
				now: Date,
				limit: number,
			): Promise<SocialSourceWithSubscriptions[]> => {
				const rows = await orm()
					.SocialSource.where({ provider })
					.where((source) => source.subscriptions.some())
					.where((source) =>
						and(
							or(source.nextCheckAt.lte(now), source.checkRequested.eq(true)),
							or(source.claimedUntil.isNull(), source.claimedUntil.lte(now)),
						),
					)
					.include("subscriptions", (subscriptions) =>
						subscriptions.include("guild", (guild) =>
							guild.select("notificationsEnabled"),
						),
					)
					.orderBy([
						// A boolean has no order of its own in the ORM, so it is ordered as a number.
						(source, { fns }) =>
							fns.raw`${source.checkRequested}::int`
								.returns("pg/int4@1")
								.desc(),
						(source) => source.nextCheckAt.asc(),
					])
					.limit(limit)
					.all();
				return rows.map((row) => ({
					...row,
					subscriptions: row.subscriptions.map((subscription) =>
						toSubscription({ ...subscription, guild: subscription.guild! }),
					),
				}));
			},
			findUnique: ({
				where,
			}: Unique<{ provider_target: SocialSourceKey }> & {
				select: { websubExpiresAt: true; websubRequestedAt: true };
			}) =>
				socialSources(where.provider_target)
					.select("websubExpiresAt", "websubRequestedAt")
					.first(),
			count: async ({ where }: Unique<SocialSourceKey>) => {
				const { total } = await socialSources(where).aggregate((aggregate) => ({
					total: aggregate.count(),
				}));
				return total;
			},
			updateMany: async ({
				where,
				data,
			}: Unique<SocialSourceFilter> & {
				data: Partial<Omit<SocialSource, "id">>;
			}) => ({
				count: await socialSources(where).updateAndCount(defined(data)),
			}),
			/** Removes the named sources that nothing follows anymore. */
			deleteMany: async ({
				where,
			}: Unique<{
				id: { in: bigint[] };
				subscriptions: { none: Record<string, never> };
			}>) => ({
				count: await orm()
					.SocialSource.where((source) => source.id.in(where.id.in))
					.where((source) => source.subscriptions.none())
					.deleteAndCount(),
			}),
		},

		socialConnection: {
			findUnique: ({
				where,
			}: Unique<{
				provider_target: SocialSourceKey;
			}>): Promise<SocialConnection | null> =>
				orm().SocialConnection.where(where.provider_target).first(),
			upsert: ({
				create,
				update,
			}: Unique<{ provider_target: SocialSourceKey }> & {
				create: Omit<SocialConnection, "refreshingUntil"> & {
					refreshingUntil: Date | null;
				};
				update: Partial<Omit<SocialConnection, "provider" | "target">>;
			}) => orm().SocialConnection.upsert({ create, update }),
			updateMany: async ({
				where,
				data,
			}: Unique<
				SocialSourceKey & {
					credentials?: string;
					refreshingUntil?: Date;
					OR?: [{ refreshingUntil: null }, { refreshingUntil: { lt: Date } }];
				}
			> & {
				data: Partial<Omit<SocialConnection, "provider" | "target">>;
			}) => {
				const { OR, ...columns } = where;
				let rows = orm().SocialConnection.where(equals(columns));
				if (OR) {
					const { lt } = OR[1].refreshingUntil;
					rows = rows.where((row) =>
						or(row.refreshingUntil.isNull(), row.refreshingUntil.lt(lt)),
					);
				}
				return { count: await rows.updateAndCount(defined(data)) };
			},
		},

		socialOAuthState: {
			findUnique: ({
				where,
			}: Unique<{ id: string }>): Promise<SocialOAuthState | null> =>
				orm().SocialOAuthState.where(where).first(),
			create: ({
				data,
			}: {
				data: Omit<SocialOAuthState, "filters"> & { filters: InputJsonValue };
			}) => orm().SocialOAuthState.create(data),
			/** Removes the expired states, or consumes one that has not expired. */
			deleteMany: async ({
				where,
			}: Unique<{ id?: string; expiresAt: { lt?: Date; gt?: Date } }>) => {
				const { id, expiresAt } = where;
				let rows = orm().SocialOAuthState.where((row) =>
					expiresAt.lt
						? row.expiresAt.lt(expiresAt.lt)
						: row.expiresAt.gt(expiresAt.gt!),
				);
				if (id !== undefined) rows = rows.where({ id });
				return { count: await rows.deleteAndCount() };
			},
		},
	};
}

type Operations = ReturnType<typeof createOperations>;

export type TransactionClient = Operations & {
	/** Holds a lock on the guild until the transaction ends, across every process of the bot. */
	lockGuild(guildId: bigint): Promise<void>;
};

export type Database = Operations & {
	$transaction<T>(
		work: (transaction: TransactionClient) => Promise<T>,
	): Promise<T>;
	$disconnect(): Promise<void>;
};

function createClient(url: string) {
	return postgres({
		url,
		contract: contractFromJson<Contract>(contractJson),
	});
}

export function createDatabase(url: string): Database {
	const client = createClient(url);
	const atomic: Atomic = (work) => client.transaction(work);
	return {
		...createOperations(client, atomic),
		$transaction: (work) =>
			client.transaction((transaction) =>
				work({
					...createOperations(transaction, (inner) => inner(transaction)),
					async lockGuild(guildId) {
						await transaction.query(
							transaction.raw
								.sql`SELECT 1 AS "locked" FROM pg_advisory_xact_lock(${guildId})`
								.returnsRow({ locked: "pg/int4@1" })
								.build(),
						);
					},
				}),
			),
		$disconnect: () => client.close(),
	};
}
