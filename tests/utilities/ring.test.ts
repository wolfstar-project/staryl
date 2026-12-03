import {
	DefaultLimits,
	isExperimentEligible,
	readGuildLimits,
	startExperiments,
	stopExperiments,
} from "#utils/ring";
import { container } from "@wolfstar/http-framework";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fetchMock = vi.fn();

function ringAnswers(status: number, body: unknown) {
	fetchMock.mockResolvedValue(
		new Response(JSON.stringify(body), {
			status,
			headers: { "content-type": "application/json" },
		}),
	);
}

describe("readGuildLimits", () => {
	beforeEach(() => {
		fetchMock.mockReset();
		vi.stubGlobal("fetch", fetchMock);
		vi.stubEnv("INTERNAL_RING_URL", "https://ring.test/guilds");
		vi.stubEnv("INTERNAL_RING_TOKEN", "ring-token");
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		vi.unstubAllEnvs();
	});

	it("gives a guild the free values when Ring is not set up", async () => {
		vi.stubEnv("INTERNAL_RING_URL", "");

		await expect(readGuildLimits(1n)).resolves.toStrictEqual(DefaultLimits);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("asks Ring for the guild with Staryl's token", async () => {
		ringAnswers(200, {
			maximumYouTubeSubscriptions: 20,
			maximumTwitchSubscriptions: 25,
			maximumRedditSubscriptions: 45,
		});

		await expect(readGuildLimits(737141877803057244n)).resolves.toStrictEqual({
			maximumYouTubeSubscriptions: 20,
			maximumTwitchSubscriptions: 25,
			maximumRedditSubscriptions: 45,
		});
		const [url, init] = fetchMock.mock.calls[0]!;
		expect(String(url)).toBe("https://ring.test/guilds/737141877803057244");
		expect(
			new Headers((init as RequestInit).headers).get("authorization"),
		).toBe("ring-token");
	});

	// A Ring from before the Reddit limit answers without it.
	it("fills a limit Ring does not send with its free value", async () => {
		ringAnswers(200, {
			maximumYouTubeSubscriptions: 20,
			maximumTwitchSubscriptions: "lots",
		});

		await expect(readGuildLimits(1n)).resolves.toStrictEqual({
			maximumYouTubeSubscriptions: 20,
			maximumTwitchSubscriptions: DefaultLimits.maximumTwitchSubscriptions,
			maximumRedditSubscriptions: DefaultLimits.maximumRedditSubscriptions,
		});
	});

	it.each([
		["answers null", () => ringAnswers(200, null)],
		["answers a list", () => ringAnswers(200, [20, 25])],
		["answers an error", () => ringAnswers(500, { success: false })],
		[
			"cannot be reached",
			() => fetchMock.mockRejectedValue(new TypeError("fetch failed")),
		],
	])("gives a guild the free values when Ring %s", async (_name, arrange) => {
		arrange();

		await expect(readGuildLimits(1n)).resolves.toStrictEqual(DefaultLimits);
	});
});

describe("the experiments of Ring", () => {
	const key = "20261203-staryl-social-example";
	const guild = 123456789012345678n;

	function snapshot(rollout: number) {
		return {
			version: 1,
			generatedAt: "2026-12-03T10:00:00.000Z",
			experiments: [
				{
					id: key,
					botId: "staryl",
					enabled: true,
					entityType: "GUILD",
					rollout,
					startDate: null,
					endDate: null,
					overrides: [],
				},
			],
		};
	}

	function ringSends(body: unknown) {
		const fetcher = vi.fn<typeof fetch>(
			async () =>
				new Response(JSON.stringify(body), {
					headers: { "content-type": "application/json" },
				}),
		);
		return fetcher;
	}

	beforeEach(() => {
		vi.stubEnv("INTERNAL_RING_URL", "https://ring.test/guilds");
		vi.stubEnv("INTERNAL_RING_TOKEN", "ring-token");
	});

	afterEach(() => {
		stopExperiments();
		vi.unstubAllEnvs();
	});

	it("is on for no guild when Ring is not set up", async () => {
		vi.stubEnv("INTERNAL_RING_URL", "");
		const fetcher = ringSends(snapshot(10_000));

		await startExperiments({ fetch: fetcher });

		expect(fetcher).not.toHaveBeenCalled();
		expect(isExperimentEligible(key, guild)).toBe(false);
	});

	it("is on for no guild, and does not throw, when the address of Ring is not a URL", async () => {
		vi.stubEnv("INTERNAL_RING_URL", "ring.test/guilds");
		const fetcher = ringSends(snapshot(10_000));
		const warn = vi.spyOn(container.logger, "warn");

		await expect(startExperiments({ fetch: fetcher })).resolves.toBeUndefined();

		expect(fetcher).not.toHaveBeenCalled();
		expect(warn).toHaveBeenCalledOnce();
		expect(isExperimentEligible(key, guild)).toBe(false);
		warn.mockRestore();
	});

	it("reads the snapshot of Staryl from the address of Ring, with Staryl's token", async () => {
		const fetcher = ringSends(snapshot(10_000));

		await startExperiments({ fetch: fetcher });

		const [url, init] = fetcher.mock.calls[0] ?? [];
		expect(String(url)).toBe(
			"https://ring.test/experiments/snapshot?botId=staryl",
		);
		expect(init?.headers).toMatchObject({ authorization: "ring-token" });
		expect(isExperimentEligible(key, guild)).toBe(true);
	});

	it("is off for a guild the experiment does not reach", async () => {
		await startExperiments({ fetch: ringSends(snapshot(0)) });

		expect(isExperimentEligible(key, guild)).toBe(false);
	});

	it("is off while Ring has never answered, and for an experiment it does not know", async () => {
		await startExperiments({
			fetch: vi.fn<typeof fetch>().mockRejectedValue(new Error("down")),
		});
		expect(isExperimentEligible(key, guild)).toBe(false);

		await startExperiments({ fetch: ringSends(snapshot(10_000)) });
		expect(isExperimentEligible("20261203-staryl-other", guild)).toBe(false);
	});
});
