"""Vending fleet operations. All mutations are serialized by one worker.

Sales and restocks are the authoritative records. Slot quantities are updated
right after them, and the event and fleet projections are best effort, because
the native API does not make writes to separate containers one transaction.
Telemetry rows are keyed by the device's own timestamp, so a resent reading
overwrites itself instead of creating a duplicate.
"""
import datetime as dt
import os
import random
import re
import uuid

UTC = dt.timezone.utc

SITE_OF = {"L": "Lobby", "C": "Campus", "S": "Station"}
MACHINE_IDS = [f"{s}0{n}" for s in ("L", "C", "S") for n in range(1, 5)]
MACHINE_PATTERN = r"(L0[1-4]|C0[1-4]|S0[1-4])"
SLOT_PATTERN = MACHINE_PATTERN + r"-[1-6]"
UUID_PATTERN = r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}"

# (product_id, name, price_cents, chilled). Slot N of every machine holds product N.
PRODUCTS = (
    ("COLA", "Cola", 150, True),
    ("WATER", "Water", 100, True),
    ("JUICE", "Orange juice", 200, True),
    ("COFFEE", "Iced coffee", 250, True),
    ("CHIPS", "Chips", 120, False),
    ("CANDY", "Candy bar", 110, False),
)
SLOT_CAPACITY = 10
PAR_LEVEL = 3
TEMP_TARGET = 4.0  # °C, cooler set point
TEMP_MAX = 8.0     # °C, above this chilled drinks are no longer safe to sell


class ConflictError(Exception):
    pass


def utc_now():
    return dt.datetime.now(UTC)


def aware(value):
    # The native client may return naive datetimes; GridDB stores UTC.
    return value if value.tzinfo else value.replace(tzinfo=UTC)


def iso(value):
    return value.astimezone(UTC).isoformat().replace("+00:00", "Z")


def identifier(value, pattern, label):
    if not isinstance(value, str) or not re.fullmatch(pattern, value):
        raise ValueError(f"Invalid {label}")
    return value


def hours_param(req):
    hours = req.get("hours", 24)
    if not isinstance(hours, int) or isinstance(hours, bool) or not 1 <= hours <= 168:
        raise ValueError("hours must be an integer from 1 to 168")
    return hours


def seed_qty(machine_index, slot_number):
    # Deterministic, so native and demo mode start with the same few low or empty slots.
    marker = (machine_index * 6 + slot_number) % 7
    return 0 if marker == 0 else 2 if marker == 3 else SLOT_CAPACITY


def sale_json(row):
    return dict(zip(("id", "machineId", "slotId", "productId", "priceCents", "soldAt", "simulated"), row))


def restock_json(row):
    return dict(zip(("id", "timestamp", "machineId", "slotId", "qtyAdded", "qtyAfter"), row))


def event_json(row):
    return dict(zip(("id", "timestamp", "type", "machineId", "slotId", "detail"), row))


def reading_json(row):
    if not row:
        return None
    return {"timestamp": aware(row[0]), "temperature": row[1], "doorOpen": row[2]}


