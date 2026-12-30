import {
	countGuildSubscriptions,
	countSocialSubscriptions,
} from "#lib/database";
import { Result } from "@sapphire/result";
import { container } from "@wolfstar/http-framework";

/** Counts every notification configured by the server, including social subscriptions. */
export function getSettingsSubscriptionCount(guildId: bigint) {
	return Result.fromAsync(async () => {
		const counts = await Promise.all([
			countGuildSubscriptions(container.prisma.orm, guildId),
			countSocialSubscriptions(container.prisma.orm, { guildId }),
		]);
		return counts.reduce((total, count) => total + count, 0);
	});
}
