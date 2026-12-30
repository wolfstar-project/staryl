import { handleSubscriptionRevoked } from "#twitch/revocations";
import { container } from "@wolfstar/http-framework";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { database } from "../helpers/database.ts";

vi.mock(
	"#lib/database/guild/storage",
	async () => (await import("../helpers/database.ts")).guildStorage,
);
vi.mock(
	"#lib/database/twitch/storage",
	async () => (await import("../helpers/database.ts")).twitchStorage,
);
vi.mock(
	"#lib/database/social/storage",
	async () => (await import("../helpers/database.ts")).socialStorage,
);
vi.mock(
	"#lib/database/connections/storage",
	async () => (await import("../helpers/database.ts")).connectionStorage,
);

vi.mock("@wolfstar/twitch-helpers", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("@wolfstar/twitch-helpers")>();
	return {
		...actual,
		addEventSubscription: vi.fn(),
		areTwitchEventSubCredentialsSet: vi.fn(),
		removeEventSubscription: vi.fn(),
	};
});

const {
	addEventSubscription,
	areTwitchEventSubCredentialsSet,
	removeEventSubscription,
} = await import("@wolfstar/twitch-helpers");

const Stored = {
	id: 1n,
	streamerId: "123",
	subscriptionId: "old",
	subscriptionType: "StreamOnline",
};

beforeEach(() => {
	vi.clearAllMocks();
	container.prisma = { orm: {} } as never;
	vi.mocked(areTwitchEventSubCredentialsSet).mockReturnValue(true);
	database.fetchTwitchSubscription.mockResolvedValue(Stored);
	database.updateTwitchSubscriptions.mockResolvedValue(1);
	vi.spyOn(container.logger, "error").mockImplementation(() => undefined);
});

const revoke = (status = "notification_failures_exceeded") =>
	handleSubscriptionRevoked({ id: "old", status });

describe("handleSubscriptionRevoked", () => {
	it("asks for the subscription again and stores the new id", async () => {
		vi.mocked(addEventSubscription).mockResolvedValue({ id: "new" } as never);

		expect(await revoke()).toBe("renewed");
		expect(addEventSubscription).toHaveBeenCalledWith("123", "stream.online");
		expect(database.updateTwitchSubscriptions).toHaveBeenCalledWith(
			expect.anything(),
			"old",
			{ subscriptionId: "new", revokedReason: null },
		);
	});

	it("does not leave an orphan behind when the renewal cannot be stored", async () => {
		vi.mocked(addEventSubscription).mockResolvedValue({ id: "new" } as never);
		database.updateTwitchSubscriptions.mockRejectedValueOnce(new Error("down"));

		expect(await revoke()).toBe("recorded");
		expect(removeEventSubscription).toHaveBeenCalledWith("new");
		expect(database.updateTwitchSubscriptions).toHaveBeenLastCalledWith(
			expect.anything(),
			"old",
			{ revokedReason: "notification_failures_exceeded" },
		);
	});

	it("removes the replacement when the row vanished during the renewal", async () => {
		vi.mocked(addEventSubscription).mockResolvedValue({ id: "new" } as never);
		database.updateTwitchSubscriptions.mockResolvedValue(0);

		expect(await revoke()).toBe("recorded");
		expect(removeEventSubscription).toHaveBeenCalledWith("new");
	});

	it("records the reason when Twitch refuses", async () => {
		vi.mocked(addEventSubscription).mockRejectedValue(new Error("nope"));

		expect(await revoke()).toBe("recorded");
		expect(database.updateTwitchSubscriptions).toHaveBeenCalledWith(
			expect.anything(),
			"old",
			{ revokedReason: "notification_failures_exceeded" },
		);
	});

	it("does not try again for a streamer who deleted their account", async () => {
		expect(await revoke("user_removed")).toBe("recorded");
		expect(addEventSubscription).not.toHaveBeenCalled();
	});

	it("records the reason when EventSub cannot be used at all", async () => {
		vi.mocked(areTwitchEventSubCredentialsSet).mockReturnValue(false);

		expect(await revoke()).toBe("recorded");
		expect(addEventSubscription).not.toHaveBeenCalled();
	});

	it("ignores a subscription it does not know", async () => {
		database.fetchTwitchSubscription.mockResolvedValue(null);

		expect(await revoke()).toBe("ignored");
		expect(database.updateTwitchSubscriptions).not.toHaveBeenCalled();
	});
});
