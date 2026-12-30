import type { createDatabase } from "#lib/database/client";
import type { Scalars } from "@prisma/orm-postgres/components/runtime";
import type { Contract, Models } from "../../generated/prisma/contract.d.ts";

export type { Contract, Models };

export type Database = ReturnType<typeof createDatabase>;
/** What a query runs on: `db.orm`, or `tx.orm` inside a transaction. */
export type Orm = Database["orm"];
export type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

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

export type NotificationSwitch = { guild: { notificationsEnabled: boolean } };
export type GuildSubscriptionWithTwitch = GuildSubscription & {
	twitchSubscription: TwitchSubscription;
};
export type TwitchSubscriptionWithGuilds = TwitchSubscription & {
	guildSubscription: (GuildSubscription & NotificationSwitch)[];
};
export type GuildSocialSubscriptionWithSource = GuildSocialSubscription & {
	source: SocialSource;
};
export type SocialSourceWithSubscriptions = SocialSource & {
	subscriptions: (GuildSocialSubscription & NotificationSwitch)[];
};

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
