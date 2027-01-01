import type { ConnectedAccountApi } from "#social/connectedAccounts";
import {
	finishSocialConnection,
	beginSocialConnection,
} from "#social/connectedAccounts";
import { DefaultSocialFilters } from "#social/filters";
import { err, ok } from "@sapphire/result";
import { container } from "@wolfstar/http-framework";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { database } from "../../helpers/database.ts";

vi.mock(
	"#lib/database/social/storage",
	async () => (await import("../../helpers/database.ts")).socialStorage,
);
vi.mock(
	"#lib/database/connections/storage",
	async () => (await import("../../helpers/database.ts")).connectionStorage,
);
const apiMock = vi.hoisted(() => ({
	guilds: { get: vi.fn(), getMember: vi.fn(), getRoles: vi.fn() },
	channels: { get: vi.fn() },
}));
const add = vi.hoisted(() => vi.fn());
vi.mock("#utils/discordApi", () => ({ api: () => apiMock }));
vi.mock("#social/subscriptions", () => ({ addSocialSubscription: add }));
const grant = {
	accessToken: "private-access-token",
	accountId: "42",
	displayName: "Creator",
	expiresAt: Date.now() + 100_000,
};
const client: ConnectedAccountApi = {
	name: "Instagram",
	configured: true,
	redirectUri: "https://example.com/callback",
	refreshWindowMs: 1000,
	authorize: () => "",
	exchange: vi.fn(),
	refresh: vi.fn(),
	media: vi.fn(),
};
const state = "ab".repeat(32);
const warn = vi.fn();
beforeEach(() => {
	vi.clearAllMocks();
	vi.stubEnv("SOCIAL_TOKEN_KEY", "cd".repeat(32));
	container.prisma = { orm: {} } as never;
	container.logger = { warn } as never;
	database.fetchOAuthState.mockResolvedValue({
		id: "hash",
		provider: "Instagram",
		guildId: 1n,
		channelId: 2n,
		userId: "manager",
		expiresAt: new Date(Date.now() + 60000),
		filters: { ...DefaultSocialFilters, includeKeywords: ["release"] },
		message: null,
	});
	database.consumeOAuthState.mockResolvedValue(1);
	database.fetchFirstSocialSubscription.mockResolvedValue(null);
	apiMock.channels.get.mockResolvedValue({ guild_id: "1" });
	apiMock.guilds.get.mockResolvedValue({ owner_id: "manager" });
	vi.mocked(client.exchange).mockResolvedValue(ok(grant));
	add.mockResolvedValue(ok({ displayName: "Creator" }));
});
afterEach(() => vi.unstubAllEnvs());
it("consumes authorization once and carries keyword filters to the new subscription", async () => {
	expect(await finishSocialConnection(client, state, "code")).toBe(true);
	expect(add).toHaveBeenCalledWith(
		expect.objectContaining({
			guildId: 1n,
			channelId: 2n,
			input: "1:42",
			filters: expect.objectContaining({ includeKeywords: ["release"] }),
		}),
	);
	expect(
		database.saveSocialConnection.mock.calls[0][2].credentials,
	).not.toContain("private-access-token");
});
it("refuses a replay before exchanging the code", async () => {
	database.consumeOAuthState.mockResolvedValue(0);
	expect(await finishSocialConnection(client, state, "code")).toBe(false);
	expect(client.exchange).not.toHaveBeenCalled();
});
it("rechecks Manage Server permission before accepting a grant", async () => {
	apiMock.guilds.get.mockResolvedValue({ owner_id: "someone-else" });
	apiMock.guilds.getMember.mockResolvedValue({ roles: [] });
	apiMock.guilds.getRoles.mockResolvedValue([]);
	expect(await finishSocialConnection(client, state, "code")).toBe(false);
	expect(client.exchange).not.toHaveBeenCalled();
});
it("rejects expired state without any token exchange", async () => {
	database.fetchOAuthState.mockResolvedValue({
		provider: "Instagram",
		expiresAt: new Date(0),
	});
	expect(await finishSocialConnection(client, state, "code")).toBe(false);
	expect(client.exchange).not.toHaveBeenCalled();
});

it("repairs an existing link even when the guild has no capacity for new subscriptions", async () => {
	database.fetchFirstSocialSubscription.mockResolvedValue({ sourceId: 42n });
	add.mockImplementation(() => {
		throw new Error("New-subscription quota must not apply to reconnection");
	});
	expect(await finishSocialConnection(client, state, "code")).toBe(true);
	expect(add).not.toHaveBeenCalled();
	expect(database.updateSocialSources).toHaveBeenCalledWith(
		expect.anything(),
		{ provider: "Instagram", target: "1:42" },
		{ checkRequested: true },
	);
});
it.each(["configuration", "channel", "permission"])(
	"refuses an invalid begin flow: %s",
	async (reason) => {
		const candidate = { ...client, configured: reason !== "configuration" };
		if (reason === "channel")
			apiMock.channels.get.mockResolvedValue({ guild_id: "other" });
		if (reason === "permission") {
			apiMock.guilds.get.mockResolvedValue({ owner_id: "other" });
			apiMock.guilds.getMember.mockResolvedValue({ roles: [] });
			apiMock.guilds.getRoles.mockResolvedValue([]);
		}
		const result = await beginSocialConnection(candidate, 1n, 2n, "manager");
		expect(result.unwrapErr()).toBe(
			reason === "configuration" ? "NotConfigured" : "Denied",
		);
		expect(database.createOAuthState).not.toHaveBeenCalled();
	},
);
it("stores only a hash of a new OAuth state and includes the selected channel", async () => {
	const authorize = vi.fn((issued) => `https://example.com/?state=${issued}`);
	const result = await beginSocialConnection(
		{ ...client, authorize },
		1n,
		2n,
		"manager",
	);
	const raw = new URL(result.unwrap()).searchParams.get("state");
	expect(database.createOAuthState.mock.calls[0][1]).toMatchObject({
		guildId: 1n,
		channelId: 2n,
	});
	expect(database.createOAuthState.mock.calls[0][1].id).not.toBe(raw);
});
it("logs which step refused the connection, without the code or the state", async () => {
	vi.mocked(client.exchange).mockResolvedValue(err({ _tag: "AuthFailed" }));
	expect(await finishSocialConnection(client, state, "private-code")).toBe(
		false,
	);
	expect(warn).toHaveBeenCalledExactlyOnceWith(
		"[social-oauth] Instagram connection refused: the code exchange failed (AuthFailed)",
	);
});
