import alias from "@rollup/plugin-alias";
import { defineConfig } from "@wolfstar/http-framework/config";
import { aliasEntries } from "./scripts/aliases.ts";

export default defineConfig({
	// These plugins have no `/register` entrypoint: without their module the bot does not boot.
	modules: [
		"@wolfstar/plugin-api/module",
		"@wolfstar/plugin-i18next/module",
		"@wolfstar/plugin-subcommands-advanced/module",
	],
	tsdown: {
		plugins: [alias({ entries: aliasEntries })],
		copy: [
			{ from: "src/locales", to: "dist" },
			{ from: "src/generated", to: "dist" },
		],
	},
});
