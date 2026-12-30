import type {
	Database,
	GuildSubscription,
	GuildSubscriptionKey,
	GuildSubscriptionWithTwitch,
	Orm,
	TwitchSubscription,
	TwitchSubscriptionType,
	TwitchSubscriptionWithGuilds,
} from "#lib/database/types";
import type { Scalars } from "@prisma/orm-postgres/components/runtime";
import type { Models } from "../../../generated/prisma/contract.d.ts";
import { defined, equals } from "#lib/database/columns";
import { assertFound } from "#lib/database/errors";
import { ensureGuild, lockGuild } from "#lib/database/guild/storage";

// The column stores Twitch's own event names; the bot and the guild API use `TwitchSubscriptionType`.
const StoredTwitchTypes = {
	StreamOnline: "stream.online",
	StreamOffline: "stream.offline",
} as const;

/** The shared subscription a guild one points at: an existing row, or a new one. */
export type TwitchSubscriptionReference =
	| { id: bigint }
	| {
			streamerId: string;
			subscriptionId: string;
			subscriptionType: TwitchSubscriptionType;
	  };

export interface GuildSubscriptionCreateData {
	guildId: bigint;
	channelId: bigint;
	message?: string;
	twitchSubscription: TwitchSubscriptionReference;
}

function toTwitchSubscription<
	T extends Scalars<Models.public_TwitchSubscription>,
>(row: T) {
	const subscriptionType: TwitchSubscriptionType =
		row.subscriptionType === StoredTwitchTypes.StreamOnline
			? "StreamOnline"
			: "StreamOffline";
	return { ...row, subscriptionType } as Omit<T, "subscriptionType"> & {
		subscriptionType: TwitchSubscriptionType;
	};
}

function toGuildSubscriptionWithTwitch<
	T extends {
		twitchSubscription: Scalars<Models.public_TwitchSubscription> | null;
	},
>(row: T): GuildSubscriptionWithTwitch {
	return {
		...(row as unknown as GuildSubscriptionWithTwitch),
		// The foreign key is not null, so the row always has one.
		twitchSubscription: toTwitchSubscription(row.twitchSubscription!),
	};
}

export async function countGuildSubscriptions(orm: Orm, guildId: bigint) {
	const { total } = await orm.public.GuildSubscription.where({
		guildId,
	}).aggregate((aggregate) => ({ total: aggregate.count() }));
	return total;
}

/** The guild's subscriptions, or one channel's, ordered by their shared row when asked. */
export async function fetchGuildSubscriptions(
	orm: Orm,
	guildId: bigint,
	options: { channelId?: bigint; ordered?: boolean } = {},
): Promise<GuildSubscriptionWithTwitch[]> {
	const { channelId, ordered = false } = options;
	const rows = orm.public.GuildSubscription.where(
		equals(defined({ guildId, channelId })),
	).include("twitchSubscription");
	const found = await (ordered
		? rows.orderBy((row) => row.subscriptionId.asc()).all()
		: rows.all());
	return found.map(toGuildSubscriptionWithTwitch);
}

export async function fetchGuildSubscription(
	orm: Orm,
	key: GuildSubscriptionKey,
): Promise<GuildSubscriptionWithTwitch | null> {
	const row = await orm.public.GuildSubscription.where(key)
		.include("twitchSubscription")
		.first();
	return row && toGuildSubscriptionWithTwitch(row);
}

/** Stores a guild subscription. Runs on `tx.orm`: it writes up to three tables. */
export async function createGuildSubscription(
	orm: Orm,
	data: GuildSubscriptionCreateData,
) {
	const { guildId, channelId, message, twitchSubscription } = data;
	await ensureGuild(orm, guildId);
	let subscriptionId: bigint;
	if ("id" in twitchSubscription) {
		subscriptionId = twitchSubscription.id;
	} else {
		const { subscriptionType, ...shared } = twitchSubscription;
		const created = await orm.public.TwitchSubscription.create({
			...shared,
			subscriptionType: StoredTwitchTypes[subscriptionType],
		});
		subscriptionId = created.id;
	}
	await orm.public.GuildSubscription.create(
		defined({ guildId, channelId, message, subscriptionId }),
	);
}

/**
 * Stores a guild subscription and, in the same write, connects or creates its shared
 * `TwitchSubscription`, unless the guild already has `limit` Twitch live notifications. The
 * count and the insert share a lock on the guild, so adds running at once cannot each see room
 * for one more and overshoot the limit together. Answers whether it inserted.
 */
export function createGuildSubscriptionWithinLimit(
	db: Database,
	data: GuildSubscriptionCreateData,
	limit: number,
) {
	return db.transaction(async (tx) => {
		await lockGuild(tx, data.guildId);
		if ((await countGuildSubscriptions(tx.orm, data.guildId)) >= limit)
			return false;

		await createGuildSubscription(tx.orm, data);
		return true;
	});
}

export async function updateGuildSubscription(
	orm: Orm,
	key: GuildSubscriptionKey,
	data: { channelId?: bigint; message?: string | null },
): Promise<GuildSubscription> {
	const changes = defined(data);
	const rows = orm.public.GuildSubscription.where(key);
	// An edit with nothing to change still answers with the row.
	return assertFound(
		Object.keys(changes).length === 0
			? await rows.first()
			: await rows.updateFirst(changes),
	);
}

export async function deleteGuildSubscription(
	orm: Orm,
	key: GuildSubscriptionKey,
) {
	assertFound(await orm.public.GuildSubscription.where(key).deleteFirst());
}

/** The first shared subscription that matches, with every guild subscription that points at it. */
export async function fetchTwitchSubscription(
	orm: Orm,
	where: {
		id?: bigint;
		streamerId?: string;
		subscriptionId?: string;
		subscriptionType?: TwitchSubscriptionType;
	},
): Promise<TwitchSubscriptionWithGuilds | null> {
	const { subscriptionType, ...columns } = where;
	const row = await orm.public.TwitchSubscription.where(
		equals(
			defined({
				...columns,
				subscriptionType:
					subscriptionType && StoredTwitchTypes[subscriptionType],
			}),
		),
	)
		.include("guildSubscription", (rows) =>
			rows.include("guild", (guild) => guild.select("notificationsEnabled")),
		)
		.first();
	if (!row) return null;
	const { guildSubscription: entries, ...subscription } = row;
	return {
		...toTwitchSubscription(subscription),
		guildSubscription: entries.map((entry) => ({
			...entry,
			guild: entry.guild!,
		})),
	};
}

export async function createTwitchSubscription(
	orm: Orm,
	data: Pick<
		TwitchSubscription,
		"streamerId" | "subscriptionId" | "subscriptionType"
	>,
) {
	const { subscriptionType, ...columns } = data;
	await orm.public.TwitchSubscription.create({
		...columns,
		subscriptionType: StoredTwitchTypes[subscriptionType],
	});
}

export async function deleteTwitchSubscription(orm: Orm, id: bigint) {
	assertFound(await orm.public.TwitchSubscription.where({ id }).deleteFirst());
}

/** Changes the rows of an EventSub subscription and answers how many there were. */
export function updateTwitchSubscriptions(
	orm: Orm,
	subscriptionId: string,
	data: { subscriptionId?: string; revokedReason: string | null },
) {
	return orm.public.TwitchSubscription.where({ subscriptionId }).updateAndCount(
		defined(data),
	);
}
