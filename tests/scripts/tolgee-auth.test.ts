import { describe, expect, it } from "vitest";
import {
	hasBrowserLoginOnly,
	resolveTolgeeApiKey,
	tolgeeConfigDir,
} from "../../scripts/lib/tolgee-auth";

const apiUrl = "https://app.tolgee.io";
const PROJECT_ID = 33_768;
const authFile = JSON.stringify({
	"app.tolgee.io": {
		user: { token: "tgpat_login" },
		projects: { "33768": { token: "tgpak_project" } },
	},
});

describe("resolveTolgeeApiKey", () => {
	it("prefers TOLGEE_API_KEY", () => {
		expect(
			resolveTolgeeApiKey({
				apiUrl,
				projectId: PROJECT_ID,
				envKey: "tgpat_env",
				authFile,
			}),
		).toBe("tgpat_env");
	});

	it("falls back to the token of tolgee login", () => {
		expect(
			resolveTolgeeApiKey({ apiUrl, projectId: PROJECT_ID, authFile }),
		).toBe("tgpat_login");
	});

	it("uses the project token when the login has no user token", () => {
		const projectOnly = JSON.stringify({
			"app.tolgee.io": { projects: { "33768": { token: "tgpak_project" } } },
		});

		expect(
			resolveTolgeeApiKey({
				apiUrl,
				projectId: PROJECT_ID,
				authFile: projectOnly,
			}),
		).toBe("tgpak_project");
	});

	it("reads the entry of a self-hosted host", () => {
		const selfHosted = JSON.stringify({
			"tolgee.example.com": { user: { token: "tgpat_self" } },
		});

		expect(
			resolveTolgeeApiKey({
				apiUrl: "https://tolgee.example.com/",
				projectId: 1,
				authFile: selfHosted,
			}),
		).toBe("tgpat_self");
	});

	it("never sends the token of another host", () => {
		expect(
			resolveTolgeeApiKey({
				apiUrl: "https://tolgee.example.com",
				projectId: PROJECT_ID,
				authFile,
			}),
		).toBeUndefined();
	});

	it("returns nothing when there is no key and no login", () => {
		expect(
			resolveTolgeeApiKey({ apiUrl, projectId: PROJECT_ID }),
		).toBeUndefined();
		expect(
			resolveTolgeeApiKey({
				apiUrl,
				projectId: PROJECT_ID,
				authFile: "not json",
			}),
		).toBeUndefined();
	});
});

describe("hasBrowserLoginOnly", () => {
	it("is true for the OAuth session of a browser login", () => {
		const oauth = JSON.stringify({
			"app.tolgee.io": { user: { type: "oauth", accessToken: "x" } },
		});

		expect(hasBrowserLoginOnly(apiUrl, oauth)).toBe(true);
		expect(
			resolveTolgeeApiKey({ apiUrl, projectId: PROJECT_ID, authFile: oauth }),
		).toBeUndefined();
	});

	it("is false for a personal access token or no login", () => {
		expect(hasBrowserLoginOnly(apiUrl, authFile)).toBe(false);
		expect(hasBrowserLoginOnly(apiUrl, undefined)).toBe(false);
	});
});

describe("tolgeeConfigDir", () => {
	it("follows the Tolgee CLI on each platform", () => {
		expect(tolgeeConfigDir({ APPDATA: "/appdata" }, "win32", "/home/a")).toBe(
			"/appdata/tolgee",
		);
		expect(tolgeeConfigDir({}, "linux", "/home/a")).toBe(
			"/home/a/.config/tolgee",
		);
		expect(tolgeeConfigDir({ XDG_CONFIG_HOME: "/x" }, "linux", "/home/a")).toBe(
			"/x/tolgee",
		);
		expect(tolgeeConfigDir({}, "darwin", "/Users/a")).toBe(
			"/Users/a/Library/Application Support/tolgee",
		);
		expect(
			tolgeeConfigDir(
				{ TOLGEE_CLI_CONFIG_PATH: "/custom" },
				"linux",
				"/home/a",
			),
		).toBe("/custom");
	});
});
