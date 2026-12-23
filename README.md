# Smart Vending Machine Monitoring Platform

A live dashboard for a fleet of 12 vending machines across three sites. It shows which machines are too warm, which slots are low or sold out, and what sold today. A React dashboard talks to a Node.js server, which stores machines, slots, sales, restocks, and per-machine temperature telemetry in GridDB Cloud through GridDB's native client.

## Quick start (demo mode, no GridDB)

```bash
cd apps
npm install
npm run dev:demo
```

Open http://127.0.0.1:3004 and press **Start simulator**. Demo mode keeps everything in memory.

## Run against GridDB Cloud

```bash
cd apps
npm run setup:mac                                  # JDK, Maven, Python venv, public JARs
npm run install:cloud-jar -- /path/to/griddb-cloud.rpm
cp native-bridge/.env.example native-bridge/.env   # then fill in your GridDB Cloud details
npm run doctor
npm run init                                       # create containers
npm run seed                                       # machines, products, slots
npm run dev
```

## Tests

```bash
cd apps
npm test        # Node tests (demo store + HTTP API) and Python tests (vending.py with an in-memory store)
npm run check   # JavaScript and Python syntax
```

See [docs/data-model.md](docs/data-model.md) for the containers and [blogs/smart-vending-machine-monitoring/blog.md](blogs/smart-vending-machine-monitoring/blog.md) for the tutorial.
