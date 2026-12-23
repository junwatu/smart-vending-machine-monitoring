# Data Model

Column reference for the GridDB containers used by the Vending Monitor. The schema is defined in [`apps/native-bridge/python/init_schema.py`](../apps/native-bridge/python/init_schema.py); `npm run init` creates these containers and refuses incompatible schemas without deleting data.

All container names begin with `VENDING_CONTAINER_PREFIX` (default `vending_demo`), for example `vending_demo_sales`.

References between containers (such as `slots.machine_id`) are kept by the app; GridDB does not enforce them.

## Containers

| Suffix | Type | Purpose |
| --- | --- | --- |
| `machines` | Collection | Machine metadata (site, location, enabled) |
| `products` | Collection | Product catalog with price |
| `slots` | Collection | Current quantity per slot |
| `sales` | Collection | Authoritative sales, one row per vend |
| `restocks` | Collection | Authoritative refills |
| `events` | Collection | Sale, restock, low-stock, sold-out, and temperature-alert feed |
| `fleet` | TimeSeries | Fleet stock, low slots, and warm machines over time |
| `telemetry_<machine>` | TimeSeries | One container per machine: temperature and door state |

## `machines` Collection

| Column | Type | Description |
| --- | --- | --- |
| `machine_id` | STRING, row key | `L01`–`L04`, `C01`–`C04`, `S01`–`S04` |
| `site` | STRING | `Lobby`, `Campus`, or `Station` |
| `location` | STRING | Display label, for example `Lobby #1` |
| `enabled` | BOOL | Disabled machines cannot sell |

## `products` Collection

| Column | Type | Description |
| --- | --- | --- |
| `product_id` | STRING, row key | `COLA`, `WATER`, `JUICE`, `COFFEE`, `CHIPS`, `CANDY` |
| `name` | STRING | Display name |
| `price_cents` | INTEGER | Price in cents |
| `chilled` | BOOL | Needs refrigeration |
| `enabled` | BOOL | Disabled products cannot sell |

## `slots` Collection

| Column | Type | Description |
| --- | --- | --- |
| `slot_id` | STRING, row key | `<machine>-<1..6>`, for example `L01-3` |
| `machine_id` | STRING | Machine reference |
| `product_id` | STRING | Product reference; slot N holds product N |
| `qty` | INTEGER | Units in the slot now |
| `capacity` | INTEGER | Maximum units (10) |
| `par_level` | INTEGER | At or below this the slot is low (3) |
| `enabled` | BOOL | Disabled slots cannot sell or restock |

## `sales` Collection

| Column | Type | Description |
| --- | --- | --- |
| `sale_id` | STRING, row key | Caller-generated UUID; a retry with the same ID is replayed, not sold twice |
| `machine_id` | STRING | Machine reference |
| `slot_id` | STRING | Slot reference |
| `product_id` | STRING | Product at the time of sale |
| `price_cents` | INTEGER | Price at the time of sale |
| `sold_at` | TIMESTAMP | UTC |
| `simulated` | BOOL | Written by the simulator |

## `restocks` Collection

| Column | Type | Description |
| --- | --- | --- |
| `restock_id` | STRING, row key | Caller-generated UUID |
| `timestamp` | TIMESTAMP | UTC |
| `machine_id` | STRING | Machine reference |
| `slot_id` | STRING | Slot reference |
| `qty_added` | INTEGER | Units added |
| `qty_after` | INTEGER | Slot quantity after the refill |

## `events` Collection

| Column | Type | Description |
| --- | --- | --- |
| `event_id` | STRING, row key | Derived from the source row, so one cause can't add two events |
| `timestamp` | TIMESTAMP | UTC |
| `event_type` | STRING | `sale`, `restock`, `low_stock`, `sold_out`, `temp_alert`, `temp_ok` |
| `machine_id` | STRING | Machine reference |
| `slot_id` | STRING | Slot reference, empty for temperature events |
| `detail` | STRING | Short description |

## `fleet` TimeSeries

| Column | Type | Description |
| --- | --- | --- |
| `timestamp` | TIMESTAMP, row key | UTC, strictly increasing |
| `stock_units` | INTEGER | Units across all slots |
| `low_slots` | INTEGER | Enabled slots at or below par (including empty) |
| `hot_machines` | INTEGER | Machines whose latest reading is above 8 °C |

## `telemetry_<machine>` TimeSeries

| Column | Type | Description |
| --- | --- | --- |
| `timestamp` | TIMESTAMP, row key | The device's own reading time; a resent reading overwrites itself |
| `temperature` | DOUBLE | Cooler temperature in °C; above 8.0 raises an alert |
| `door_open` | BOOL | Door sensor |
