# understudy

An understudy plays the part while the lead is away. This one shows a "Playing …" activity on your Discord profile while you're not playing, from a small JSON profile, through the Discord desktop app's local RPC socket. Made to test bots that react to presence, such as [daily-drip](https://github.com/tyler-void/daily-drip)'s match recaps, without launching the game.

It must run on the same computer as the Discord desktop app: Discord only accepts Rich Presence from local programs. A server can't set your status (that would need your own login token, which breaks Discord's terms).

## Use

1. In the [Discord Developer Portal](https://discord.com/developers/applications), create an application. **Its name is what Discord shows after "Playing"**, so name it after what the activity should say. Copy its Application ID.
2. `bun install`, then:

   ```sh
   DISCORD_CLIENT_ID=<application id> bun src/main.ts profiles/valorant.json
   ```

   The activity stays while this runs; Ctrl+C clears it. If Discord restarts, it reconnects.

To keep it running in the background, see `systemd/understudy.service`.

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
