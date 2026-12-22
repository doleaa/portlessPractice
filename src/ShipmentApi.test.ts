import {beforeEach, describe, expect, it} from "vitest";
import {ShipmentApi} from "./index";
import {RawEvent, UspsEvent, YunEvent} from "./types";

const yun = (status_code: YunEvent["status_code"], ts: number, location?: string, waybill = "YT1"): YunEvent =>
    ({carrier: "yun", waybill, status_code, ts, ...(location && {location})});

const usps = (
    eventType: UspsEvent["eventType"],
    eventTime: string,
    place: Pick<UspsEvent, "city" | "state"> = {},
    trackingNumber = "9400A",
): UspsEvent => ({carrier: "usps", trackingNumber, eventType, eventTime, ...place});

// Yun timestamps are unix seconds.
const at = (seconds: number) => new Date(seconds * 1000);

describe("ShipmentApi", () => {
    let api: ShipmentApi;
    const yunShipment = (waybill = "YT1") => api.getShipment("YUN", waybill);
    const latest = (waybill = "YT1") => yunShipment(waybill)?.latestStatus;
    const historyOf = (waybill = "YT1") => [...(yunShipment(waybill)?.history.values() ?? [])];

    beforeEach(() => {
        api = new ShipmentApi();
    });

    describe("getShipment", () => {
        it("returns undefined for a shipment it has never seen", () => {
            expect(api.getShipment("YUN", "NOPE")).toBeUndefined();
        });

        it("returns undefined before any events have been handled", () => {
            api.handleEvents([]);
            expect(yunShipment()).toBeUndefined();
        });

        it("needs the right carrier: the same tracking number under another carrier is a different shipment", () => {
            api.handleEvents([yun("PU", 100)]);
            expect(api.getShipment("YUN", "YT1")).toBeDefined();
            expect(api.getShipment("USPS", "YT1")).toBeUndefined();
        });

        it("treats tracking numbers as case-sensitive", () => {
            api.handleEvents([yun("PU", 100)]);
            expect(api.getShipment("YUN", "yt1")).toBeUndefined();
        });
    });

    describe("first event for a shipment", () => {
        it("builds the latest status and a one-entry history", () => {
            api.handleEvents([yun("PU", 100, "Shenzhen")]);
            expect(latest()).toEqual({
                lastPackageStatus: "PICKED_UP",
                lastUpdated: at(100),
                lastKnownLocation: "Shenzhen",
                lastKnownLocationDate: at(100),
            });
            expect(historyOf()).toEqual([{
                carrier: "YUN",
                trackingNumber: "YT1",
                packageStatus: "PICKED_UP",
                timestamp: at(100),
                location: "Shenzhen",
            }]);
        });

        it("with no location, uses an empty location dated to lastUpdated", () => {
            api.handleEvents([yun("PU", 100)]);
            expect(latest()).toMatchObject({lastKnownLocation: "", lastKnownLocationDate: at(100)});
        });

        it("works the same for USPS events", () => {
            api.handleEvents([usps("ACCEPTED", "2026-12-02T18:30:00-05:00", {city: "Jersey City", state: "NJ"})]);
            expect(api.getShipment("USPS", "9400A")?.latestStatus).toEqual({
                lastPackageStatus: "PICKED_UP",
                lastUpdated: new Date("2026-12-02T23:30:00Z"),
                lastKnownLocation: "Jersey City, NJ",
                lastKnownLocationDate: new Date("2026-12-02T23:30:00Z"),
            });
        });
    });

    describe("invalid events", () => {
        const unknownCarrier = {carrier: "dhl", id: "X1"} as unknown as RawEvent;
        const unknownStatus = yun("ZZ" as YunEvent["status_code"], 500, "Nowhere");
        const badDate = usps("DELIVERED", "not a date", {city: "Nowhere"});

        it("does not create a shipment from invalid events alone", () => {
            api.handleEvents([unknownCarrier, unknownStatus, badDate]);
            expect(yunShipment()).toBeUndefined();
            expect(api.getShipment("USPS", "9400A")).toBeUndefined();
        });

        it("skips invalid events mixed in with valid ones", () => {
            api.handleEvents([unknownStatus, yun("PU", 100), unknownCarrier]);
            expect(latest()?.lastPackageStatus).toBe("PICKED_UP");
            expect(historyOf()).toHaveLength(1);
        });

        it("ignores a later invalid event, even one with a newer time or a location", () => {
            api.handleEvents([yun("PU", 100, "Shenzhen")]);
            api.handleEvents([unknownStatus]);
            expect(latest()).toMatchObject({
                lastPackageStatus: "PICKED_UP",
                lastUpdated: at(100),
                lastKnownLocation: "Shenzhen",
            });
            expect(historyOf()).toHaveLength(1);
        });

        it("ignores an event with an unparseable date for an existing USPS shipment", () => {
            api.handleEvents([usps("ACCEPTED", "2026-12-01T00:00:00Z", {city: "Newark"})]);
            api.handleEvents([badDate]);
            expect(api.getShipment("USPS", "9400A")?.latestStatus).toMatchObject({
                lastPackageStatus: "PICKED_UP",
                lastKnownLocation: "Newark",
            });
        });
    });

    describe("latest status", () => {
        it("follows timestamps, not input order, within one batch", () => {
            api.handleEvents([yun("OD", 300), yun("PU", 100), yun("IT", 200)]);
            expect(latest()).toMatchObject({lastPackageStatus: "OUT_FOR_DELIVERY", lastUpdated: at(300)});
        });

        it("moves forward when a later batch has a newer event", () => {
            api.handleEvents([yun("PU", 100)]);
            api.handleEvents([yun("IT", 200)]);
            expect(latest()).toMatchObject({lastPackageStatus: "IN_TRANSIT", lastUpdated: at(200)});
        });

        it("does not go back when an older event arrives in a later batch", () => {
            api.handleEvents([yun("DL", 300)]);
            api.handleEvents([yun("PU", 100)]);
            expect(latest()).toMatchObject({lastPackageStatus: "DELIVERED", lastUpdated: at(300)});
        });

        it("follows a newer time even when the status looks like a step back", () => {
            api.handleEvents([yun("DL", 100)]);
            api.handleEvents([yun("EX", 200)]);
            expect(latest()?.lastPackageStatus).toBe("EXCEPTION");

            api.handleEvents([yun("IT", 300)]);
            expect(latest()?.lastPackageStatus).toBe("IN_TRANSIT");
        });

        describe("same timestamp", () => {
            it.each([
                ["in one batch, advanced first", [[yun("DL", 100), yun("OD", 100)]]],
                ["in one batch, advanced last", [[yun("OD", 100), yun("DL", 100)]]],
                ["across batches, advanced first", [[yun("DL", 100)], [yun("OD", 100)]]],
                ["across batches, advanced last", [[yun("OD", 100)], [yun("DL", 100)]]],
            ])("picks the more advanced status (%s)", (_label, batches) => {
                for (const batch of batches) api.handleEvents(batch);
                expect(latest()?.lastPackageStatus).toBe("DELIVERED");
            });

            it("ranks EXCEPTION above DELIVERED", () => {
                api.handleEvents([yun("EX", 100), yun("DL", 100)]);
                expect(latest()?.lastPackageStatus).toBe("EXCEPTION");
            });

            it("keeps both events in the history", () => {
                api.handleEvents([yun("OD", 100), yun("DL", 100)]);
                expect(historyOf().map(e => e.packageStatus).sort()).toEqual(["DELIVERED", "OUT_FOR_DELIVERY"]);
            });
        });

        it("compares USPS times as instants across timezone offsets", () => {
            // 23:00 at -05:00 is 04:00Z the next day, which is later than 02:00Z.
            api.handleEvents([usps("DELIVERED", "2026-12-02T23:00:00-05:00")]);
            api.handleEvents([usps("OUT_FOR_DELIVERY", "2026-12-03T02:00:00Z")]);
            expect(api.getShipment("USPS", "9400A")?.latestStatus.lastPackageStatus).toBe("DELIVERED");
        });
    });

    describe("history", () => {
        it("keeps every distinct event, whatever order they arrive in", () => {
            api.handleEvents([yun("IT", 200)]);
            api.handleEvents([yun("PU", 100), yun("DL", 400)]);
            api.handleEvents([yun("OD", 300)]);
            expect(historyOf().map(e => e.packageStatus).sort()).toEqual(
                ["DELIVERED", "IN_TRANSIT", "OUT_FOR_DELIVERY", "PICKED_UP"],
            );
        });

        it("stores a duplicate in the same batch only once", () => {
            api.handleEvents([yun("IT", 200), yun("IT", 200)]);
            expect(historyOf()).toHaveLength(1);
        });

        it("stores an event re-sent in a later batch only once", () => {
            api.handleEvents([yun("IT", 200)]);
            api.handleEvents([yun("IT", 200)]);
            api.handleEvents([yun("IT", 200)]);
            expect(historyOf()).toHaveLength(1);
        });

        describe("replays (same carrier, tracking number, status and time)", () => {
            // A replay is skipped entirely, so latestStatus never shows anything history can't back up.
            const locationsInHistory = () => historyOf().map(e => e.location ?? null);

            it("ignores a location added by a replay in a later batch", () => {
                api.handleEvents([yun("IT", 200)]);
                api.handleEvents([yun("IT", 200, "Hong Kong")]);
                expect(latest()).toMatchObject({lastKnownLocation: "", lastKnownLocationDate: at(200)});
                expect(locationsInHistory()).toEqual([null]);
            });

            it("ignores a location added by a replay in the same batch", () => {
                api.handleEvents([yun("IT", 200), yun("IT", 200, "Hong Kong")]);
                expect(latest()?.lastKnownLocation).toBe("");
                expect(locationsInHistory()).toEqual([null]);
            });

            it("ignores a replay with a different location", () => {
                api.handleEvents([yun("IT", 200, "Hong Kong")]);
                api.handleEvents([yun("IT", 200, "Kowloon")]);
                expect(latest()?.lastKnownLocation).toBe("Hong Kong");
                expect(locationsInHistory()).toEqual(["Hong Kong"]);
            });

            it("ignores a replay of an older event that would otherwise fill an empty location", () => {
                api.handleEvents([yun("PU", 100), yun("IT", 200)]);
                api.handleEvents([yun("PU", 100, "Shenzhen")]);
                expect(latest()).toMatchObject({lastKnownLocation: "", lastKnownLocationDate: at(200)});
            });

            it("still handles new events in the same batch as a replay", () => {
                api.handleEvents([yun("PU", 100)]);
                api.handleEvents([yun("PU", 100, "Shenzhen"), yun("IT", 200, "Hong Kong")]);
                expect(latest()).toMatchObject({lastPackageStatus: "IN_TRANSIT", lastKnownLocation: "Hong Kong"});
                expect(historyOf()).toHaveLength(2);
            });

            it("keeps the latest location in step with the history", () => {
                api.handleEvents([yun("PU", 100), yun("IT", 200)]);
                api.handleEvents([yun("IT", 200, "Hong Kong"), yun("PU", 100, "Shenzhen")]);
                const shown = latest()?.lastKnownLocation;
                expect(shown === "" || locationsInHistory().includes(shown!)).toBe(true);
            });
        });

        it("counts the same USPS moment written in different offsets as one event", () => {
            api.handleEvents([usps("IN_TRANSIT", "2026-12-03T09:00:00-05:00")]);
            api.handleEvents([usps("IN_TRANSIT", "2026-12-03T14:00:00Z")]);
            expect(api.getShipment("USPS", "9400A")?.history.size).toBe(1);
        });

        it("keeps the same status at different times as separate events", () => {
            api.handleEvents([yun("IT", 200), yun("IT", 250)]);
            expect(historyOf()).toHaveLength(2);
        });

        it("records an older late event even though it doesn't change the latest status", () => {
            api.handleEvents([yun("DL", 300)]);
            api.handleEvents([yun("PU", 100)]);
            expect(historyOf()).toHaveLength(2);
            expect(latest()?.lastPackageStatus).toBe("DELIVERED");
        });
    });

    describe("location", () => {
        it("takes the location of a newer event", () => {
            api.handleEvents([yun("PU", 100, "Shenzhen")]);
            api.handleEvents([yun("IT", 200, "Hong Kong")]);
            expect(latest()).toMatchObject({lastKnownLocation: "Hong Kong", lastKnownLocationDate: at(200)});
        });

        it("keeps the last known location when a newer event has none", () => {
            api.handleEvents([yun("PU", 100, "Shenzhen")]);
            api.handleEvents([yun("IT", 200)]);
            expect(latest()).toMatchObject({
                lastUpdated: at(200),
                lastKnownLocation: "Shenzhen",
                lastKnownLocationDate: at(100),
            });
        });

        it("keeps the location date in step with lastUpdated while no location is known", () => {
            api.handleEvents([yun("PU", 100)]);
            api.handleEvents([yun("IT", 200)]);
            expect(latest()).toMatchObject({lastKnownLocation: "", lastKnownLocationDate: at(200)});
        });

        it("takes a late event's location when it is newer than the one held", () => {
            api.handleEvents([yun("PU", 100, "Shenzhen"), yun("OD", 300)]);
            api.handleEvents([yun("IT", 200, "Hong Kong")]);
            expect(latest()).toMatchObject({
                lastPackageStatus: "OUT_FOR_DELIVERY",
                lastUpdated: at(300),
                lastKnownLocation: "Hong Kong",
                lastKnownLocationDate: at(200),
            });
        });

        it("ignores a late event's location when it is older than the one held", () => {
            api.handleEvents([yun("IT", 200, "Hong Kong")]);
            api.handleEvents([yun("PU", 100, "Shenzhen")]);
            expect(latest()).toMatchObject({lastKnownLocation: "Hong Kong", lastKnownLocationDate: at(200)});
        });

        it("fills in an empty location from a late, older event", () => {
            api.handleEvents([yun("PU", 100), yun("IT", 200)]);
            api.handleEvents([yun("PU", 50, "Origin")]);
            expect(latest()).toMatchObject({
                lastPackageStatus: "IN_TRANSIT",
                lastUpdated: at(200),
                lastKnownLocation: "Origin",
                lastKnownLocationDate: at(50),
            });
        });

        it("ignores a late event whose location has the same date as the one held", () => {
            api.handleEvents([yun("DL", 100, "Front door")]);
            api.handleEvents([yun("OD", 100, "Depot")]);
            expect(latest()).toMatchObject({lastPackageStatus: "DELIVERED", lastKnownLocation: "Front door"});
        });

        it("on a timestamp tie, takes the winning event's location", () => {
            api.handleEvents([yun("DL", 100, "Front door"), yun("OD", 100, "Depot")]);
            expect(latest()).toMatchObject({lastPackageStatus: "DELIVERED", lastKnownLocation: "Front door"});
        });

        it("on a timestamp tie, takes the losing event's location if the winner has none", () => {
            api.handleEvents([yun("PU", 50, "Origin")]);
            api.handleEvents([yun("DL", 100), yun("OD", 100, "Depot")]);
            expect(latest()).toMatchObject({
                lastPackageStatus: "DELIVERED",
                lastKnownLocation: "Depot",
                lastKnownLocationDate: at(100),
            });
        });

        it("updates location without changing the status for a late location-only improvement", () => {
            api.handleEvents([yun("PU", 100, "Shenzhen"), yun("DL", 400)]);
            api.handleEvents([yun("OD", 300, "Local depot")]);
            expect(latest()).toMatchObject({
                lastPackageStatus: "DELIVERED",
                lastUpdated: at(400),
                lastKnownLocation: "Local depot",
                lastKnownLocationDate: at(300),
            });
        });

        it("treats an empty-string location as no location", () => {
            api.handleEvents([yun("PU", 100, "Shenzhen")]);
            api.handleEvents([{carrier: "yun", waybill: "YT1", status_code: "IT", ts: 200, location: ""}]);
            expect(latest()).toMatchObject({lastKnownLocation: "Shenzhen", lastKnownLocationDate: at(100)});
        });
    });

    describe("several shipments", () => {
        it("keeps shipments independent, including their locations", () => {
            api.handleEvents([
                yun("PU", 100, "Shenzhen", "A"),
                yun("IT", 200, undefined, "B"),
                yun("DL", 300, undefined, "A"),
            ]);
            expect(latest("A")).toMatchObject({lastPackageStatus: "DELIVERED", lastKnownLocation: "Shenzhen"});
            expect(latest("B")).toMatchObject({lastPackageStatus: "IN_TRANSIT", lastKnownLocation: ""});
            expect(historyOf("A")).toHaveLength(2);
            expect(historyOf("B")).toHaveLength(1);
        });

        it("keeps the same tracking number on different carriers apart", () => {
            api.handleEvents([
                yun("DL", 300, "Shenzhen", "SAME"),
                usps("ACCEPTED", "2026-12-01T00:00:00Z", {}, "SAME"),
            ]);
            expect(api.getShipment("YUN", "SAME")?.latestStatus.lastPackageStatus).toBe("DELIVERED");
            expect(api.getShipment("USPS", "SAME")?.latestStatus).toMatchObject({
                lastPackageStatus: "PICKED_UP",
                lastKnownLocation: "",
            });
        });

        it("keeps separate ShipmentApi instances isolated", () => {
            const other = new ShipmentApi();
            api.handleEvents([yun("PU", 100)]);
            expect(other.getShipment("YUN", "YT1")).toBeUndefined();
        });
    });

    describe("handleEvents counts", () => {
        const unknownCarrier = {carrier: "dhl", id: "X1"} as unknown as RawEvent;
        const unknownStatus = yun("ZZ" as YunEvent["status_code"], 500);
        const badDate = usps("DELIVERED", "not a date");

        it("returns all zeros for an empty batch", () => {
            expect(api.handleEvents([])).toEqual({accepted: 0, rejected: 0, duplicates: 0});
        });

        it("accepts every event in a clean batch, including several shipments", () => {
            expect(api.handleEvents([
                yun("PU", 100), yun("IT", 200), usps("ACCEPTED", "2026-12-01T00:00:00Z"),
            ])).toEqual({accepted: 3, rejected: 0, duplicates: 0});
        });

        it("counts the first event of a new shipment as accepted", () => {
            expect(api.handleEvents([yun("PU", 100)])).toEqual({accepted: 1, rejected: 0, duplicates: 0});
        });

        it.each([
            ["an unknown carrier", unknownCarrier],
            ["an unknown status", unknownStatus],
            ["an unparseable date", badDate],
        ])("rejects %s", (_label, event) => {
            expect(api.handleEvents([event])).toEqual({accepted: 0, rejected: 1, duplicates: 0});
        });

        it("counts a repeat within the same batch as a duplicate", () => {
            expect(api.handleEvents([yun("IT", 200), yun("IT", 200), yun("IT", 200)]))
                .toEqual({accepted: 1, rejected: 0, duplicates: 2});
        });

        it("counts a replay of an earlier batch as all duplicates", () => {
            const batch = [yun("PU", 100), yun("IT", 200)];
            api.handleEvents(batch);
            expect(api.handleEvents(batch)).toEqual({accepted: 0, rejected: 0, duplicates: 2});
        });

        it("counts a replay that adds a location as a duplicate, not an accept", () => {
            api.handleEvents([yun("IT", 200)]);
            expect(api.handleEvents([yun("IT", 200, "Hong Kong")])).toEqual({accepted: 0, rejected: 0, duplicates: 1});
        });

        it("counts the same USPS moment in a different offset as a duplicate", () => {
            api.handleEvents([usps("IN_TRANSIT", "2026-12-03T09:00:00-05:00")]);
            expect(api.handleEvents([usps("IN_TRANSIT", "2026-12-03T14:00:00Z")]))
                .toEqual({accepted: 0, rejected: 0, duplicates: 1});
        });

        it("accepts an older late event even though it doesn't change the latest status", () => {
            api.handleEvents([yun("DL", 300)]);
            expect(api.handleEvents([yun("PU", 100)])).toEqual({accepted: 1, rejected: 0, duplicates: 0});
        });

        it("accepts a same-time event with a different status, even when it loses the tie", () => {
            api.handleEvents([yun("DL", 100)]);
            expect(api.handleEvents([yun("OD", 100)])).toEqual({accepted: 1, rejected: 0, duplicates: 0});
        });

        it("does not count the same tracking number on another carrier as a duplicate", () => {
            api.handleEvents([yun("PU", 100, undefined, "SAME")]);
            const sameMoment = usps("ACCEPTED", new Date(100_000).toISOString(), {}, "SAME");
            expect(api.handleEvents([sameMoment])).toEqual({accepted: 1, rejected: 0, duplicates: 0});
        });

        it("adds up to the batch size in a mixed batch", () => {
            api.handleEvents([yun("PU", 100)]);
            const batch = [
                yun("PU", 100),          // duplicate of the earlier batch
                yun("IT", 200),          // accepted
                yun("IT", 200),          // duplicate within this batch
                unknownCarrier,          // rejected
                unknownStatus,           // rejected
                badDate,                 // rejected
                usps("ACCEPTED", "2026-12-01T00:00:00Z"), // accepted
            ];
            const counts = api.handleEvents(batch);
            expect(counts).toEqual({accepted: 2, rejected: 3, duplicates: 2});
            expect(counts.accepted + counts.rejected + counts.duplicates).toBe(batch.length);
        });

        it("rejects without creating a shipment or touching an existing one", () => {
            api.handleEvents([yun("PU", 100)]);
            api.handleEvents([unknownStatus, badDate]);
            expect(historyOf()).toHaveLength(1);
            expect(api.getShipment("USPS", "9400A")).toBeUndefined();
        });
    });

    it("does not mutate the input array", () => {
        const events = [yun("DL", 300), yun("PU", 100), yun("IT", 200)];
        const snapshot = structuredClone(events);
        api.handleEvents(events);
        expect(events).toEqual(snapshot);
    });
});
