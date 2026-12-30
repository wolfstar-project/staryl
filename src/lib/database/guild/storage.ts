import type { Database, Orm, Transaction } from "#lib/database/types";

export function ensureGuild(orm: Orm, guildId: bigint) {
	return orm.public.Guild.upsert({ create: { id: guildId }, update: {} });
}

/** Holds a lock on the guild until the transaction ends, across every process of the bot. */
export async function lockGuild(tx: Transaction, guildId: bigint) {
	await tx.query(
		tx.raw.sql`SELECT 1 AS "locked" FROM pg_advisory_xact_lock(${guildId})`
			.returnsRow({ locked: "pg/int4@1" })
			.build(),
	);
}

export async function fetchNotificationsEnabled(orm: Orm, guildId: bigint) {
	const guild = await orm.public.Guild.where({ id: guildId })
		.select("notificationsEnabled")
		.first();
	// A guild has no row until its first subscription, and its notifications are on by default.
	return guild?.notificationsEnabled ?? true;
}

/**
 * Stores the switch and answers what it was, so a caller can tell a change from a repeat.
 *
 * The read and the write share a lock on the guild: two requests at once would otherwise both read
 * the same value, and both report a change only one of them made.
 */
export function setNotificationsEnabled(
	db: Database,
	guildId: bigint,
	enabled: boolean,
) {
	return db.transaction(async (tx) => {
		await lockGuild(tx, guildId);
		const previous = await fetchNotificationsEnabled(tx.orm, guildId);
		await tx.orm.public.Guild.upsert({
			create: { id: guildId, notificationsEnabled: enabled },
			update: { notificationsEnabled: enabled },
		});
		return previous;
	});
}
