import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

interface TolgeeAuthStore {
	[host: string]:
		| {
				/** `token` is a personal access token; `type: "oauth"` is a browser login. */
				user?: { token?: string; type?: string };
				projects?: Record<string, { token?: string }>;
		  }
		| undefined;
}

interface ResolveOptions {
	apiUrl: string;
	projectId: number;
	/** `TOLGEE_API_KEY`, when set. */
	envKey?: string;
	/** Text of `~/.config/tolgee/authentication.json`, or `undefined` when there is none. */
	authFile?: string;
}

/** The folder the Tolgee CLI keeps its logins in, which depends on the platform. */
export function tolgeeConfigDir(
	env: NodeJS.ProcessEnv = process.env,
	platform: NodeJS.Platform = process.platform,
	home = homedir(),
): string {
	if (env.TOLGEE_CLI_CONFIG_PATH) {
		return env.TOLGEE_CLI_CONFIG_PATH;
	}
	if (platform === "win32") {
		return resolve(env.APPDATA ?? join(home, "AppData", "Roaming"), "tolgee");
	}
	if (platform === "darwin") {
		return resolve(home, "Library", "Application Support", "tolgee");
	}
	return env.XDG_CONFIG_HOME
		? resolve(env.XDG_CONFIG_HOME, "tolgee")
		: resolve(home, ".config", "tolgee");
}

/** Where `tolgee login` keeps its tokens. */
export const TOLGEE_AUTH_PATH = join(tolgeeConfigDir(), "authentication.json");

/** The stored login file, or `undefined` when the CLI never logged in. */
export function readTolgeeAuthFile(
	path = TOLGEE_AUTH_PATH,
): string | undefined {
	try {
		return readFileSync(path, "utf8");
	} catch {
		return undefined;
	}
}

function loginEntry(apiUrl: string, authFile: string | undefined) {
	if (!authFile) {
		return undefined;
	}
	try {
		const store = JSON.parse(authFile) as TolgeeAuthStore;
		return store[new URL(apiUrl).host];
	} catch {
		return undefined;
	}
}

/**
 * `tolgee login` without a token opens the browser and stores an OAuth session, whose scopes
 * (translations, keys, branches) do not include `languages.edit`, so it cannot rename a language.
 */
export function hasBrowserLoginOnly(
	apiUrl: string,
	authFile: string | undefined,
): boolean {
	return loginEntry(apiUrl, authFile)?.user?.type === "oauth";
}

/**
 * The key to call the Tolgee API with: `TOLGEE_API_KEY`, else the token `tolgee login` stored for
 * the host (a personal access token), else the one stored for the project.
 */
export function resolveTolgeeApiKey({
	apiUrl,
	projectId,
	envKey,
	authFile,
}: ResolveOptions): string | undefined {
	if (envKey) {
		return envKey;
	}
	const entry = loginEntry(apiUrl, authFile);
	return entry?.user?.token ?? entry?.projects?.[String(projectId)]?.token;
}
