# Building a Smart Vending Machine Monitoring Platform with GridDB Native and Node.js

![Row of vending machines at night, one with an amber warning light, connected by data lines to a database and a dashboard showing machine status and stock levels](assets/cover.jpg)

This tutorial builds a monitoring platform for a fleet of vending machines: a live dashboard that shows which machines are too warm, which slots are running low, and what sold today. It uses a React dashboard and a Node.js server, and stores sales, restocks, and each machine's temperature readings in GridDB Cloud through GridDB's native client.

## Table of Contents

- [Background](#background)
- [What You'll Build](#what-youll-build)
- [Requirements](#requirements)
- [How to Run](#how-to-run)
- [Why Use GridDB Native?](#why-use-griddb-native)
- [System Architecture](#system-architecture)
- [Monitoring the Fleet](#monitoring-the-fleet)
- [Data Model](#data-model)
- [Bridge Internals and API Surface](#bridge-internals-and-api-surface)
- [Sale, Restock, and Telemetry Lifecycles](#sale-restock-and-telemetry-lifecycles)
- [Fleet Simulation](#fleet-simulation)
- [Query Patterns and Examples](#query-patterns-and-examples)
- [Production Integration](#production-integration)
- [Future Work](#future-work)
- [Conclusion](#conclusion)
- [Related Documentation](#related-documentation)

## Background

A vending operator runs machines spread over office lobbies, a university campus, and a train station. A route driver visits each one on a fixed schedule with a van full of stock. Between visits, the operator is blind. The cola slot in the station machine might have sold out on Monday morning, so it loses sales all week. Or a cooler might have failed overnight, leaving a machine full of warm drinks that have to be thrown away.

This app gives the operator one screen for both problems. Every sale takes one item out of a slot, and every refill puts items back, so the dashboard always knows what is left. Each machine also reports its cooler temperature. When a reading goes above 8 °C the machine is flagged, and the alert clears by itself once the cooler recovers. One look tells you which machines need a refill and which need a technician.

## What You'll Build

- A fleet board of 12 machines across three sites, each tile showing the cooler temperature, a stock bar, and badges for low, sold-out, and too-warm states.
- A machine panel with a one-hour temperature chart against the 8 °C limit, and every slot with its stock level, price, and buttons to record a sale or refill the slot.
- An event feed of sales, refills, low-stock and sold-out warnings, and temperature alerts.
- A summary row: machines reporting, machines too warm, low and sold-out slots, sales and revenue today.
- A simulator that streams temperature readings and sales, and now and then breaks a cooler.
- Two ways to run it: a demo with no database, or live on GridDB Cloud.

Here is the dashboard you will have running by the end:

![Vending Monitor dashboard in demo mode, with the fleet board, the event feed, and machine C02's panel open](assets/dashboard-demo.png)

*Figure 1. The dashboard in demo mode with the simulator running. C02's cooler has failed and is climbing past 11 °C; its panel on the right shows the temperature against the 8 °C limit and each slot's stock.*

## Requirements

### Node.js

Install [Node.js](https://nodejs.org/en/download) 22 or newer. The API server uses built-in Node modules for the HTTP server and process bridge. The dashboard is a React application built with Vite, Tailwind CSS, and shadcn-style components; the workspace commands build it before starting the API, which serves the static output from `dashboard/dist`.

### Python

[Python](https://www.python.org/downloads/) 3.12 is recommended. The macOS setup script installs the GridDB Python package, JPype, and PyArrow into the project virtual environment at `apps/native-bridge/.venv/`.

### Java and Maven

The GridDB Python client invokes the Java API through JPype. The included macOS setup script uses Homebrew to install OpenJDK 21 and Maven, then builds the Arrow adapter. On other systems, install a Java 21 JDK such as [Eclipse Temurin](https://adoptium.net/temurin/releases/?version=21) and [Apache Maven](https://maven.apache.org/download.cgi) yourself.

### GridDB Cloud

Use a GridDB Cloud service with a supported public native route. From the portal:

1. Generate the Notification Provider URL.
2. Add your application's public outbound IP to the GridDB access list.
3. Download the compatible Cloud Java library bundle and extract `gridstore-advanced.jar` into `apps/native-bridge/lib/`.

The setup script supplies the public libraries; it does not download the licensed Cloud JAR. Keep the JAR and real credentials outside a public repository.

![GridDB Cloud Notification Provider URL location](assets/notification-provider-url.png)

*Figure 2. The cluster overview shows the Notification Provider URL for external connections.*

![GridDB Cloud native network access settings](assets/network-access.png)

*Figure 3. Allow your application's public outbound IP under GridDB Access.*

![GridDB Cloud library and plugin download location](assets/griddb-cloud-lib-plugin.png)

*Figure 4. Where to download the GridDB Cloud Java library.*

## How to Run

This part is optional: follow it if you want to try the app yourself. Steps 1 to 6 run it against your own GridDB Cloud. If you only want to look around, clone the repository and jump to the demo at the end of step 6.

### 1. Clone the repository

```bash
git clone https://github.com/junwatu/smart-vending-machine-monitoring.git
cd smart-vending-machine-monitoring/apps
npm install
```

The app lives in `apps/`, and every command below runs from there.

### 2. Install the native dependencies

On macOS:

```bash
npm run setup:mac
```

The setup script needs [Homebrew](https://brew.sh). It installs Java and Maven, creates the Python virtual environment, builds the GridDB Python client, and prepares the public runtime JARs. On Linux and Windows, install these manually by following the official client instructions.

### 3. Install the GridDB Cloud JAR

Extract `gridstore-advanced.jar` from the Cloud Java library bundle you downloaded, and copy it to:

```text
native-bridge/lib/gridstore-advanced.jar
```

Or pass the Cloud Java library RPM from the bundle to the installer, which extracts the JAR for you:

```bash
npm run install:cloud-jar -- "/path/to/griddb-ee-java-lib-5.9.0-linux.x86_64.rpm"
```

The runtime directory should now contain these four files:

```text
gridstore.jar
gridstore-arrow.jar
arrow-memory-netty.jar
gridstore-advanced.jar
```

This project loads the Java client, so pick the Cloud Java library bundle, not the Web API or C client package.

### 4. Configure environment variables

Copy the example environment file:

```bash
cp native-bridge/.env.example native-bridge/.env
```

Fill in your own values:

```dotenv
GRIDDB_NOTIFICATION_PROVIDER='https://your-provider-url'
GRIDDB_CLUSTER_NAME='your-cluster'
GRIDDB_DATABASE='your-database'
GRIDDB_USERNAME='your-user'
GRIDDB_PASSWORD='your-password'
GRIDDB_CONNECTION_ROUTE='PUBLIC'
GRIDDB_SSL_MODE='PREFERRED'
GRIDDB_REQUEST_TIMEOUT_MS='30000'
VENDING_CONTAINER_PREFIX='vending_demo'
VENDING_API_HOST='127.0.0.1'
VENDING_API_PORT='3004'
```

The workspace commands load `native-bridge/.env` automatically, and shell environment variables take precedence. Keep the provider URL quoted, do not commit `.env`, and use a dedicated database or container prefix. The prefix must start with a letter and contain at most 41 letters, digits, or underscores.

Now check the local setup:

```bash
npm run doctor
```

`doctor` checks the configuration and local dependencies only. A passing check does not mean GridDB Cloud is reachable yet.

### 5. Initialize the GridDB containers

```bash
npm run init
```

This creates 19 containers: six Collections, one fleet TimeSeries, and one `telemetry_` TimeSeries per machine (12 in all). Running it again keeps compatible containers, and an incompatible existing schema stops initialization without deleting any data.

Example output, abbreviated:

```text
[
  {
    "name": "vending_demo_machines",
    "status": "created"
  },
  {
    "name": "vending_demo_products",
    "status": "created"
  },
  {
    "name": "vending_demo_slots",
    "status": "created"
  },
  ...
  {
    "name": "vending_demo_telemetry_L01",
    "status": "created"
  },
  ...
]
```

If `init` times out, your outbound IP is usually missing from the GridDB Cloud access list. Add it in the portal and retry.

### 6. Seed the fleet and start the app

Seed the machines, products, and slots. This adds anything missing, keeps existing rows, and writes a first 4.0 °C reading for any machine that has none.

```bash
npm run seed
```

Check the GridDB connection:

```bash
npm run dev:griddb
```

Start the live server. It checks the connection and the seeded machines before it starts listening:

```bash
npm run dev:live
```

Then open this URL in your browser:

```text
http://127.0.0.1:3004
```

The header shows `GridDB Cloud`. Every machine starts at 4.0 °C with most slots full; a few slots start low or empty so the badges have something to show.

To try it, click a machine to open its panel. The cart button records one sale from that slot; the **+N** button refills the slot to capacity (N is how many it needs). Start the simulator from the header when you want extra activity; it is stopped by default.

You can also run the demo version, which needs only step 1:

```bash
npm run dev:demo
```

The header says `Demo · memory only`. The demo starts with the same stock as a fresh seed, plus one machine, C02, whose cooler is already failing at 9.4 °C. It keeps everything in memory and resets when the server stops. Stop the live server first, because both use port 3004. With the simulator running, it looks like Figure 1.

## Why Use GridDB Native?

GridDB Cloud also offers a Web API over HTTPS, but some environments don't allow database operations through an HTTP API. Since GridDB Cloud v3.2, the native Java and Python clients can connect over the public internet with `connectionRoute=PUBLIC`, so you no longer need a VPN or VNet peering to use them from your own machine.

This app is a good fit for GridDB's two container types, and the native client exposes both directly:

- **Collections for business records.** Machines, slots, sales, and restocks are rows with a stable ID. `get(key)` fetches one, and `put(row)` saves it.
- **TimeSeries for sensor data.** Each machine gets its own TimeSeries container for temperature readings, keyed by time. Reading the last hour of one machine is a single time-window query on a small container, not a filter over one huge table.
- **The timestamp is the key.** A TimeSeries row is identified by its timestamp, so if a machine resends a reading after a network glitch, the second write simply overwrites the first. Retries come for free.
- **One long-lived connection.** A single worker opens the store once and reuses it for every request.

The current GridDB Python client is built on the GridDB Java client through JPype, so this app uses it from a small Python worker. Node.js serves the dashboard and the HTTP API and hands every database call to that worker.

## System Architecture

Here is how the pieces work together during a day of trading:

1. **A customer buys a cola.** The machine (or, in this tutorial, the dashboard's cart button) sends the sale to the Node.js API server, which checks it and hands it to the Python worker.
2. **The worker records it.** It saves a row in `sales`, takes one unit out of the slot, and adds an entry to the event feed. If the slot just hit its low level or ran out, that goes into the feed too.
3. **Machines report their temperature.** Each reading goes into that machine's own TimeSeries container. If it crosses 8 °C, the worker records a `temp_alert` event; when a later reading drops back, it records `temp_ok`.
4. **The board stays live.** Every 5 seconds the dashboard asks for the latest fleet state and events, so tiles, badges, and totals stay current.
5. **A driver refills a slot.** Staff record the refill from the machine panel, and the slot goes back up.

Two extras help when you are trying it out: the simulator sends readings and sales every 5 seconds so the board keeps moving, and demo mode swaps GridDB Cloud for an in-memory store so you can run the app without a database.

![Vending Monitor architecture](assets/architecture.png)

*Figure 5. Vending Monitor architecture: React dashboard, Node.js API, Python worker, and GridDB Cloud.*

Under the hood, the dashboard talks to Node.js over plain HTTP and JSON. Node.js never talks to GridDB directly: it writes each operation as one line of JSON (NDJSON) to the Python worker's stdin, tagged with a request ID, and matches the reply that comes back on stdout. The worker uses the GridDB Python client, which calls the GridDB Java client through JPype, so every read and write travels over GridDB's native connection rather than the Web API. The only HTTPS step is discovery: the client looks up the cluster through the Notification Provider URL.

The worker starts once, together with the server, and stays running. It keeps the JVM and the GridDB store open between requests instead of starting them for every operation, and handles one operation at a time. That last point matters: because all writes go through one worker in order, two sales can never take the last can from the same slot at the same moment.

![Native connection sequence from Node.js through the Python worker, JPype and the Java client to GridDB Cloud](assets/native-connection-sequence.png)

*Figure 6. One native request, step by step: Node.js starts a persistent Python worker once, then sends each operation as an NDJSON line. The worker calls GridDB through JPype and the Java client over a native TLS/TCP connection, and replies with `{id, ok, result}`.*

See the official [GridDB Python client](https://github.com/griddb/python_client) and [Cloud public native connection article](https://www.griddb.net/en/blog/connecting-to-griddb-cloud-v3-2-from-your-local-dev-environment-no-vpn-no-vnet-peering/) for the client architecture and route configuration.

## Monitoring the Fleet

The dashboard in Figure 1 is the screen the operator works from. There is no separate monitoring service behind it. Everything on the board is worked out from GridDB every time the dashboard asks: stock from `slots`, today's sales from `sales`, and temperature from each machine's latest reading. Three pieces of code do the monitoring.

**1. The worker builds the fleet view.** `snapshot()` in `python/vending.py` reads the catalog, today's sales, and the latest reading of each machine, then groups everything by machine:

```python
def snapshot(self):
    machines = self.read("machines", "SELECT * ORDER BY machine_id ASC LIMIT 65")
    slots = self.read("slots", "SELECT * ORDER BY slot_id ASC LIMIT 1001")
    day = iso(utc_now().replace(hour=0, minute=0, second=0, microsecond=0))
    sales = self.read("sales", f"SELECT * WHERE sold_at >= TIMESTAMP('{day}') LIMIT 5001")
    result = []
    for machine_id, site, location, enabled in machines:
        reading = self.read(f"telemetry_{machine_id}", "SELECT * ORDER BY timestamp DESC LIMIT 1")
        # ...attach the machine's slots, its sales count and revenue,
        # and "hot": reading temperature > 8.0
    return {"machines": result, "stats": stats, "tempMax": TEMP_MAX}
```

A machine counts as reporting if its latest reading is less than 10 minutes old. The totals row adds up the per-machine counts.

**2. The dashboard polls every 5 seconds.** `App.jsx` fetches the fleet and the events together, then refreshes the chart for the selected machine:

```js
const POLL_MS = 5000;

const refresh = async () => {
  const [f, ev] = await Promise.all([api('/api/fleet'), api('/api/events')]);
  setFleet(f);
  setEvents(ev);
  setTelemetry(await api(`/api/machines/${selected}/telemetry?hours=1`));
};
```

On first load it selects the first machine that is too warm, so a problem is the first thing you see.

**3. Each tile colours itself.** `lib/vending.js` turns a temperature into a level, and the slot state picks the colour of the stock bar:

```js
// ok below the warn line, warn within 1.5 °C of the limit, late above the limit.
export function tempTone(t, max) {
  if (t > max) return 'late';        // red: above 8 °C
  if (t > max - 1.5) return 'warn';  // amber: 6.5–8 °C
  return 'ok';                       // green
}

export function slotTone(slot) {
  if (slot.soldOut) return 'late';
  if (slot.low) return 'warn';
  return 'ok';
}
```

The machine panel draws the last hour of readings as a line with the 8 °C limit as a dashed red line, and shows the hour's minimum, average, and maximum, which the worker works out from the same readings.

## Data Model

All container names begin with `VENDING_CONTAINER_PREFIX` (default `vending_demo`).

![Vending Monitor data model](assets/data-model.png)

*Figure 7. Vending Monitor data model: catalog, transactions, and time series. References between containers are kept by the app; GridDB does not enforce them.*

The containers fall into three groups:

**Catalog**

- `machines`: the 12 machines, four each at the Lobby, Campus, and Station sites. A disabled machine cannot sell.
- `products`: six products with their price in cents: cola, water, orange juice, and iced coffee (chilled), plus chips and a candy bar.
- `slots`: six slots per machine, 72 in all. Slot N of every machine holds product N. Each slot has a current quantity, a capacity of 10, and a par level of 3: at or below par it counts as low, and at zero it is sold out.

**Transactions**

- `sales`: one row per item sold, with the price at the time of sale. This is the source of truth for "sales today" and revenue.
- `restocks`: one row per refill, with how many units were added and what the slot held afterwards.
- `events`: the activity feed, read by `/api/events`. Each event's ID is derived from the row that caused it, such as `<saleId>_sale`, so one sale can never show up twice in the feed.

**Time series**

- `telemetry_<machineId>`: one container per machine, with the cooler temperature and door sensor at each reading. `/api/machines/:id/telemetry` reads it for the chart.
- `fleet`: total units in stock, slots at or below par (including empty ones), and machines too warm. A sample is written on every manual sale and refill and on every simulator tick, and `/api/history` reads it back.

[Full column reference](https://github.com/junwatu/smart-vending-machine-monitoring/blob/main/docs/data-model.md): every column, its type, and what it holds.

## Bridge Internals and API Surface

### Node.js API routes

The browser talks to `src/server.js`, which uses Node's built-in `node:http` module and serves the dashboard files too.

| Method | Route | Function |
| --- | --- | --- |
| GET | `/api/health` | Real native database check; demo reports no database |
| GET | `/api/fleet` | Machines with slots, latest reading, today's sales, totals, simulator status |
| GET | `/api/events` | Newest 100 events |
| GET | `/api/history?hours=24` | Up to 1,000 fleet samples, 1–168h window |
| GET | `/api/machines/:id/telemetry?hours=1` | One machine's readings with min, average, and max, 1–168h window |
| POST | `/api/sales` | Record a sale: `{saleId, slotId}` |
| POST | `/api/restocks` | Refill a slot: `{restockId, slotId, qty}` |
| POST | `/api/telemetry` | Store a reading: `{machineId, temperature, doorOpen?, timestamp?}` |
| POST | `/api/simulator/start` | Start the simulator timer; send `{}` |
| POST | `/api/simulator/stop` | Stop the simulator timer; send `{}` |

POST routes require `Content-Type: application/json`. A sale or refill returns 201 the first time and 200 for a matching retry; a reading always returns 201. Invalid input returns 400 (including a slot ID that doesn't exist, or a refill larger than the free space in the slot), a disabled slot or machine returns 404, conflicts return 409 (sold-out slot, already-full slot, reused ID with a different payload), and native failures return 503.

### How the server handles a request

A request passes through three layers in `src/`: `server.js` routes it, `vending-service.js` checks the input, and `griddb-client.js` sends it to the Python worker. The snippets below are trimmed from those files.

**1. Route the request.** The server is plain `node:http`. Each route calls one service method, and the error name sent back by the worker becomes the HTTP status:

```js
const statuses = { ValueError: 400, ConflictError: 409, LookupError: 404 };

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, origin);
    let result;
    let status = 200;
    if (req.method === 'GET' && url.pathname === '/api/fleet') result = await service.snapshot();
    else if (req.method === 'POST' && url.pathname === '/api/sales') {
      result = await service.sell(await body(req));
      status = result.replayed ? 200 : 201;
    }
    // ...the other routes
    else { json(res, 404, { error: 'Endpoint not found' }); return; }
    json(res, status, result);
  } catch (error) {
    json(res, error.status || statuses[error.name] || 503, { error: error.message });
  }
});
```

**2. Check the input.** `VendingService` rejects bad input before anything reaches GridDB, then passes a clean payload to the worker. A reading's timestamp must carry a time zone, because it becomes the row key:

```js
export function salePayload(body) {
  if (typeof body.saleId !== 'string' || !UUID_RE.test(body.saleId)) invalid('Provide a UUID saleId so retries are idempotent');
  if (typeof body.slotId !== 'string' || !SLOT_RE.test(body.slotId)) invalid('Invalid slot');
  return { saleId: body.saleId.toLowerCase(), slotId: body.slotId };
}

export function telemetryPayload(body) {
  if (!MACHINE_RE.test(body.machineId)) invalid('Invalid machine');
  if (typeof body.temperature !== 'number' || body.temperature < -30 || body.temperature > 60) invalid('temperature must be a number from -30 to 60');
  // Devices send their own timestamp: it is the row key, so a resent reading overwrites itself.
  if (body.timestamp !== undefined && !/(Z|[+-]\d{2}:\d{2})$/.test(body.timestamp)) invalid('timestamp must be an ISO 8601 date-time with a time zone');
  // ...returns { machineId, temperature, doorOpen, timestamp? }
}
```

**3. Send it to the worker.** `GridDBClient.request` writes one JSON line to the worker's stdin with a numbered `id` and keeps the promise in a pending map. When the worker prints its reply line, the client finds the promise by `id` and settles it. If no reply arrives in time (30 seconds by default), the client stops the worker, because the write may or may not have happened:

```js
request(operation, payload = {}) {
  const id = this.#nextId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      this.#failAll(new Error(`GridDB operation ${operation} timed out; the write outcome may be unknown.`));
      this.#child.kill('SIGKILL');
    }, this.#timeoutMs);
    this.#pending.set(id, { resolve, reject, timer });
    this.#child.stdin.write(`${JSON.stringify({ ...payload, id, operation })}\n`);
  });
}
```

Here is what crosses the pipe when someone buys a cola from slot `L01-1`. Node.js writes one line:

```json
{"saleId":"5b5207cb-92ab-491e-b410-132535258ba1","slotId":"L01-1","id":7,"operation":"sell"}
```

The worker records the sale and prints one line back with the same `id`:

```json
{"id":7,"ok":true,"result":{"sale":{"id":"5b5207cb-92ab-491e-b410-132535258ba1","machineId":"L01","slotId":"L01-1","productId":"COLA","priceCents":150,"soldAt":"2026-12-21T00:10:10.874Z","simulated":false},"slot":{"id":"L01-1","qty":9},"replayed":false,"warnings":[]}}
```

If the slot is empty, the reply carries the error instead, and the server turns `ConflictError` into a 409:

```json
{"id":7,"ok":false,"error":{"type":"ConflictError","message":"Slot is sold out"}}
```

In demo mode the server gets a `DemoStore` instead of a `GridDBClient`. It has the same `request(operation, payload)` method, so the routes and the service don't change.

### Connecting to GridDB Cloud

When the worker starts, it loads the GridDB Java client into a JVM and opens the store. This is trimmed from `start_gridstore()` in `python/griddb_worker.py`:

```python
import os
from pathlib import Path
import jpype

lib = Path(__file__).resolve().parents[1] / "lib"
if not jpype.isJVMStarted():
    jpype.startJVM(classpath=[str(path) for path in sorted(lib.glob("*.jar"))])

import griddb_python as griddb  # import after the JVM is running

store = griddb.StoreFactory.get_instance().get_store(
    notification_provider=os.environ["GRIDDB_NOTIFICATION_PROVIDER"],
    cluster_name=os.environ["GRIDDB_CLUSTER_NAME"],
    database=os.environ["GRIDDB_DATABASE"],
    username=os.environ["GRIDDB_USERNAME"],
    password=os.environ["GRIDDB_PASSWORD"],
    ssl_mode=os.environ.get("GRIDDB_SSL_MODE", "PREFERRED"),
    connection_route="PUBLIC",
)
```

A few details matter here:

- **The four JARs.** `lib/` holds `gridstore.jar`, `gridstore-arrow.jar`, `arrow-memory-netty.jar`, and `gridstore-advanced.jar`. The last one comes from the GridDB Cloud download (step 3 of How to Run) and is needed for the Cloud's SSL connection. The worker refuses to start if any of them is missing.
- **`PUBLIC` must be uppercase.** It tells the client to use the public route. The app reads it from `GRIDDB_CONNECTION_ROUTE`; for private access over Azure VNet peering you leave it empty.
- **The connection is lazy.** `get_store` doesn't contact the cluster. The first container call does, which is why `npm run dev:griddb` makes one real request to prove the connection works.

The worker keeps this `store` for its whole life and closes it on shutdown.

### CRUD with the native client

All database work happens in the Python worker. The snippets below are trimmed from `python/init_schema.py` and `python/vending.py`.

**Create the containers.** `npm run init` defines each container once. A Collection uses its first column as the row key; a TimeSeries uses its timestamp. The 12 telemetry containers share one schema:

```python
import griddb_python as griddb

SALES = (("sale_id", "STRING"), ("machine_id", "STRING"), ("slot_id", "STRING"),
         ("product_id", "STRING"), ("price_cents", "INTEGER"),
         ("sold_at", "TIMESTAMP"), ("simulated", "BOOL"))
TELEMETRY = (("timestamp", "TIMESTAMP"), ("temperature", "DOUBLE"), ("door_open", "BOOL"))

def create(name, columns, kind):
    info = griddb.ContainerInfo(name, [[c, getattr(griddb.Type, t)] for c, t in columns],
                                type=kind, row_key=True)
    store.put_container(info, modifiable=False).close()

create("vending_demo_sales", SALES, griddb.ContainerType.COLLECTION)
for machine_id in ["L01", "L02", "L03", "L04", "C01", "C02", "C03", "C04", "S01", "S02", "S03", "S04"]:
    create(f"vending_demo_telemetry_{machine_id}", TELEMETRY, griddb.ContainerType.TIME_SERIES)
```

**Create a row.** `put` writes a row as a list, in column order. A sale and a temperature reading look like this:

```python
import datetime as dt
import uuid

now = dt.datetime.now(dt.timezone.utc)
sale_id = str(uuid.uuid4())  # the caller picks this

sales = store.get_container("vending_demo_sales")
sales.put([sale_id, "L01", "L01-1", "COLA", 150, now, False])
sales.close()

readings = store.get_container("vending_demo_telemetry_L01")
readings.put([now, 4.2, False])  # the app uses the sensor's own timestamp
readings.close()
```

**Read rows.** `get` fetches one row by key. `query` runs TQL and returns a row set. Getting a machine's latest reading is a query on its own TimeSeries:

```python
slots = store.get_container("vending_demo_slots")
slot = slots.get("L01-1")  # None if the key doesn't exist
slots.close()

readings = store.get_container("vending_demo_telemetry_L01")
rs = readings.query("SELECT * ORDER BY timestamp DESC LIMIT 1").fetch()
latest = rs.next() if rs.has_next() else None
rs.close()
readings.close()
```

**Update a row.** `put` on an existing key replaces the row, so an update is read, change, put. Taking one can out of a slot:

```python
slots = store.get_container("vending_demo_slots")
slot = slots.get("L01-1")
slot[3] -= 1          # qty
slots.put(slot)
slots.close()
```

**Delete.** The app never deletes rows. Sales and refills are history, and a sold-out slot simply has `qty = 0`. If you do need a hard delete, the client has `con.remove(key)`.

In the app these calls sit behind three small helpers in `python/vending.py`: `put`, `get`, and `read` (a TQL query). They differ from the snippets in one way: they open each container once and keep it open, because every open is an extra round trip to the Cloud. If a call fails, the helper drops that container and the next call opens it again. It never retries by itself, because a failed write may still have been saved.

### What happens if a request is sent twice?

Say a customer buys a cola, the server records the sale in GridDB, but the reply never reaches the machine because of a network blip. The machine can't tell whether the sale was saved, so it sends it again. Counting that sale twice would make the slot look emptier than it is and the revenue higher than it was.

Each kind of write guards against this in its own way:

- **Sales and refills carry an ID picked by the caller.** `saleId` and `restockId` are UUIDs the caller creates before sending, and they are the row keys. A retry reuses the same ID. The dashboard keeps the ID when a request times out, so pressing the button again retries the same sale rather than making a new one.
  - **New ID:** the row is saved (201).
  - **Same ID and same slot (and, for a refill, the same quantity):** nothing new is saved, and the existing row comes back with `replayed: true` (200). The slot is not touched again.
  - **Same ID, different slot or quantity:** the request is rejected (409).
- **Readings are keyed by their own timestamp.** The machine sends the time it took the reading, and that time is the TimeSeries row key. Sending the same reading twice writes the same row twice, which leaves exactly one row.
- **Events are keyed by their cause.** A sale's event is `<saleId>_sale`, and a temperature alert is `<machineId>_<reading time>_temp_alert`, so the same cause can't add two events. A retry doesn't write the event again, though: if the event failed to save the first time, the response carries a warning and the feed stays without it. The sale itself is safe.

## Sale, Restock, and Telemetry Lifecycles

![How the Vending Monitor works](assets/how-it-works.png)

*Figure 8. How the Vending Monitor works: a sale and a refill on the left, a cooler reading on the right, and the GridDB containers each step writes to.*

Here is one slot, `L01-3` (orange juice), through a sale, a refill, and a cooler failure on its machine. Say the slot has four bottles left.

1. **A sale.** A customer buys orange juice. The worker checks that the slot exists, is enabled, and is not empty, then writes a row to `sales` with the price at that moment, $2.00. Next it takes the slot from 4 to 3 and adds a `sale` event.
2. **The slot goes low.** 3 is the slot's par level, so the worker also adds a `low_stock` event, and the slot's bar turns amber. Three more sales take it to 0: a `sold_out` event, a red bar, and the cart button greys out. Another sale attempt returns 409 `Slot is sold out`.
3. **A refill.** The driver arrives and presses **+10**. The worker writes a row to `restocks` (10 added, 10 after), puts the slot back to 10, and adds a `restock` event. A refill that would overflow the slot is rejected with 400, and a refill on a full slot with 409.
4. **The cooler fails.** Machine L01 reports 6.8 °C, then 8.4 °C. The tile turns amber, then red. The 8.4 °C reading is the first one above the limit, so the worker adds a `temp_alert` event; later readings above 8 °C add nothing more.
5. **The cooler recovers.** A technician fixes it and the next reading is 5.1 °C. This is the first reading back under the limit, so the worker adds a `temp_ok` event and the tile goes straight back to green.

A few things worth knowing:

- **The sale comes first.** The sale row is written before the slot count is changed. If the slot update fails, the sale is still recorded and the API returns a warning saying the slot should be reconciled from sales and refills. The events and fleet sample are written last, and a failure there is also only a warning.
- **The price is copied into the sale.** Revenue for today comes from `sales.price_cents`, not from the current product price, so changing a price later doesn't rewrite history.
- **Alerts come from changes, not levels.** The worker compares each new reading with the machine's previous one, and only crossing the 8 °C line in either direction makes an event. A late reading, older than the latest one already stored, is saved but does not raise or clear an alert.

## Fleet Simulation

The simulator keeps the dashboard busy without a real fleet behind it, so you can watch stock fall, coolers drift, and the event feed fill up. It is stopped by default. Start and stop it with the **Start simulator** button in the dashboard header.

Every 5 seconds it does three things:

- **Sends a reading for every machine.** A healthy cooler drifts around 4 °C with a little noise. Each tick, a healthy cooler has a 2% chance of failing; a failed one warms by 0.5 to 1 °C per tick until it passes 11 °C, and then has a 30% chance per tick of being fixed. Doors are reported open 5% of the time.
- **Sells 1 to 3 items** from random slots that still have stock.
- **Sometimes sends a driver.** With a 15% chance, one sold-out slot is refilled to capacity.

Because sales outpace refills, slots slowly empty while the simulator runs. Use the **+N** buttons to refill them.

> **Note:** In live mode the simulator saves its made-up readings, sales, and refills to your GridDB Cloud database, under your container prefix, and they count toward "sales today". Use a dedicated prefix or database if you don't want sample data mixed with real data.

## Query Patterns and Examples

You can drive the whole app from the command line. Every dashboard action is a plain HTTP call to the Node.js server on port 3004, and every read ends in a fixed TQL query in the Python worker.

### Following one request end to end

Here is what happens when you ask for the last hour of one machine's temperature:

1. **The client calls the API:** `GET /api/machines/S02/telemetry?hours=1`.
2. **Node.js checks the input:** `VendingService.telemetryHistory` makes sure the machine ID is one of the 12 and `hours` is a whole number from 1 to 168, and returns 400 if not.
3. **Node.js hands it to the worker:** it writes `{"operation":"telemetry_history","machineId":"S02","hours":1,"id":…}` as one line to the worker's stdin.
4. **The worker runs TQL:** `telemetry_history` in `vending.py` queries the `telemetry_S02` TimeSeries for rows newer than an hour ago, newest first, up to 1,000 rows.
5. **The worker replies:** it puts the rows in oldest-first order, works out the minimum, average, and maximum temperature, and returns `{points, summary, tempMax, limit, possiblyTruncated}`.

### Trying the API

Start the app (live or demo), then run these from another terminal. The IDs are example UUIDs; use your own for new writes. Some commands use [jq](https://jqlang.org/) to pick out part of the response; install it, or drop the `| jq …` part to see the full JSON. The responses below come from a fresh demo run.

1. **See the fleet totals.** `/api/fleet` returns every machine with its slots, plus these totals:

   ```bash
   curl -s 'http://127.0.0.1:3004/api/fleet' | jq '.stats'
   ```

   ```json
   {"machines":12,"reporting":12,"hotMachines":1,"lowSlots":10,"soldOutSlots":10,"salesToday":0,"salesTodayTruncated":false,"revenueTodayCents":0}
   ```

2. **Record a sale.** Returns 201 with the sale and the slot's new quantity. Sending the same `saleId` again returns 200 with `replayed: true`, and the slot stays at 9:

   ```bash
   curl -X POST http://127.0.0.1:3004/api/sales \
     -H 'Content-Type: application/json' \
     -d '{"saleId":"5b5207cb-92ab-491e-b410-132535258ba1","slotId":"L01-1"}'
   ```

   ```json
   {"sale":{"id":"5b5207cb-92ab-491e-b410-132535258ba1","machineId":"L01","slotId":"L01-1","productId":"COLA","priceCents":150,"soldAt":"2026-12-21T00:10:10.874Z","simulated":false},"slot":{"id":"L01-1","qty":9},"replayed":false,"warnings":[]}
   ```

3. **Refill an empty slot.** `L02-1` starts sold out. This fills it to 10. Sending it again replays; refilling the now-full slot with a new ID returns 409:

   ```bash
   curl -X POST http://127.0.0.1:3004/api/restocks \
     -H 'Content-Type: application/json' \
     -d '{"restockId":"7b5207cb-92ab-491e-b410-132535258ba1","slotId":"L02-1","qty":10}'
   ```

   ```json
   {"restock":{"id":"7b5207cb-92ab-491e-b410-132535258ba1","timestamp":"2026-12-21T00:10:10.896Z","machineId":"L02","slotId":"L02-1","qtyAdded":10,"qtyAfter":10},"replayed":false,"warnings":[]}
   ```

4. **Send a warm reading.** This is what a machine's controller would send, stamped with the current time. The first reading above 8 °C reports `"transition":"temp_alert"`. Run the `curl` command again with the same `TS` and you get the same row back with `"transition":null`: the reading overwrote itself and no second alert was raised.

   ```bash
   TS=$(date -u +%Y-%m-%dT%H:%M:%SZ)
   curl -X POST http://127.0.0.1:3004/api/telemetry \
     -H 'Content-Type: application/json' \
     -d "{\"machineId\":\"S02\",\"temperature\":9.3,\"doorOpen\":false,\"timestamp\":\"$TS\"}"
   ```

   ```json
   {"machineId":"S02","reading":{"timestamp":"2026-12-21T00:10:10.000Z","temperature":9.3,"doorOpen":false},"hot":true,"transition":"temp_alert","warnings":[]}
   ```

   A reading older than the machine's latest one is stored but never raises an alert, so keep the simulator stopped while you try this. Readings more than 7 days old or more than 5 minutes in the future are rejected.

5. **Read the machine's history.** Returns the readings, oldest first, and a summary:

   ```bash
   curl -s 'http://127.0.0.1:3004/api/machines/S02/telemetry?hours=1'
   ```

   ```json
   {"machineId":"S02","points":[{"timestamp":"2026-12-21T00:10:00.751Z","temperature":4,"doorOpen":false},{"timestamp":"2026-12-21T00:10:10.000Z","temperature":9.3,"doorOpen":false}],"summary":{"min":4,"max":9.3,"avg":6.65},"tempMax":8,"limit":1000,"possiblyTruncated":false}
   ```

6. **See the event feed and the fleet history.**

   ```bash
   curl 'http://127.0.0.1:3004/api/events'
   curl 'http://127.0.0.1:3004/api/history?hours=24'
   ```

   ```json
   [{"id":"7b5207cb-92ab-491e-b410-132535258ba1_restock","timestamp":"2026-12-21T00:10:10.896Z","type":"restock","machineId":"L02","slotId":"L02-1","detail":"+10 → 10"},
    {"id":"5b5207cb-92ab-491e-b410-132535258ba1_sale","timestamp":"2026-12-21T00:10:10.874Z","type":"sale","machineId":"L01","slotId":"L01-1","detail":"Cola 150"},
    {"id":"S02_1797811810000_temp_alert","timestamp":"2026-12-21T00:10:10.000Z","type":"temp_alert","machineId":"S02","slotId":"","detail":"9.3 °C"}, …]
   ```

   Events are sorted by timestamp, newest first. A sale's `detail` holds the product name and the price in cents; the dashboard formats it as `Cola · $1.50`.

### TQL used by the worker

All reads go through `container.query(tql).fetch()` in `python/vending.py`. The browser never sends TQL: each query is written into the worker, and the only values put into it are a validated machine ID, a validated whole number (`hours`), or a timestamp the server works out itself.

| Purpose | Container | TQL | Used for |
| --- | --- | --- | --- |
| Machines | `machines` | `SELECT * ORDER BY machine_id ASC LIMIT 65` | The 12 tiles, in order |
| All slots | `slots` | `SELECT * ORDER BY slot_id ASC LIMIT 1001` | Stock per machine and fleet totals |
| Products | `products` | `SELECT * LIMIT 65` | Names and prices |
| Today's sales | `sales` | `SELECT * WHERE sold_at >= TIMESTAMP('<UTC midnight>') LIMIT 5001` | Sales and revenue today |
| Latest reading | `telemetry_<machine>` (TimeSeries) | `SELECT * ORDER BY timestamp DESC LIMIT 1` | Each tile's temperature, and alert changes |
| Reading window | `telemetry_<machine>` (TimeSeries) | `SELECT * WHERE timestamp > TIMESTAMPADD(HOUR, NOW(), -1) ORDER BY timestamp DESC LIMIT 1000` | The temperature chart |
| Recent events | `events` | `SELECT * ORDER BY timestamp DESC LIMIT 100` | `/api/events` |
| Fleet window | `fleet` (TimeSeries) | `SELECT * WHERE timestamp > TIMESTAMPADD(HOUR, NOW(), -24) ORDER BY timestamp DESC LIMIT 1000` | `/api/history` |

A few patterns are worth noticing:

- **One container per machine.** Because each machine has its own TimeSeries, "latest reading for S02" and "last hour for S02" only ever scan S02's rows. The container name is built from a validated machine ID, never from raw input.
- **One row past the limit.** Queries that must be complete (`LIMIT 1001`, `LIMIT 5001`) fetch one row more than the app expects. If that extra row comes back, the worker fails loudly or flags the count as truncated instead of quietly under-counting.
- **Keys instead of queries.** Sales, refills, and slots have stable IDs, so retries and updates fetch them with `get(key)` and need no TQL at all.

## Production Integration

The sales and readings here come from the dashboard and the simulator. In a real deployment they come from the machines: the payment terminal posts to `/api/sales` with its own transaction ID as the `saleId`, and the machine's controller (or an IoT gateway collecting from many machines) posts to `/api/telemetry` with its own reading time. Route planning can read the low and sold-out slots from `/api/fleet` to decide which machines the driver visits first.

Before that, keep credentials, raw TQL, and container selection off the browser, and add authentication per device and per operator, HTTPS, rate limits, and data retention. The API only accepts writes from loopback origins, which is fine for a local tool but is not authentication. Also schedule a reconciliation job that rebuilds each slot's quantity from its refills and sales, to repair any slot update that failed after its sale was saved.

Two operational notes. Building the fleet view reads the latest reading of every machine, one query per machine, and each manual sale or refill also records a fleet sample, which does the same. Over a public Cloud route that adds latency as the fleet grows, so cache the latest reading per machine in the worker or record fleet samples on a timer instead. And a native timeout kills the worker on purpose, because the write outcome is unknown; the API then fails every request until it is restarted.

## Future Work

- Server-side aggregation with TQL functions such as `TIME_AVG` and `MAX` on the telemetry containers, for daily temperature reports.
- Route planning: order the driver's stops by low and sold-out slots and distance.
- Price history: change prices without losing the old ones, and compare sales before and after.
- Demand per slot: learn which products sell where, and set capacity and par per machine.
- Alerts that go somewhere: send `temp_alert` to the on-call technician by SMS or chat.

## Conclusion

In this tutorial, we built a vending fleet monitor that answers two questions on one screen: which slots need a refill, and which coolers are failing. Each sale and refill becomes a row in a GridDB Collection, each temperature reading becomes a row in that machine's own TimeSeries, and the dashboard reads them back every 5 seconds.

A few design choices hold it together. Sales and refills are the source of truth: they are saved first, and the slot count, events, and fleet history follow, so a failed follow-up write never loses a sale. Every write is safe to retry, using caller-picked IDs for sales and refills and the device's own timestamp for readings. And temperature alerts come from comparing each reading with the one before it, so the feed shows each failure and recovery once, not every reading in between.

The same pattern carries beyond vending machines. Any fleet of devices that sells or dispenses something and reports a sensor value, such as coffee machines, smart lockers, or fuel pumps, fits the same Collections plus per-device TimeSeries design.

## Related Documentation

- GridDB Python client: <https://github.com/griddb/python_client>
- Connecting to GridDB Cloud from a local environment: <https://www.griddb.net/en/blog/connecting-to-griddb-cloud-v3-2-from-your-local-dev-environment-no-vpn-no-vnet-peering/>
- GridDB data model (Collections vs TimeSeries): <https://docs.griddb.net/architecture/data-model.html>
