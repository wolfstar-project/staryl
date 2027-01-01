import type {
	SocialProviderName,
	SocialConnection,
	InputJsonValue,
} from "#lib/database";
import type { SocialFilters } from "#social/filters";
import type { ProviderFailure, SocialItem } from "#social/provider";
import type { Result } from "@sapphire/result";
import {
	createCipheriv,
	createDecipheriv,
	randomBytes,
	createHash,
} from "node:crypto";
import {
	claimSocialConnectionRefresh,
	consumeOAuthState,
	createOAuthState,
	deleteExpiredOAuthStates,
	fetchFirstSocialSubscription,
	fetchOAuthState,
	fetchSocialConnection,
	saveSocialConnection,
	updateSocialConnections,
	updateSocialSources,
} from "#lib/database";
import { DefaultSocialFilters, parseSocialFilters } from "#social/filters";
import { api } from "#utils/discordApi";
import { err, ok, Result as Results } from "@sapphire/result";
import { cast } from "@sapphire/utilities";
import { container } from "@wolfstar/http-framework";
import { PermissionFlagsBits } from "discord-api-types/v10";

export interface ConnectedToken {
	accessToken: string;
	refreshToken?: string;
	accountId: string;
	displayName: string;
	expiresAt: number;
}
export interface ConnectedAccountApi {
	name: SocialProviderName;
	redirectUri: string;
	configured: boolean;
	refreshWindowMs: number;
	authorize(state: string): string;
	exchange(code: string): Promise<Result<ConnectedToken, ProviderFailure>>;
	refresh(
		token: ConnectedToken,
	): Promise<Result<ConnectedToken, ProviderFailure>>;
	media(token: ConnectedToken): Promise<Result<SocialItem[], ProviderFailure>>;
}

/** An authenticated encrypted envelope; swapping ciphertext or using the wrong key fails closed. */
export function sealSocialToken(token: ConnectedToken, key: string) {
	if (!/^[a-f\d]{64}$/i.test(key))
		throw new Error("SOCIAL_TOKEN_KEY must be 32 bytes in hex");
	const iv = randomBytes(12);
	const cipher = createCipheriv("aes-256-gcm", Buffer.from(key, "hex"), iv);
	const ciphertext = Buffer.concat([
		cipher.update(JSON.stringify(token)),
		cipher.final(),
	]);
	return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString(
		"base64",
	);
}
export function openSocialToken(envelope: string, key: string): ConnectedToken {
	const data = Buffer.from(envelope, "base64");
	const decipher = createDecipheriv(
		"aes-256-gcm",
		Buffer.from(key, "hex"),
		data.subarray(0, 12),
	);
	decipher.setAuthTag(data.subarray(12, 28));
	return JSON.parse(
		Buffer.concat([
			decipher.update(data.subarray(28)),
			decipher.final(),
		]).toString(),
	) as ConnectedToken;
}
const hashState = (state: string) =>
	createHash("sha256").update(state).digest("hex");

export async function canManageSocialGuild(guildId: string, userId: string) {
	const guild = await api().guilds.get(guildId);
	if (guild.owner_id === userId) return true;
	const [member, roles] = await Promise.all([
		api().guilds.getMember(guildId, userId),
		api().guilds.getRoles(guildId),
	]);
	const bits = roles
		.filter((role) => role.id === guildId || member.roles.includes(role.id))
		.reduce((permissions, role) => permissions | BigInt(role.permissions), 0n);
	return (
		(bits &
			(PermissionFlagsBits.ManageGuild | PermissionFlagsBits.Administrator)) !==
		0n
	);
}

export async function beginSocialConnection(
	client: ConnectedAccountApi,
	guildId: bigint,
	channelId: bigint,
	userId: string,
	filters: SocialFilters = DefaultSocialFilters,
	message: string | null = null,
): Promise<Result<string, "NotConfigured" | "Denied">> {
	if (
		!client.configured ||
		!/^[a-f\d]{64}$/i.test(process.env.SOCIAL_TOKEN_KEY ?? "")
	)
		return err("NotConfigured");
	const channel = await api().channels.get(String(channelId));
	if (!("guild_id" in channel) || channel.guild_id !== String(guildId))
		return err("Denied");
	if (!(await canManageSocialGuild(String(guildId), userId)))
		return err("Denied");
	const state = randomBytes(32).toString("hex");
	await deleteExpiredOAuthStates(container.prisma.orm, new Date());
	await createOAuthState(container.prisma.orm, {
		id: hashState(state),
		provider: client.name,
		guildId,
		channelId,
		userId,
		filters: cast<InputJsonValue>(filters),
		message,
		expiresAt: new Date(Date.now() + 600_000),
	});
	return ok(client.authorize(state));
}

/** The browser only hears that connecting failed, so the log keeps which step refused it. */
function refuseConnection(client: ConnectedAccountApi, reason: string) {
	container.logger.warn(
		`[social-oauth] ${client.name} connection refused: ${reason}`,
	);
	return false;
}

