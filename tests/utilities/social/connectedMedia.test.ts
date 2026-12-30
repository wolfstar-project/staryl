import type { ConnectedAccountApi } from "#social/connectedAccounts";
import { readConnectedMedia, sealSocialToken } from "#social/connectedAccounts";
import { err, ok } from "@sapphire/result";
import { container } from "@wolfstar/http-framework";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { database } from "../../helpers/database.ts";

vi.mock(
	"#lib/database/connections/storage",
	async () => (await import("../../helpers/database.ts")).connectionStorage,
);
const key = "ab".repeat(32);
const token = {
	accessToken: "current",
	refreshToken: "refresh",
	accountId: "42",
	displayName: "Creator",
	expiresAt: Date.now() + 3600000,
};
const client: ConnectedAccountApi = {
	name: "Instagram",
	configured: true,
	redirectUri: "https://example.com/callback",
	refreshWindowMs: 7 * 86400000,
	authorize: () => "",
	exchange: vi.fn(),
	refresh: vi.fn(),
	media: vi.fn(),
};
beforeEach(() => {
	vi.resetAllMocks();
	vi.stubEnv("SOCIAL_TOKEN_KEY", key);
	container.prisma = { orm: {} } as never;
	database.fetchSocialConnection.mockResolvedValue({
		provider: "Instagram",
		target: "1:42",
		credentials: sealSocialToken(token, key),
	});
	database.claimSocialConnectionRefresh.mockResolvedValue(1);
	database.updateSocialConnections.mockResolvedValue(1);
	vi.mocked(client.refresh).mockResolvedValue(err({ _tag: "Unavailable" }));
	vi.mocked(client.media).mockResolvedValue(ok([]));
});
afterEach(() => vi.unstubAllEnvs());
it("continues reading with a valid token after a transient refresh failure", async () => {
	expect((await readConnectedMedia(client, "1:42")).isOk()).toBe(true);
	expect(client.media).toHaveBeenCalledWith(token);
});
it("continues reading while another worker owns the refresh lease", async () => {
	database.claimSocialConnectionRefresh.mockResolvedValue(0);
	expect((await readConnectedMedia(client, "1:42")).isOk()).toBe(true);
	expect(client.refresh).not.toHaveBeenCalled();
	expect(client.media).toHaveBeenCalledWith(token);
});
it("surfaces refresh failure once the current token has expired", async () => {
	database.fetchSocialConnection.mockResolvedValue({
		provider: "Instagram",
		target: "1:42",
		credentials: sealSocialToken({ ...token, expiresAt: 0 }, key),
	});
	vi.mocked(client.refresh).mockResolvedValue(err({ _tag: "AuthFailed" }));
	expect((await readConnectedMedia(client, "1:42")).unwrapErr()).toEqual({
		_tag: "AuthFailed",
	});
	expect(client.media).not.toHaveBeenCalled();
});
it("treats lost keys and corrupt envelopes as a reconnection problem", async () => {
	vi.stubEnv("SOCIAL_TOKEN_KEY", "cd".repeat(32));
	expect((await readConnectedMedia(client, "1:42")).unwrapErr()).toEqual({
		_tag: "AuthFailed",
	});
	expect(client.refresh).not.toHaveBeenCalled();
	expect(client.media).not.toHaveBeenCalled();
});
it("does not deliver with an expired token whose refresh was superseded", async () => {
	database.fetchSocialConnection.mockResolvedValue({
		provider: "Instagram",
		target: "1:42",
		credentials: sealSocialToken({ ...token, expiresAt: 0 }, key),
	});
	database.claimSocialConnectionRefresh.mockResolvedValue(1);
	database.updateSocialConnections.mockResolvedValue(0);
	vi.mocked(client.refresh).mockResolvedValue(
		ok({ ...token, accessToken: "renewed" }),
	);
	expect((await readConnectedMedia(client, "1:42")).unwrapErr()).toEqual({
		_tag: "AuthFailed",
	});
	expect(client.media).not.toHaveBeenCalled();
});
