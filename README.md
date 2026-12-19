# Foosverse

Realistic 3D foosball in the browser, 1v1 or 2v2. Start a game, share the five-letter code, play to 10.

![A foosball table with red and white players, mid-match](docs/foosverse.jpg)

## Rules

- The mouse is your hand: up and down slides your rods, left and right turns the men. WASD or the arrow keys work too.
- The game picks which of your rods is in hand, and lifts the ones that would block your own shot.
- A lifted rod comes down by itself to receive the ball. With the ball in reach, the men stay exactly where you turn them, so you can pin it or hold a wind-up.
- While the defence is in hand, the goalkeeper leans a little towards the gap the defenders leave.
- In 2v2 one player has goalkeeper and defence, the other midfield and attack. When a team scores, its players swap.
- Bots fill empty seats and cover anyone who drops out. Their seat is held for 30 seconds; after that, anyone with the code can take it.
- One full turn of a rod at most, and 12 seconds at most with the ball at one rod.

## Voice

Anyone in an online game can join voice from the lobby or the pause screen. M mutes. Audio is relayed through the game server over the same connection as the game, so players never see each other's IP addresses and no extra ports are needed. Nothing is recorded. Browsers only allow the microphone over HTTPS (or on `localhost`).

## Run it

```sh
npm install
npm run dev     # http://localhost:3100, reloads on changes
npm test
npm run build && npm start   # production; PORT changes the port
```

## Deploy with Dokploy

1. Push this repository to a Git host that Dokploy can read.
2. In Dokploy, create an Application from that repository with build type **Dockerfile**.
3. Under Domains, add your domain with container port **3000** and turn on HTTPS.
4. Deploy. WebSockets go through the same domain and need no extra setup.

The domain must point to your home IP address, with ports 80 and 443 forwarded to the server. Without Dokploy, `docker build -t foosverse . && docker run -p 3100:3000 foosverse` works behind any HTTPS proxy. Players need HTTPS for the copy-link button.

Games live in memory only, so restarting the server ends the ones in progress. Run a single instance: rooms aren't shared between processes.

## Code

| Path | What it does |
|---|---|
| `shared/sim.js` | Physics and rules, used by both browser and server |
| `shared/bot.js` | Bots, which play through the same inputs as people |
| `server/room.js` | One game: seats, bots, inputs, snapshots |
| `server/index.js` | Web server, WebSocket, game codes |
| `client/match.js` | Local practice, and online prediction and correction |
| `client/input.js` | Mouse and keys become `slide` and `turn`; gamepad support belongs here |
| `client/voice.js` | Voice chat: microphone, Opus encoding, playback |
| `client/scene.js` | The 3D table |