export async function finishSocialConnection(
	client: ConnectedAccountApi,
	state: string,
	code: string,
) {
	if (!client.configured)
		return refuseConnection(client, "the provider is not configured");
	if (!/^[a-f\d]{64}$/i.test(state))
		return refuseConnection(client, "the state is malformed");
	const pending = await fetchOAuthState(container.prisma.orm, hashState(state));
	if (
		!pending ||
		pending.provider !== client.name ||
		pending.expiresAt.getTime() <= Date.now()
	)
		return refuseConnection(client, "the state is unknown, used or expired");
	if (!(await canManageSocialGuild(String(pending.guildId), pending.userId)))
		return refuseConnection(client, "the member cannot manage the server");
	const consumed = await consumeOAuthState(
		container.prisma.orm,
		pending.id,
		new Date(),
	);
	if (consumed !== 1)
		return refuseConnection(client, "the state was already used");
	const grant = await client.exchange(code);
	if (grant.isErr())
		return refuseConnection(
			client,
			`the code exchange failed (${grant.unwrapErr()._tag})`,
		);
	const token = grant.unwrap();
	const target = `${pending.guildId}:${token.accountId}`;
	const data = {
		guildId: pending.guildId,
		displayName: token.displayName,
		credentials: sealSocialToken(token, process.env.SOCIAL_TOKEN_KEY!),
		expiresAt: new Date(token.expiresAt),
		refreshingUntil: null,
	};
	await saveSocialConnection(
		container.prisma.orm,
		{ provider: client.name, target },
		data,
	);

	const existing = await fetchFirstSocialSubscription(container.prisma.orm, {
		guildId: pending.guildId,
		channelId: pending.channelId,
		source: { provider: client.name, target },
	});
	if (!existing) {
		const { addSocialSubscription } = await import("#social/subscriptions");
		const added = await addSocialSubscription({
			guildId: pending.guildId,
			channelId: pending.channelId,
			providerName: client.name,
			input: target,
			message: pending.message,
			filters: parseSocialFilters(pending.filters),
		});
		if (added.isErr() && added.unwrapErr() !== "commands/social:addDuplicated")
			return refuseConnection(
				client,
				`the subscription was not added (${added.unwrapErr()})`,
			);
	}

	await updateSocialSources(
		container.prisma.orm,
		{ provider: client.name, target },
		{ checkRequested: true },
	);
	return true;
}

export async function readConnectedMedia(
	client: ConnectedAccountApi,
	target: string,
) {
	const connection = await fetchSocialConnection(container.prisma.orm, {
		provider: client.name,
		target,
	});
	if (!connection) return err<ProviderFailure>({ _tag: "AuthFailed" });

	const decrypted = Results.from(() =>
		openSocialToken(connection.credentials, process.env.SOCIAL_TOKEN_KEY!),
	);
	if (decrypted.isErr()) return err<ProviderFailure>({ _tag: "AuthFailed" });
	let token = decrypted.unwrap();
	if (token.expiresAt <= Date.now() + client.refreshWindowMs) {
		const refreshed = await refreshConnection(client, connection, token);
		if (refreshed.isOk()) token = refreshed.unwrap();
		else if (token.expiresAt <= Date.now()) return err(refreshed.unwrapErr());
		else
			container.logger.warn(
				`[social-oauth] ${client.name} refresh failed (${refreshed.unwrapErr()._tag}); using the current unexpired token`,
			);
	}

	return client.media(token);
}

async function refreshConnection(
	client: ConnectedAccountApi,
	connection: SocialConnection,
	token: ConnectedToken,
): Promise<Result<ConnectedToken, ProviderFailure>> {
	const where = {
		provider: connection.provider,
		target: connection.target,
		credentials: connection.credentials,
	};
	const lease = new Date(Date.now() + 60_000);
	const claimed = await claimSocialConnectionRefresh(
		container.prisma.orm,
		where,
		lease,
		new Date(),
	);
	if (claimed !== 1) return err({ _tag: "RateLimited", retryAfterMs: 60_000 });
	try {
		const refreshed = await client.refresh(token);
		if (refreshed.isErr()) return refreshed;
		const next = refreshed.unwrap();
		const saved = await updateSocialConnections(
			container.prisma.orm,
			{ ...where, refreshingUntil: lease },
			{
				credentials: sealSocialToken(next, process.env.SOCIAL_TOKEN_KEY!),
				expiresAt: new Date(next.expiresAt),
			},
		);
		return saved === 1 ? ok(next) : err({ _tag: "AuthFailed" });
	} finally {
		await updateSocialConnections(
			container.prisma.orm,
			{
				provider: connection.provider,
				target: connection.target,
				refreshingUntil: lease,
			},
			{ refreshingUntil: null },
		);
	}
}
