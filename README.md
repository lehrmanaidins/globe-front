# Globe Front

Globe Front is a real-time strategy game about territorial control and alliance building, played on a 3D globe. Players expand their territory, build structures and form alliances on a map of the whole Earth. The world has no edges: armies, ships, missiles and defence ranges all wrap around the planet.

Globe Front is a fork of [OpenFront.io](https://github.com/openfrontio/OpenFrontIO), which is itself a fork/rewrite of [WarFront.io](https://github.com/WarFrontIO).

[![License: AGPL v3](https://img.shields.io/badge/License-AGPL%20v3-blue.svg)](https://www.gnu.org/licenses/agpl-3.0)
[![Assets: CC BY-SA 4.0](https://img.shields.io/badge/Assets-CC%20BY--SA%204.0-lightgrey.svg)](https://creativecommons.org/licenses/by-sa/4.0/)

## License

The source code is licensed under the **GNU Affero General Public License v3.0**.

Current copyright notices appear in:

- Footer: "© OpenFront and Contributors"
- Loading screen: "© OpenFront and Contributors"

Modified versions must preserve these notices in reasonably visible locations.

See the [LICENSE](LICENSE) for complete requirements.

For asset licensing, see [LICENSE-ASSETS](LICENSE-ASSETS).  
For license history, see [LICENSING.md](LICENSING.md).

## 🌍 Features

- **A real globe**: the map is a cube-sphere, so the whole Earth is playable with no stretching at the poles and no map edges
- **Three world sizes**: World (Small), World and World (Large)
- **3D flight paths**: nukes and MIRVs climb into the air and fly great-circle arcs, leaving 3D contrails
- **SAM domes**: a SAM site protects a hemisphere above it and shoots down any missile that flies through it
- **True-to-sphere ranges**: SAM and nuke range markers are drawn round on the globe surface, not warped by the cube faces
- **Real-time strategy**: expand your territory, build structures and fight for land
- **Alliances**: team up with other players for mutual defence
- **Cross-platform**: play in any modern web browser with WebGL2

## 🧭 How the globe works

- **Engine**: the map is a cube net, an atlas of 4N×3N tiles. Six faces are laid out in a cross, and the unused corners are impassable void. Neighbours, movement and distances fold across the cube edges, so the simulation sees one seamless surface. All of this uses integer maths, so every client stays bit-identical.
- **Rendering**: each visible face is drawn flat, then ray-cast onto a sphere with an equiangular projection. Names, icons, units and range markers are placed directly on the sphere, so nothing breaks at a face edge.
- **Flights**: missile altitude is shared by the engine and the client (`packages/engine-lib/src/game/FlightAltitude.ts`). A SAM can hit a missile only while it is inside the SAM's dome.

Differences from OpenFront:

- Only the globe maps are included. The flat maps and the tutorial were removed.
- The store is disabled.

## 📋 Prerequisites

- [Node.js](https://nodejs.org/) v24.15.0 or newer in the Node 24 release line
- [npm](https://www.npmjs.com/) v12.1.0 or newer in the npm 12 release line
- A modern web browser with WebGL2 (Chrome, Firefox, Edge, etc.)

Node.js may bundle an older npm version. Upgrade it before installing project dependencies:

```bash
npm install --global --ignore-scripts npm@12.1.0
```

## 🚀 Installation

1. **Clone the repository**

   ```bash
   git clone https://github.com/lehrmanaidins/globe-front.git
   cd globe-front
   ```

2. **Install dependencies**

   ```bash
   npm run inst
   ```

   Do NOT use `npm install` nor `npm i` for project dependencies. Use `npm run inst`. It runs the safer `npm ci --ignore-scripts`, which installs exactly the versions in `package-lock.json` without running lifecycle scripts.

   The repository also rejects dependency releases less than seven days old. It also rejects dependencies sourced from Git, remote URLs, local tarballs or directories.

## 🎮 Running the Game

### Development Mode

Run both the client and server in development mode with live reloading:

```bash
npm run dev
```

This will:

- Start the Vite dev server for the client on http://localhost:9000
- Launch the game server with development settings
- Open the game in your default browser (to disable this, set `SKIP_BROWSER_OPEN=true` in your environment)

### Client Only

```bash
npm run start:client
```

### Server Only

```bash
npm run start:server-dev
```

## 🛠️ Development Tools

```bash
npm run format      # Format code (Oxfmt)
npm run lint        # Lint with Oxlint
npm run lint:fix    # Lint and auto-fix
npm run typecheck   # Type-check every package
npm test            # Run the test suite (Vitest)
```

## 🏗️ Project Structure

- `/src/client` - Frontend game client (WebGL2 globe renderer in `/src/client/render`)
- `/src/server` - Backend game server
- `/packages/engine` - Deterministic game simulation (`@openfront/engine`)
- `/packages/engine-api` - The engine's contract: types, schemas, game updates and the worker protocol (`@openfront/engine-api`)
- `/packages/engine-lib` - Engine code also used outside the engine: map grid, cube topology, flight altitude, rules (`@openfront/engine-lib`)
- `/packages/shared` - Code shared by client and server: wire schemas, env, asset URLs (`@openfront/shared`)
- `/packages/zbin` - Compact binary wire format for zod schemas
- `/resources` - Static assets (images, the globe maps, etc.)

## 🤝 Contributing

Contributions are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for the workflow.

## 🙏 Credits

Built on [OpenFront.io](https://github.com/openfrontio/OpenFrontIO) by OpenFront and Contributors. See [CREDITS.md](CREDITS.md).
