"""Exercise vending.py without GridDB: an in-memory stand-in for the native store.

Run from apps/native-bridge:  python3 -m unittest discover -s python
"""
import datetime as dt
import re
import unittest
import uuid

import init_schema
import vending

SCHEMAS = {
    "machines": init_schema.MACHINES, "products": init_schema.PRODUCTS, "slots": init_schema.SLOTS,
    "sales": init_schema.SALES, "restocks": init_schema.RESTOCKS, "events": init_schema.EVENTS,
    "fleet": init_schema.FLEET,
}


class FakeVending(vending.Vending):
    """Overrides only the container helpers; every domain method is the real one."""

    def __init__(self):
        super().__init__(store=None)
        self.data = {}

    def table(self, suffix):
        return self.data.setdefault(suffix, {})

    def container(self, suffix):
        class Handle:
            def close(self):
                pass
        return Handle()

    def get(self, suffix, key):
        row = self.table(suffix).get(key)
        return list(row) if row is not None else None

    def put(self, suffix, row):
        self.table(suffix)[row[0]] = list(row)

    def read(self, suffix, tql):
        columns = [c for c, _ in SCHEMAS.get(suffix, init_schema.TELEMETRY)]
        rows = [list(r) for r in self.table(suffix).values()]
        since = re.search(r"(\w+) >= TIMESTAMP\('([^']+)'\)", tql)
        if since:
            index, start = columns.index(since.group(1)), dt.datetime.fromisoformat(since.group(2).replace("Z", "+00:00"))
            rows = [r for r in rows if r[index] >= start]
        order = re.search(r"ORDER BY (\w+) (ASC|DESC)", tql)
        if order:
            rows.sort(key=lambda r: r[columns.index(order.group(1))], reverse=order.group(2) == "DESC")
        limit = re.search(r"LIMIT (\d+)", tql)
        return rows[: int(limit.group(1))] if limit else rows


def new_id():
    return str(uuid.uuid4())


class VendingTest(unittest.TestCase):
    def setUp(self):
        self.v = FakeVending()
        self.seeded = self.v.seed()

    def slot(self, slot_id):
        return self.v.get("slots", slot_id)

    def test_seed_is_idempotent_and_matches_demo_layout(self):
        self.assertEqual(self.seeded["created"], {"machines": 12, "products": 6, "slots": 72})
        self.assertEqual(self.v.seed()["created"], {"machines": 0, "products": 0, "slots": 0})
        self.assertEqual(self.slot("L02-1")[3], 0)
        self.assertEqual(self.slot("L01-3")[3], 2)
        snap = self.v.snapshot()
        self.assertEqual(snap["stats"]["machines"], 12)
        self.assertEqual(snap["stats"]["reporting"], 12)
        self.assertEqual(snap["stats"]["hotMachines"], 0)

    def test_sale_replay_and_sold_out(self):
        sale_id = new_id()
        first = self.v.sell({"saleId": sale_id, "slotId": "L01-2"})
        self.assertFalse(first["replayed"])
        self.assertEqual(first["slot"]["qty"], 9)
        self.assertTrue(self.v.sell({"saleId": sale_id, "slotId": "L01-2"})["replayed"])
        self.assertEqual(self.slot("L01-2")[3], 9)
        with self.assertRaises(vending.ConflictError):
            self.v.sell({"saleId": sale_id, "slotId": "L01-1"})
        with self.assertRaises(vending.ConflictError):
            self.v.sell({"saleId": new_id(), "slotId": "L02-1"})
        stats = self.v.snapshot()["stats"]
        self.assertEqual((stats["salesToday"], stats["revenueTodayCents"]), (1, 100))

    def test_restock_replay_and_capacity(self):
        restock_id = new_id()
        self.assertEqual(self.v.restock({"restockId": restock_id, "slotId": "L02-1", "qty": 10})["restock"]["qtyAfter"], 10)
        self.assertTrue(self.v.restock({"restockId": restock_id, "slotId": "L02-1", "qty": 10})["replayed"])
        self.assertEqual(self.slot("L02-1")[3], 10)
        with self.assertRaises(vending.ConflictError):
            self.v.restock({"restockId": new_id(), "slotId": "L02-1", "qty": 1})
        with self.assertRaises(ValueError):
            self.v.restock({"restockId": new_id(), "slotId": "L01-3", "qty": 9})

    def test_temperature_alert_transitions(self):
        base = vending.utc_now().replace(microsecond=0)
        stamp = lambda m: vending.iso(base + dt.timedelta(minutes=m))
        self.assertEqual(self.v.telemetry({"machineId": "S01", "temperature": 9.0, "timestamp": stamp(1)})["transition"], "temp_alert")
        self.assertIsNone(self.v.telemetry({"machineId": "S01", "temperature": 9.4, "timestamp": stamp(2)})["transition"])
        self.assertEqual(self.v.telemetry({"machineId": "S01", "temperature": 5.0, "timestamp": stamp(3)})["transition"], "temp_ok")
        self.v.telemetry({"machineId": "S01", "temperature": 5.0, "timestamp": stamp(3)})
        self.assertEqual(len(self.v.table("telemetry_S01")), 4)
        with self.assertRaises(ValueError):
            self.v.telemetry({"machineId": "S01", "temperature": 5.0, "timestamp": "2026-01-01T00:00:00"})

    def test_simulate(self):
        result = self.v.simulate()
        self.assertTrue(1 <= result["sales"] <= 3)
        self.assertEqual(result["warnings"], [])
        self.assertEqual(self.v.snapshot()["stats"]["salesToday"], result["sales"])
        self.assertEqual(len(self.v.table("fleet")), 2)



class HandleTest(unittest.TestCase):
    """The container helpers themselves, against a store that counts what it is asked to do."""

    def setUp(self):
        test = self
        self.opened, self.closed, self.fail = [], [], False

        class Con:
            def get(self, key):
                if test.fail:
                    raise OSError("connection lost")
                return [key]

            def close(self):
                test.closed.append(self)

        class Store:
            def get_container(self, name):
                if name.endswith("_absent"):
                    return None
                test.opened.append(name)
                return Con()

        self.app = vending.Vending(Store())

    def test_container_is_opened_once_and_reopened_after_a_failure(self):
        self.app.get("machines", "A")
        self.app.get("machines", "B")
        self.assertEqual(len(self.opened), 1)
        self.fail = True
        with self.assertRaises(OSError):
            self.app.get("machines", "A")
        self.assertEqual((len(self.opened), len(self.closed)), (1, 1), "a failure is not retried")
        self.fail = False
        self.assertEqual(self.app.get("machines", "A"), ["A"])
        self.assertEqual(len(self.opened), 2)

    def test_missing_container_is_reported_and_not_remembered(self):
        for _ in range(2):
            with self.assertRaises(LookupError):
                self.app.get("absent", "A")
        self.assertEqual(self.app.handles, {})


if __name__ == "__main__":
    unittest.main()
