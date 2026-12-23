"""Create vending containers; refuse incompatible schemas without changing data."""
import os
import re

MACHINES = (("machine_id", "STRING"), ("site", "STRING"), ("location", "STRING"), ("enabled", "BOOL"))
PRODUCTS = (("product_id", "STRING"), ("name", "STRING"), ("price_cents", "INTEGER"), ("chilled", "BOOL"), ("enabled", "BOOL"))
SLOTS = (("slot_id", "STRING"), ("machine_id", "STRING"), ("product_id", "STRING"), ("qty", "INTEGER"), ("capacity", "INTEGER"), ("par_level", "INTEGER"), ("enabled", "BOOL"))
SALES = (("sale_id", "STRING"), ("machine_id", "STRING"), ("slot_id", "STRING"), ("product_id", "STRING"), ("price_cents", "INTEGER"), ("sold_at", "TIMESTAMP"), ("simulated", "BOOL"))
RESTOCKS = (("restock_id", "STRING"), ("timestamp", "TIMESTAMP"), ("machine_id", "STRING"), ("slot_id", "STRING"), ("qty_added", "INTEGER"), ("qty_after", "INTEGER"))
EVENTS = (("event_id", "STRING"), ("timestamp", "TIMESTAMP"), ("event_type", "STRING"), ("machine_id", "STRING"), ("slot_id", "STRING"), ("detail", "STRING"))
FLEET = (("timestamp", "TIMESTAMP"), ("stock_units", "INTEGER"), ("low_slots", "INTEGER"), ("hot_machines", "INTEGER"))
TELEMETRY = (("timestamp", "TIMESTAMP"), ("temperature", "DOUBLE"), ("door_open", "BOOL"))


def machine_ids():
    return [f"{site}0{number}" for site in ("L", "C", "S") for number in range(1, 5)]


def initialize(store):
    import griddb_python as griddb
    prefix = os.environ.get("VENDING_CONTAINER_PREFIX", "vending_demo")
    if not re.fullmatch(r"[A-Za-z][A-Za-z0-9_]{0,40}", prefix):
        raise ValueError("Invalid VENDING_CONTAINER_PREFIX")
    schemas = [
        ("machines", "COLLECTION", MACHINES),
        ("products", "COLLECTION", PRODUCTS),
        ("slots", "COLLECTION", SLOTS),
        ("sales", "COLLECTION", SALES),
        ("restocks", "COLLECTION", RESTOCKS),
        ("events", "COLLECTION", EVENTS),
        ("fleet", "TIME_SERIES", FLEET),
    ]
    schemas += [(f"telemetry_{mid}", "TIME_SERIES", TELEMETRY) for mid in machine_ids()]
    results = []
    for suffix, kind, columns in schemas:
        name = f"{prefix}_{suffix}"
        info = griddb.ContainerInfo(name, [[c, getattr(griddb.Type, t)] for c, t in columns], type=getattr(griddb.ContainerType, kind), row_key=True)
        container = store.get_container(name)
        if container is not None:
            container.close()
            existing = store.get_container_info(name)
            actual = (existing.type.name, bool(existing.row_key), tuple((c[0], c[1].name) for c in existing.column_info_list))
            if actual != (kind, True, columns):
                raise RuntimeError(f"Incompatible schema: {name}; no existing data was deleted")
            results.append({"name": name, "status": "unchanged"})
        else:
            container = store.put_container(info, modifiable=False)
            container.close()
            results.append({"name": name, "status": "created"})
    return results
