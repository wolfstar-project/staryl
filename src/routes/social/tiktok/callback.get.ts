import type { ApiRequest, ApiResponse } from "@wolfstar/plugin-api";
import { finishSocialConnection } from "#social/connectedAccounts";
import { createTikTokApi } from "#social/providers/tiktok";
import { Result } from "@sapphire/result";
import { ApplyOptions } from "@wolfstar/decorators";
import { container } from "@wolfstar/http-framework";
import { Route } from "@wolfstar/plugin-api";
// A piece is stored under its name, which is its file name unless set. Both OAuth callbacks are
// `callback.get.ts`, so each one is named here, or the second loaded unloads the first. A route
// with its own name takes its path and method from these options, not from its file.
@ApplyOptions<Route.Options>({
	name: "tiktok-callback",
	route: "/social/tiktok/callback",
	methods: ["GET"],
})
export class UserRoute extends Route {
	public async run(request: ApiRequest, response: ApiResponse) {
		const { state, code, error } = request.query;
		// The platform sends its own error instead of a code when the owner or the platform refuses.
		if (typeof error === "string")
			container.logger.warn(
				`[tiktok] Authorization refused: ${JSON.stringify(error.slice(0, 100))}`,
			);
		const result = await Result.fromAsync(() =>
			typeof state === "string" && typeof code === "string"
				? finishSocialConnection(createTikTokApi(), state, code)
				: Promise.resolve(false),
		);
		if (result.isErr()) container.logger.warn("[tiktok] OAuth callback failed");
		response
			.status(result.unwrapOr(false) ? 200 : 400)
			.text(
				result.unwrapOr(false)
					? "Connected. Return to Discord and use /subscriptions tiktok show."
					: "Connection failed or expired. Start /subscriptions tiktok connect again.",
			);
	}
}
