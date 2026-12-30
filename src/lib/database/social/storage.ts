import type {
	Database,
	GuildSocialSubscription,
	GuildSocialSubscriptionWithSource,
	InputJsonValue,
	Orm,
	SocialDeliveryError,
	SocialProviderName,
	SocialRowKey,
	SocialSource,
	SocialSourceKey,
	SocialSourceWithSubscriptions,
} from "#lib/database/types";
import type { Scalars } from "@prisma/orm-postgres/components/runtime";
import type { Models } from "../../../generated/prisma/contract.d.ts";
import { defined, equals } from "#lib/database/columns";
import { assertFound } from "#lib/database/errors";
import { ensureGuild, lockGuild } from "#lib/database/guild/storage";
import { and, or } from "@prisma/orm-postgres/orm-client";

export interface SocialSubscriptionWhere {
	guildId: bigint;
	channelId?: bigint;
	source?: Partial<SocialSourceKey>;
}

export type SocialSourceFilter = Partial<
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

export interface SocialSubscriptionCreateData {
	guildId: bigint;
	channelId: bigint;
	message: string | null;
	filters: InputJsonValue;
	seenItemIds: string[];
	/** Left as it is when the source is already followed. */
	source: SocialSourceKey & {
		displayName: string;
		state?: InputJsonValue;
		nextCheckAt: Date;
	};
}

function toSubscription<
	T extends Scalars<Models.public_GuildSocialSubscription>,
>(row: T) {
	const seenItemIds = (row.seenItemIds ?? []).filter((id) => id !== null);
	return { ...row, seenItemIds } as Omit<T, "seenItemIds"> & {
		seenItemIds: string[];
	};
}

function whereSubscriptions(orm: Orm, where: SocialSubscriptionWhere) {
	const { source, ...columns } = where;
	const rows = orm.public.GuildSocialSubscription.where(equals(columns));
	return source === undefined
		? rows
		: rows.where((row) => row.source.some(equals(source)));
}

export async function countSocialSubscriptions(
	orm: Orm,
	where: SocialSubscriptionWhere,
) {
	const { total } = await whereSubscriptions(orm, where).aggregate(
		(aggregate) => ({ total: aggregate.count() }),
	);
	return total;
}

export async function fetchSocialSubscriptions(
	orm: Orm,
	where: SocialSubscriptionWhere,
	options: { oldestFirst?: boolean } = {},
): Promise<GuildSocialSubscriptionWithSource[]> {
	const rows = whereSubscriptions(orm, where).include("source");
	const found = await (options.oldestFirst
		? rows.orderBy((row) => row.createdAt.asc()).all()
		: rows.all());
	return found.map((row) => toSubscription({ ...row, source: row.source! }));
}

export async function fetchFirstSocialSubscription(
	orm: Orm,
	where: SocialSubscriptionWhere,
): Promise<GuildSocialSubscription | null> {
	const row = await whereSubscriptions(orm, where).first();
	return row && toSubscription(row);
}

export async function fetchSocialSubscription(
	orm: Orm,
	key: SocialRowKey,
): Promise<GuildSocialSubscriptionWithSource | null> {
	const row = await orm.public.GuildSocialSubscription.where(key)
		.include("source")
		.first();
	return row && toSubscription({ ...row, source: row.source! });
}

async function insertSocialSubscription(
	orm: Orm,
	data: SocialSubscriptionCreateData,
) {
	const { source, ...columns } = data;
	await ensureGuild(orm, data.guildId);
	// An existing source stays as it is, and two adds at once share one row.
	const { id: sourceId } = await orm.public.SocialSource.upsert({
		create: defined(source),
		update: {},
		conflictOn: ["provider", "target"] as never,
	});
	await orm.public.GuildSocialSubscription.create({ ...columns, sourceId });
}

export function createSocialSubscription(
	db: Database,
	data: SocialSubscriptionCreateData,
) {
	return db.transaction((tx) => insertSocialSubscription(tx.orm, data));
}

/**
 * Stores a subscription unless `refuse` rejects what the guild already follows. The read and the
 * insert share a lock on the guild, so adds running at once cannot each see room for one more.
 * Answers with the refusal, or `null` once stored.
 */
export function createSocialSubscriptionUnless<Refusal>(
	db: Database,
	data: SocialSubscriptionCreateData,
	refuse: (existing: GuildSocialSubscriptionWithSource[]) => Refusal | null,
) {
	return db.transaction(async (tx) => {
		await lockGuild(tx, data.guildId);
		const refusal = refuse(
			await fetchSocialSubscriptions(tx.orm, { guildId: data.guildId }),
		);
		if (refusal !== null) return refusal;

		await insertSocialSubscription(tx.orm, data);
		return null;
	});
}

/** Edits a subscription and answers it with its source, under its new channel when it moved. */
export async function updateSocialSubscription(
	orm: Orm,
	key: SocialRowKey,
	data: {
		channelId?: bigint;
		message?: string | null;
		deliveryError?: SocialDeliveryError | null;
	},
): Promise<GuildSocialSubscriptionWithSource> {
	const changes = defined(data);
	if (Object.keys(changes).length > 0) {
		assertFound(
			await orm.public.GuildSocialSubscription.where(key).updateFirst(changes),
		);
	}
	return assertFound(
		await fetchSocialSubscription(orm, {
			...key,
			channelId: data.channelId ?? key.channelId,
		}),
	);
}

/** Records what a check delivered. A subscription removed in the meantime is not an error. */
export function updateSocialDelivery(
	orm: Orm,
	key: SocialRowKey,
	data: {
		lastNotifiedId?: string;
		seenItemIds?: string[];
		deliveryError?: SocialDeliveryError | null;
	},
) {
	return orm.public.GuildSocialSubscription.where(key).updateAndCount(
		defined(data),
	);
}

export async function deleteSocialSubscription(orm: Orm, key: SocialRowKey) {
	assertFound(
		await orm.public.GuildSocialSubscription.where(key).deleteFirst(),
	);
}

/**
 * The sources somebody follows that are due, or were asked for, and that no process is checking:
 * requested ones first, then the most overdue.
 */
export async function fetchDueSources(
	orm: Orm,
	provider: SocialProviderName,
	now: Date,
	limit: number,
): Promise<SocialSourceWithSubscriptions[]> {
	const rows = await orm.public.SocialSource.where({ provider })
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
				fns.raw`${source.checkRequested}::int`.returns("pg/int4@1").desc(),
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
}

export function fetchWebSubLease(orm: Orm, key: SocialSourceKey) {
	return orm.public.SocialSource.where(equals(key))
		.select("websubExpiresAt", "websubRequestedAt")
		.first();
}

export async function countSocialSources(orm: Orm, key: SocialSourceKey) {
	const { total } = await orm.public.SocialSource.where(equals(key)).aggregate(
		(aggregate) => ({ total: aggregate.count() }),
	);
	return total;
}

/** Changes the sources that match and answers how many there were. */
export function updateSocialSources(
	orm: Orm,
	where: SocialSourceFilter,
	data: Partial<Omit<SocialSource, "id">>,
) {
	return orm.public.SocialSource.where(equals(where)).updateAndCount(
		defined(data),
	);
}

/** Removes the named sources that nothing follows anymore. */
export function deleteOrphanedSocialSources(orm: Orm, ids: readonly bigint[]) {
	return orm.public.SocialSource.where((source) => source.id.in([...ids]))
		.where((source) => source.subscriptions.none())
		.deleteAndCount();
}
