# Owner-connected social accounts

Instagram uses the Instagram API with Instagram Login, not Basic Display or a
scraper. Only the owner of a professional business/creator account can authorize
it; arbitrary public accounts and consumer accounts cannot be followed.
Configure the Meta app's Instagram Login and approved `instagram_business_basic`
permission. Register the exact HTTPS `INSTAGRAM_REDIRECT_URI` (the bot's
`/social/instagram/callback` route).

A server manager runs `/subscriptions social connect` with a provider and
destination. The private reply contains a ten-minute authorization link. The
callback checks their current Manage Server permission, exchanges the code
server-side and baselines the account before linking it. Use
`/subscriptions social show` for connection health, `test` for a preview and
`remove` to stop delivery. Reconnect to repair a revoked grant. Choose
`keywords` and `exclude_keywords` when connecting. Run `connect` again to link
another channel. Remove an existing link before reconnecting to change its
filters. Each server must obtain its own authorization.

When connecting fails, the browser only says so. The bot's log names the step
that refused it, in a line that starts with `[social-oauth]`, and TikTok's own
error in one that starts with `[tiktok]`. Neither holds the code, the state or a
token. A link works once: run `connect` again rather than reloading the page.

Set a stable `SOCIAL_TOKEN_KEY` to 32 random bytes encoded as 64 hexadecimal
characters. Tokens are AES-256-GCM encrypted in `SocialConnection`; protect and
back up that key. Losing it requires reconnection. Credentials are never stored
in poller JSON or replies. Schema changes require `pnpm prisma:generate` and
`pnpm exec prisma db update`.

Instagram long-lived tokens are refreshed seven days before their returned
expiry (normally 60 days). Revocation, expiry and API failure go through the
existing source health/backoff and do not stop other providers. Removing a
Discord subscription stops checks; remove the app in Instagram to revoke its
grant as well. Stored connections are retained to allow reconnection and can be
removed by the operator.

Reference:
https://developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login/business-login/

## TikTok

Create a TikTok Developer App and obtain approval for Login Kit, Display API,
`user.info.basic` and `video.list`. Register `TIKTOK_REDIRECT_URI` pointing to
`/social/tiktok/callback`. Leave `TIKTOK_APP_APPROVED=false` until approved: the
provider remains unavailable and the connect command explains the requirement.
Only the creator who authorizes the app is readable, never arbitrary accounts.

The access token is refreshed ten minutes before the API's returned expiry.
Every refresh persists both the new access token and rotated refresh token under
a database lease. A rejected/expired refresh requires reconnecting. Preview URLs
are TikTok CDN thumbnails; private/removed videos are not delivered.

References: https://developers.tiktok.com/docs/en/display-api-get-started and
https://developers.tiktok.com/docs/en/oauth-user-access-token-management
