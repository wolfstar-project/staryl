import type {
	InputJsonValue,
	Orm,
	SocialConnection,
	SocialOAuthState,
	SocialSourceKey,
} from "#lib/database/types";
import { defined, equals } from "#lib/database/columns";
import { or } from "@prisma/orm-postgres/orm-client";

export function fetchSocialConnection(
	orm: Orm,
	key: SocialSourceKey,
): Promise<SocialConnection | null> {
	return orm.public.SocialConnection.where(key).first();
}

/** Stores the credentials of a connected account, replacing the ones it had. */
export function saveSocialConnection(
	orm: Orm,
	key: SocialSourceKey,
	data: Omit<SocialConnection, "provider" | "target">,
) {
	return orm.public.SocialConnection.upsert({
		create: { ...key, ...data },
		update: data,
	});
}

/**
 * Takes the right to refresh the credentials until `lease`. Answers how many rows it took: none
 * when the credentials changed, or another process holds a lease that has not run out.
 */
export function claimSocialConnectionRefresh(
	orm: Orm,
	where: SocialSourceKey & { credentials: string },
	lease: Date,
	now: Date,
) {
	return orm.public.SocialConnection.where(where)
		.where((row) =>
			or(row.refreshingUntil.isNull(), row.refreshingUntil.lt(now)),
		)
		.updateAndCount({ refreshingUntil: lease });
}

/** Changes the connections that match and answers how many there were. */
export function updateSocialConnections(
	orm: Orm,
	where: SocialSourceKey & { credentials?: string; refreshingUntil?: Date },
	data: Partial<Omit<SocialConnection, "provider" | "target">>,
) {
	return orm.public.SocialConnection.where(equals(where)).updateAndCount(
		defined(data),
	);
}

export function fetchOAuthState(
	orm: Orm,
	id: string,
): Promise<SocialOAuthState | null> {
	return orm.public.SocialOAuthState.where({ id }).first();
}

export function createOAuthState(
	orm: Orm,
	data: Omit<SocialOAuthState, "filters"> & { filters: InputJsonValue },
) {
	return orm.public.SocialOAuthState.create(data);
}

export function deleteExpiredOAuthStates(orm: Orm, now: Date) {
	return orm.public.SocialOAuthState.where((row) =>
		row.expiresAt.lt(now),
	).deleteAndCount();
}

/** Uses a state up. Answers `0` when it had expired, or was used already. */
export function consumeOAuthState(orm: Orm, id: string, now: Date) {
	return orm.public.SocialOAuthState.where((row) => row.expiresAt.gt(now))
		.where({ id })
		.deleteAndCount();
}
