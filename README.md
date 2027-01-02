# understudy

An understudy plays the part while the lead is away. This one shows a "Playing …" activity on your Discord profile while you're not playing, from a small JSON profile, through the Discord desktop app's local RPC socket. Made to test bots that react to presence, such as [daily-drip](https://github.com/tyler-void/daily-drip)'s match recaps, without launching the game.

There are two ways to run it:

- **On your computer**, through the Discord desktop app's local socket (below). Nothing to sign in to; it needs the app open.
- **On a server**, through [Discord's Social SDK](https://discord.com/developers/docs/discord-social-sdk/overview), with no Discord app open anywhere (see [On a server](#on-a-server)). You sign in once with a code, and it can only show your activity. It never uses your own login token, which would break Discord's terms.

## Use

1. In the [Discord Developer Portal](https://discord.com/developers/applications), create an application. **Its name is what Discord shows after "Playing"**, so name it after what the activity should say. Copy its Application ID.
2. `bun install`, then:

   ```sh
   DISCORD_CLIENT_ID=<application id> bun src/main.ts profiles/valorant.json
   ```

   The activity stays while this runs; Ctrl+C clears it. If Discord restarts, it reconnects.

To keep it running in the background, see `systemd/understudy.service`.

## On a server

1. For the application, in the Developer Portal: turn on **OAuth2 → Public Client**, add the redirect `http://127.0.0.1/callback`, and submit **Games → Social SDK → Getting Started** (without it, signing in fails with `invalid_scope`). Download the **C++ SDK** there. Its files aren't in this repo.
2. In Discord, User Settings → Activity Privacy: share your activity.
3. Put `discordpp.h`, `cdiscord.h` and `lib/release/libdiscord_partner_sdk.so` from the zip into `sdk/`, `DISCORD_CLIENT_ID=<application id>` into `.env`, and what to show into `config/status.json`:

   ```json
   { "every": 30, "show": [{ "details": "First line", "state": "Second line", "start": "now" }] }
   ```

   Several cards take turns, `every` that many seconds (at least 15), in a mixed order with `"random": true`. For many one-liners, use a text file beside it, one a line: `{ "every": 3600, "random": true, "lines": "lines.txt", "card": { "largeImage": "https://…" } }`; what's in `card` goes with every line. A card can also have `type` (`playing`, `listening`, `watching`, `competing`) and the images from [Profile](#profile). `"start": "today"` counts from the last midnight, and `{day}` and `{year}` in a text are the day of the year and the year ("day {day} of {year}"), `{day*3}` is three times the day, for something that grows by 3 a day, on the clocks of `"timeZone": "Asia/Ho_Chi_Minh"` beside `every`. An empty `show` shows nothing. The file is read again when it changes.
4. `docker compose up -d --build`, then `docker compose logs`: enter the code at discord.com/activate. The sign-in is kept in the volume and renewed by itself. Run it in one place only: two copies would use up each other's sign-in.

## Profile

| Field | Meaning |
| --- | --- |
| `clientId` | The application ID (or set `DISCORD_CLIENT_ID`) |
| `details`, `state` | The two text lines under the name |
| `start` | `"now"` shows elapsed time from when it starts; or an ISO date |
| `largeImage`, `smallImage` | An image URL, or an asset key uploaded to the application |
| `largeText`, `smallText` | Hover text for the images |
| `party` | `[current, max]`, e.g. `[1, 5]` |
| `buttons` | Up to 2 `{ "label", "url" }` |

Keep profiles with your own IDs as `profiles/*.local.json`; they're gitignored.

## Development

`bun test`, `bun run typecheck`.

## License

[MIT](./LICENSE)