class Vending:
    def __init__(self, store):
        self.store = store
        self.prefix = identifier(os.environ.get("VENDING_CONTAINER_PREFIX", "vending_demo"), r"[A-Za-z][A-Za-z0-9_]{0,40}", "container prefix")
        self.last_timestamp = dt.datetime.min.replace(tzinfo=UTC)
        self.handles = {}  # suffix -> open container, kept for the life of the worker
        self.sim = {}  # machine_id -> {"temp": float, "fault": bool}

    # ---- container helpers ---------------------------------------------

    def name(self, suffix):
        return f"{self.prefix}_{suffix}"

    def container(self, suffix):
        # Opening a container costs a round trip, so open each one once and keep it.
        con = self.handles.get(suffix)
        if con is None:
            con = self.store.get_container(self.name(suffix))
            if con is None:
                raise LookupError(f"Missing {self.name(suffix)}; run npm run init and npm run seed")
            self.handles[suffix] = con
        return con

    def use(self, suffix, action):
        con = self.container(suffix)
        try:
            return action(con)
        except Exception:
            # Drop the handle so the next call opens a fresh one. Never retry here: a failed write may have landed.
            self.handles.pop(suffix, None)
            try:
                con.close()
            except Exception:
                pass
            raise

    def read(self, suffix, tql):
        def fetch(con):
            rs = con.query(tql).fetch()
            try:
                rows = []
                while rs.has_next():
                    rows.append(rs.next())
                return rows
            finally:
                rs.close()
        return self.use(suffix, fetch)

    def get(self, suffix, key):
        return self.use(suffix, lambda con: con.get(key))

    def put(self, suffix, row):
        self.use(suffix, lambda con: con.put(row))

    def next_timestamp(self, now):
        # TimeSeries row keys must be unique; keep millisecond precision and strictly increasing.
        timestamp = now.replace(microsecond=(now.microsecond // 1000) * 1000)
        timestamp = max(timestamp, self.last_timestamp + dt.timedelta(milliseconds=1))
        self.last_timestamp = timestamp
        return timestamp

    def event(self, event_id, now, kind, machine_id, slot_id, detail):
        try:
            self.put("events", [event_id, now, kind, machine_id, slot_id, detail])
            return []
        except Exception:
            return [f"{kind} saved, but the event projection failed."]

    # ---- setup ---------------------------------------------------------

    def health(self):
        self.read("machines", "SELECT * LIMIT 1")  # a real request, even when the container is already open
        return {"status": "ok", "mode": "native", "database": "reachable"}

    def seed(self):
        created = {"machines": 0, "products": 0, "slots": 0}
        for pid, name, price, chilled in PRODUCTS:
            if self.get("products", pid) is None:
                self.put("products", [pid, name, price, chilled, True])
                created["products"] += 1
        for index, mid in enumerate(MACHINE_IDS):
            if self.get("machines", mid) is None:
                self.put("machines", [mid, SITE_OF[mid[0]], f"{SITE_OF[mid[0]]} #{mid[2]}", True])
                created["machines"] += 1
            for number, (pid, *_rest) in enumerate(PRODUCTS, start=1):
                sid = f"{mid}-{number}"
                if self.get("slots", sid) is None:
                    self.put("slots", [sid, mid, pid, seed_qty(index, number), SLOT_CAPACITY, PAR_LEVEL, True])
                    created["slots"] += 1
        now = utc_now()
        warnings = []
        for mid in MACHINE_IDS:
            if self.latest_reading(mid) is None:
                warnings += self.telemetry({"machineId": mid, "temperature": TEMP_TARGET, "doorOpen": False, "timestamp": iso(now)})["warnings"]
        warnings += self.record_fleet(now)
        return {"created": created, "warnings": warnings}

    # ---- reads ---------------------------------------------------------

    def latest_reading(self, machine_id):
        rows = self.read(f"telemetry_{machine_id}", "SELECT * ORDER BY timestamp DESC LIMIT 1")
        return rows[0] if rows else None

    def slots_all(self):
        rows = self.read("slots", "SELECT * ORDER BY slot_id ASC LIMIT 1001")
        if len(rows) > 1000:
            raise RuntimeError("Slot limit exceeded; fleet totals would be incomplete")
        return rows

    def products(self):
        return {r[0]: {"name": r[1], "priceCents": r[2], "chilled": r[3], "enabled": r[4]} for r in self.read("products", "SELECT * LIMIT 65")}

    def snapshot(self):
        now = utc_now()
        machines = self.read("machines", "SELECT * ORDER BY machine_id ASC LIMIT 65")
        products = self.products()
        slots = self.slots_all()
        day = iso(now.replace(hour=0, minute=0, second=0, microsecond=0))
        sales = self.read("sales", f"SELECT * WHERE sold_at >= TIMESTAMP('{day}') LIMIT 5001")
        by_machine = {}
        for row in slots:
            product = products.get(row[2], {"name": row[2], "priceCents": 0})
            by_machine.setdefault(row[1], []).append({
                "id": row[0], "productId": row[2], "name": product["name"], "priceCents": product["priceCents"],
                "qty": row[3], "capacity": row[4], "parLevel": row[5], "enabled": row[6],
                "low": 0 < row[3] <= row[5], "soldOut": row[3] == 0,
            })
        sold = {}
        for row in sales[:5000]:
            count, revenue = sold.get(row[1], (0, 0))
            sold[row[1]] = (count + 1, revenue + row[4])
        result = []
        for mid, site, location, enabled in machines:
            reading = reading_json(self.latest_reading(mid))
            machine_slots = by_machine.get(mid, [])
            count, revenue = sold.get(mid, (0, 0))
            result.append({
                "id": mid, "site": site, "location": location, "enabled": enabled,
                "temperature": reading["temperature"] if reading else None,
                "doorOpen": reading["doorOpen"] if reading else False,
                "lastSeen": reading["timestamp"] if reading else None,
                "hot": bool(reading and reading["temperature"] > TEMP_MAX),
                "stockUnits": sum(s["qty"] for s in machine_slots),
                "capacityUnits": sum(s["capacity"] for s in machine_slots),
                "lowSlots": sum(1 for s in machine_slots if s["low"]),
                "soldOutSlots": sum(1 for s in machine_slots if s["soldOut"]),
                "salesToday": count, "revenueTodayCents": revenue,
                "slots": machine_slots,
            })
        stale = now - dt.timedelta(minutes=10)
        stats = {
            "machines": len(result),
            "reporting": sum(1 for m in result if m["lastSeen"] and m["lastSeen"] >= stale),
            "hotMachines": sum(1 for m in result if m["hot"]),
            "lowSlots": sum(m["lowSlots"] for m in result),
            "soldOutSlots": sum(m["soldOutSlots"] for m in result),
            "salesToday": min(len(sales), 5000),
            "salesTodayTruncated": len(sales) > 5000,
            "revenueTodayCents": sum(m["revenueTodayCents"] for m in result),
        }
        return {"mode": "native", "generatedAt": now, "tempMax": TEMP_MAX, "machines": result, "stats": stats}

    def events(self):
        return [event_json(row) for row in self.read("events", "SELECT * ORDER BY timestamp DESC LIMIT 100")]

    def history(self, req):
        hours = hours_param(req)
        rows = self.read("fleet", f"SELECT * WHERE timestamp > TIMESTAMPADD(HOUR, NOW(), -{hours}) ORDER BY timestamp DESC LIMIT 1000")
        rows.reverse()
        return {"points": [dict(zip(("timestamp", "stockUnits", "lowSlots", "hotMachines"), row)) for row in rows], "limit": 1000, "possiblyTruncated": len(rows) == 1000}

    def telemetry_history(self, req):
        mid = identifier(req.get("machineId"), MACHINE_PATTERN, "machine ID")
        hours = hours_param(req)
        rows = self.read(f"telemetry_{mid}", f"SELECT * WHERE timestamp > TIMESTAMPADD(HOUR, NOW(), -{hours}) ORDER BY timestamp DESC LIMIT 1000")
        rows.reverse()
        temps = [row[1] for row in rows]
        summary = {"min": min(temps), "max": max(temps), "avg": round(sum(temps) / len(temps), 2)} if temps else None
        return {"machineId": mid, "points": [reading_json(row) for row in rows], "summary": summary, "tempMax": TEMP_MAX, "limit": 1000, "possiblyTruncated": len(rows) == 1000}

    # ---- writes --------------------------------------------------------

    def sell(self, req):
        sale_id = identifier(req.get("saleId"), UUID_PATTERN, "sale ID").lower()
        slot_id = identifier(req.get("slotId"), SLOT_PATTERN, "slot ID")
        existing = self.get("sales", sale_id)
        if existing is not None:
            if existing[2] != slot_id:
                raise ConflictError("Sale ID was already used for a different slot")
            return {"sale": sale_json(existing), "slot": None, "replayed": True, "warnings": []}
        slot = self.get("slots", slot_id)
        if slot is None or not slot[6]:
            raise LookupError("Slot is missing or disabled")
        machine = self.get("machines", slot[1])
        if machine is None or not machine[3]:
            raise LookupError("Machine is missing or disabled")
        if slot[3] <= 0:
            raise ConflictError("Slot is sold out")
        product = self.get("products", slot[2])
        if product is None or not product[4]:
            raise LookupError("Product is missing or disabled")
        now = utc_now()
        sale = [sale_id, slot[1], slot_id, slot[2], product[2], now, bool(req.get("simulated", False))]
        self.put("sales", sale)
        warnings = []
        slot = list(slot)
        slot[3] -= 1
        try:
            self.put("slots", slot)
        except Exception:
            warnings.append("Sale saved, but the slot count was not updated. Reconcile the slot from sales and restocks.")
        warnings += self.event(f"{sale_id}_sale", now, "sale", slot[1], slot_id, f"{product[1]} {product[2]}")
        if slot[3] == 0:
            warnings += self.event(f"{sale_id}_sold_out", now, "sold_out", slot[1], slot_id, product[1])
        elif slot[3] == slot[5]:
            warnings += self.event(f"{sale_id}_low", now, "low_stock", slot[1], slot_id, f"{product[1]} {slot[3]} left")
        if not req.get("simulated"):
            warnings += self.record_fleet(now)
        return {"sale": sale_json(sale), "slot": {"id": slot_id, "qty": slot[3]}, "replayed": False, "warnings": warnings}

    def restock(self, req):
        restock_id = identifier(req.get("restockId"), UUID_PATTERN, "restock ID").lower()
        slot_id = identifier(req.get("slotId"), SLOT_PATTERN, "slot ID")
        qty = req.get("qty")
        if not isinstance(qty, int) or isinstance(qty, bool) or not 1 <= qty <= 100:
            raise ValueError("qty must be an integer from 1 to 100")
        existing = self.get("restocks", restock_id)
        if existing is not None:
            if existing[3] != slot_id or existing[4] != qty:
                raise ConflictError("Restock ID was already used for a different restock")
            return {"restock": restock_json(existing), "replayed": True, "warnings": []}
        slot = self.get("slots", slot_id)
        if slot is None or not slot[6]:
            raise LookupError("Slot is missing or disabled")
        if slot[3] >= slot[4]:
            raise ConflictError(f"Slot is already full ({slot[4]})")
        if slot[3] + qty > slot[4]:
            raise ValueError(f"Slot holds at most {slot[4]}; it has {slot[3]}, so add at most {slot[4] - slot[3]}")
        now = utc_now()
        row = [restock_id, now, slot[1], slot_id, qty, slot[3] + qty]
        self.put("restocks", row)
        warnings = []
        slot = list(slot)
        slot[3] += qty
        try:
            self.put("slots", slot)
        except Exception:
            warnings.append("Restock saved, but the slot count was not updated. Reconcile the slot from sales and restocks.")
        warnings += self.event(f"{restock_id}_restock", now, "restock", slot[1], slot_id, f"+{qty} → {slot[3]}")
        if not req.get("simulated"):
            warnings += self.record_fleet(now)
        return {"restock": restock_json(row), "replayed": False, "warnings": warnings}

    def telemetry(self, req):
        mid = identifier(req.get("machineId"), MACHINE_PATTERN, "machine ID")
        temperature = req.get("temperature")
        if not isinstance(temperature, (int, float)) or isinstance(temperature, bool) or not -30 <= temperature <= 60:
            raise ValueError("temperature must be a number from -30 to 60")
        door_open = req.get("doorOpen", False)
        if not isinstance(door_open, bool):
            raise ValueError("doorOpen must be true or false")
        now = utc_now()
        raw = req.get("timestamp")
        try:
            timestamp = dt.datetime.fromisoformat(raw.replace("Z", "+00:00")) if isinstance(raw, str) else now
        except ValueError:
            raise ValueError("timestamp must be an ISO 8601 date-time") from None
        if timestamp.tzinfo is None:
            raise ValueError("timestamp must include a time zone, for example 2026-01-01T12:00:00Z")
        timestamp = timestamp.astimezone(UTC).replace(microsecond=(timestamp.microsecond // 1000) * 1000)
        if timestamp > now + dt.timedelta(minutes=5) or timestamp < now - dt.timedelta(days=7):
            raise ValueError("timestamp must be within the last 7 days")
        previous = self.latest_reading(mid)
        # Same machine + same timestamp = same row, so a resent reading is a harmless overwrite.
        self.put(f"telemetry_{mid}", [timestamp, float(temperature), door_open])
        warnings, transition = [], None
        if previous is None or timestamp >= aware(previous[0]):
            was_hot = previous is not None and previous[1] > TEMP_MAX
            hot = temperature > TEMP_MAX
            stamp = int(timestamp.timestamp() * 1000)
            if hot and not was_hot:
                transition = "temp_alert"
                warnings += self.event(f"{mid}_{stamp}_temp_alert", timestamp, "temp_alert", mid, "", f"{temperature:.1f} °C")
            elif was_hot and not hot:
                transition = "temp_ok"
                warnings += self.event(f"{mid}_{stamp}_temp_ok", timestamp, "temp_ok", mid, "", f"{temperature:.1f} °C")
        reading = {"timestamp": timestamp, "temperature": float(temperature), "doorOpen": door_open}
        return {"machineId": mid, "reading": reading, "hot": temperature > TEMP_MAX, "transition": transition, "warnings": warnings}

    def record_fleet(self, now, hot=None):
        try:
            slots = self.slots_all()
            if hot is None:
                hot = 0
                for mid in MACHINE_IDS:
                    reading = self.latest_reading(mid)
                    hot += 1 if reading and reading[1] > TEMP_MAX else 0
            low = sum(1 for row in slots if row[6] and row[3] <= row[5])
            self.put("fleet", [self.next_timestamp(now), sum(row[3] for row in slots), low, hot])
            return []
        except Exception:
            return ["Fleet state is available, but fleet history is incomplete."]

    # ---- simulator -----------------------------------------------------

    def next_temperature(self, mid):
        state = self.sim.get(mid)
        if state is None:
            reading = self.latest_reading(mid)
            state = self.sim[mid] = {"temp": reading[1] if reading else TEMP_TARGET, "fault": False}
        if state["fault"]:
            state["temp"] += random.uniform(0.5, 1.0)
            if state["temp"] > 11 and random.random() < 0.3:
                state["fault"] = False  # a technician fixed the cooler
        else:
            state["temp"] += (TEMP_TARGET - state["temp"]) * 0.3 + random.uniform(-0.3, 0.3)
            if random.random() < 0.02:
                state["fault"] = True
        return round(state["temp"], 1)

    def simulate(self):
        now = utc_now()
        warnings, hot = [], 0
        for mid in MACHINE_IDS:
            result = self.telemetry({"machineId": mid, "temperature": self.next_temperature(mid), "doorOpen": random.random() < 0.05, "timestamp": iso(now)})
            hot += 1 if result["hot"] else 0
            warnings += result["warnings"]
        slots = [row for row in self.slots_all() if row[6]]
        sales = 0
        for row in random.sample([r for r in slots if r[3] > 0], k=min(random.randint(1, 3), sum(1 for r in slots if r[3] > 0))):
            result = self.sell({"saleId": str(uuid.uuid4()), "slotId": row[0], "simulated": True})
            warnings += result["warnings"]
            sales += 1
        empty = [r for r in self.slots_all() if r[6] and r[3] == 0]
        restocked = None
        if empty and random.random() < 0.15:
            # A route driver refills one empty slot.
            row = random.choice(empty)
            result = self.restock({"restockId": str(uuid.uuid4()), "slotId": row[0], "qty": row[4], "simulated": True})
            warnings += result["warnings"]
            restocked = row[0]
        warnings += self.record_fleet(now, hot)
        return {"sales": sales, "restocked": restocked, "hotMachines": hot, "warnings": warnings}
