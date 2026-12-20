import {describe, expect, it} from "vitest";
import {byStatus, currentStatuses} from "./index";
import {NormalisedEvent, PackageStatus, RawEvent, ShipmentStatus, UspsEvent, YunEvent} from "./types";

const yun = (waybill: string, status_code: YunEvent["status_code"], ts: number, location?: string): YunEvent =>
    ({carrier: "yun", waybill, status_code, ts, ...(location && {location})});

const usps = (
    trackingNumber: string,
    eventType: UspsEvent["eventType"],
    eventTime: string,
    place: Pick<UspsEvent, "city" | "state"> = {},
): UspsEvent => ({carrier: "usps", trackingNumber, eventType, eventTime, ...place});

// Reduces the result to key -> package status, for tests that don't care about location.
const packageStatuses = (statuses: Map<string, ShipmentStatus>): Map<string, PackageStatus> =>
    new Map([...statuses].map(([key, status]) => [key, status.lastPackageStatus]));

describe("currentStatuses", () => {
    it("returns an empty map for no events", () => {
        expect(currentStatuses([])).toEqual(new Map());
    });

    it("returns the full status of a single event", () => {
        expect(currentStatuses([yun("YT1", "PU", 100, "Shenzhen")])).toEqual(new Map([
            ["YUN:YT1", {
                lastPackageStatus: "PICKED_UP",
                lastUpdated: new Date(100_000),
                lastKnownLocation: "Shenzhen",
                lastKnownLocationDate: new Date(100_000),
            }],
        ]));
    });

    describe("keys", () => {
        it("keys each shipment by carrier and tracking number", () => {
            const result = currentStatuses([
                yun("YT1", "PU", 100),
                usps("9400A", "ACCEPTED", "2026-12-01T00:00:00Z"),
            ]);
            expect([...result.keys()].sort()).toEqual(["USPS:9400A", "YUN:YT1"]);
        });

        it("keeps different carriers that share a tracking number apart", () => {
            const events = [
                yun("SAME", "PU", Date.parse("2026-12-01T00:00:00Z") / 1000),
                usps("SAME", "DELIVERED", "2026-12-05T00:00:00Z"),
            ];
            expect(packageStatuses(currentStatuses(events))).toEqual(new Map([
                ["USPS:SAME", "DELIVERED"],
                ["YUN:SAME", "PICKED_UP"],
            ]));
        });

        it("tracks several shipments independently", () => {
            const events = [
                yun("YT1", "PU", 100),
                usps("9400A", "ACCEPTED", "2026-12-01T00:00:00Z"),
                yun("YT1", "DL", 300),
                usps("9400A", "OUT_FOR_DELIVERY", "2026-12-02T00:00:00Z"),
            ];
            expect(packageStatuses(currentStatuses(events))).toEqual(new Map([
                ["YUN:YT1", "DELIVERED"],
                ["USPS:9400A", "OUT_FOR_DELIVERY"],
            ]));
        });
    });

    describe("packageStatus", () => {
        it("comes from the latest event by timestamp, not by position in the input", () => {
            const events = [
                usps("9400A", "IN_TRANSIT", "2026-12-03T09:00:00-05:00"),
                usps("9400A", "ACCEPTED", "2026-12-02T18:30:00-05:00"),
            ];
            expect(currentStatuses(events).get("USPS:9400A")?.lastPackageStatus).toBe("IN_TRANSIT");
        });

        it("handles duplicate events without double-counting", () => {
            const events = [yun("YT1", "IT", 200), yun("YT1", "IT", 200), yun("YT1", "PU", 100)];
            const result = currentStatuses(events);
            expect(result.size).toBe(1);
            expect(result.get("YUN:YT1")?.lastPackageStatus).toBe("IN_TRANSIT");
        });

        it("compares USPS times across different timezone offsets correctly", () => {
            // 23:00 at -05:00 is 04:00Z the next day, which is later than 02:00Z.
            const events = [
                usps("9400A", "DELIVERED", "2026-12-02T23:00:00-05:00"),
                usps("9400A", "OUT_FOR_DELIVERY", "2026-12-03T02:00:00Z"),
            ];
            expect(currentStatuses(events).get("USPS:9400A")?.lastPackageStatus).toBe("DELIVERED");
        });

        it("reports the latest status even when it looks like a regression", () => {
            // An exception after delivery is still the most recent thing that happened.
            const events = [yun("YT1", "DL", 100), yun("YT1", "EX", 200)];
            expect(currentStatuses(events).get("YUN:YT1")?.lastPackageStatus).toBe("EXCEPTION");
        });

        it.each([
            [["OD", "DL"], "DELIVERED"],
            [["DL", "OD"], "DELIVERED"],
            [["PU", "IT", "OD"], "OUT_FOR_DELIVERY"],
            [["DL", "EX"], "EXCEPTION"],
        ] as const)("picks the most advanced status when timestamps tie (%j -> %s)", (codes, expected) => {
            const events = codes.map(code => yun("YT1", code, 100));
            expect(currentStatuses(events).get("YUN:YT1")?.lastPackageStatus).toBe(expected);
        });

        it("lets a newer timestamp win over a more advanced status", () => {
            const events = [yun("YT1", "DL", 100), yun("YT1", "IT", 200)];
            expect(currentStatuses(events).get("YUN:YT1")?.lastPackageStatus).toBe("IN_TRANSIT");
        });
    });

    describe("invalid input", () => {
        it("skips events from unknown carriers instead of throwing", () => {
            const events = [
                {carrier: "dhl", id: "X1"} as unknown as RawEvent,
                yun("YT1", "PU", 100),
            ];
            expect(packageStatuses(currentStatuses(events))).toEqual(new Map([["YUN:YT1", "PICKED_UP"]]));
        });

        it("returns an empty map when every event is from an unknown carrier", () => {
            const events = [{carrier: "dhl", id: "X1"} as unknown as RawEvent];
            expect(currentStatuses(events)).toEqual(new Map());
        });

        it("ignores events whose timestamp cannot be parsed, whatever their position", () => {
            const bad = usps("A", "DELIVERED", "not a date");
            const first = usps("A", "ACCEPTED", "2026-12-01T00:00:00Z");
            const latest = usps("A", "IN_TRANSIT", "2026-12-02T00:00:00Z");

            for (const events of [[bad, first, latest], [first, bad, latest], [first, latest, bad]]) {
                expect(packageStatuses(currentStatuses(events))).toEqual(new Map([["USPS:A", "IN_TRANSIT"]]));
            }
        });

        it("leaves out a shipment whose only events have invalid timestamps", () => {
            const events = [usps("A", "DELIVERED", "not a date"), yun("YT1", "PU", 100)];
            expect(packageStatuses(currentStatuses(events))).toEqual(new Map([["YUN:YT1", "PICKED_UP"]]));
        });

        it("does not mutate the input array", () => {
            const events = [yun("YT1", "PU", 100), yun("YT1", "DL", 300), yun("YT1", "IT", 200)];
            const snapshot = structuredClone(events);
            currentStatuses(events);
            expect(events).toEqual(snapshot);
        });
    });

    describe("lastUpdated", () => {
        it("is the timestamp of the newest event, not the last one in the input", () => {
            const events = [yun("YT1", "IT", 200), yun("YT1", "PU", 100)];
            expect(currentStatuses(events).get("YUN:YT1")?.lastUpdated).toEqual(new Date(200_000));
        });

        it("keeps the newest event's time even when the location falls back to an older event", () => {
            const events = [yun("YT1", "PU", 100, "Shenzhen"), yun("YT1", "OD", 300)];
            expect(currentStatuses(events).get("YUN:YT1")).toMatchObject({
                lastUpdated: new Date(300_000),
                lastKnownLocation: "Shenzhen",
            });
        });

        it("is the instant from a USPS eventTime, whatever its timezone offset", () => {
            const events = [usps("9400A", "IN_TRANSIT", "2026-12-03T09:00:00-05:00")];
            expect(currentStatuses(events).get("USPS:9400A")?.lastUpdated.toISOString())
                .toBe("2026-12-03T14:00:00.000Z");
        });
    });

    describe("lastKnownLocation and lastKnownLocationDate", () => {
        it("use the newest event's location when it has one", () => {
            const events = [
                yun("YT1", "PU", 100, "Shenzhen"),
                yun("YT1", "IT", 200, "Hong Kong"),
            ];
            expect(currentStatuses(events).get("YUN:YT1")).toEqual({
                lastPackageStatus: "IN_TRANSIT",
                lastUpdated: new Date(200_000),
                lastKnownLocation: "Hong Kong",
                lastKnownLocationDate: new Date(200_000),
            });
        });

        it("fall back to the most recent event with a location, dated to that event", () => {
            const events = [
                yun("YT1", "PU", 100, "Shenzhen"),
                yun("YT1", "IT", 200, "Hong Kong"),
                yun("YT1", "OD", 300),
            ];
            expect(currentStatuses(events).get("YUN:YT1")).toEqual({
                lastPackageStatus: "OUT_FOR_DELIVERY",
                lastUpdated: new Date(300_000),
                lastKnownLocation: "Hong Kong",
                lastKnownLocationDate: new Date(200_000),
            });
        });

        it("fall back past several events with no location", () => {
            const events = [
                yun("YT1", "PU", 100, "Shenzhen"),
                yun("YT1", "IT", 200),
                yun("YT1", "OD", 300),
            ];
            expect(currentStatuses(events).get("YUN:YT1")).toEqual({
                lastPackageStatus: "OUT_FOR_DELIVERY",
                lastUpdated: new Date(300_000),
                lastKnownLocation: "Shenzhen",
                lastKnownLocationDate: new Date(100_000),
            });
        });

        it("are empty, dated to lastUpdated, when no event for the shipment has a location", () => {
            const events = [yun("YT1", "PU", 100), yun("YT1", "IT", 200)];
            expect(currentStatuses(events).get("YUN:YT1")).toEqual({
                lastPackageStatus: "IN_TRANSIT",
                lastUpdated: new Date(200_000),
                lastKnownLocation: "",
                lastKnownLocationDate: new Date(200_000),
            });
        });

        it("come from the winning event when timestamps tie", () => {
            const events = [yun("YT1", "OD", 100, "Depot"), yun("YT1", "DL", 100, "Front door")];
            expect(currentStatuses(events).get("YUN:YT1")).toEqual({
                lastPackageStatus: "DELIVERED",
                lastUpdated: new Date(100_000),
                lastKnownLocation: "Front door",
                lastKnownLocationDate: new Date(100_000),
            });
        });

        it("build USPS locations from city and state", () => {
            const events = [
                usps("9400A", "ACCEPTED", "2026-12-02T18:30:00-05:00", {city: "Jersey City", state: "NJ"}),
                usps("9400A", "IN_TRANSIT", "2026-12-03T09:00:00-05:00", {city: "Newark", state: "NJ"}),
            ];
            expect(currentStatuses(events).get("USPS:9400A")?.lastKnownLocation).toBe("Newark, NJ");
        });

        it("are not taken from another shipment", () => {
            const events = [yun("YT1", "PU", 100, "Shenzhen"), yun("YT2", "PU", 200)];
            expect(currentStatuses(events).get("YUN:YT2")).toMatchObject({
                lastKnownLocation: "",
                lastKnownLocationDate: new Date(200_000),
            });
        });

        it("are not taken from another carrier with the same tracking number", () => {
            const events = [yun("SAME", "PU", 100, "Shenzhen"), usps("SAME", "ACCEPTED", "2026-12-01T00:00:00Z")];
            expect(currentStatuses(events).get("USPS:SAME")?.lastKnownLocation).toBe("");
        });

        it("ignore the location of an event with an invalid timestamp", () => {
            const events = [
                usps("A", "ACCEPTED", "2026-12-01T00:00:00Z", {city: "Newark"}),
                usps("A", "IN_TRANSIT", "not a date", {city: "Nowhere"}),
            ];
            expect(currentStatuses(events).get("USPS:A")).toMatchObject({
                lastKnownLocation: "Newark",
                lastKnownLocationDate: new Date("2026-12-01T00:00:00Z"),
            });
        });
    });
});

describe("byStatus", () => {
    const event = (packageStatus: PackageStatus, trackingNumber = "T1"): NormalisedEvent => ({
        carrier: "YUN",
        trackingNumber,
        packageStatus,
        timestamp: new Date(0),
    });

    it("sorts events into lifecycle order", () => {
        const events = [
            event("EXCEPTION"),
            event("DELIVERED"),
            event("PICKED_UP"),
            event("OUT_FOR_DELIVERY"),
            event("IN_TRANSIT"),
        ];
        expect(events.sort(byStatus).map(e => e.packageStatus)).toEqual([
            "PICKED_UP",
            "IN_TRANSIT",
            "OUT_FOR_DELIVERY",
            "DELIVERED",
            "EXCEPTION",
        ]);
    });

    it("returns a negative, zero or positive number like a normal comparator", () => {
        expect(byStatus(event("PICKED_UP"), event("DELIVERED"))).toBeLessThan(0);
        expect(byStatus(event("DELIVERED"), event("PICKED_UP"))).toBeGreaterThan(0);
        expect(byStatus(event("IN_TRANSIT"), event("IN_TRANSIT"))).toBe(0);
    });

    it("keeps the original order of events with the same status", () => {
        const events = [event("DELIVERED", "B"), event("PICKED_UP", "X"), event("DELIVERED", "A")];
        expect(events.sort(byStatus).map(e => e.trackingNumber)).toEqual(["X", "B", "A"]);
    });

    it("sorts in reverse lifecycle order when the arguments are swapped", () => {
        const events = [event("IN_TRANSIT"), event("EXCEPTION"), event("PICKED_UP")];
        expect(events.sort((a, b) => byStatus(b, a)).map(e => e.packageStatus))
            .toEqual(["EXCEPTION", "IN_TRANSIT", "PICKED_UP"]);
    });

    it("handles an empty array", () => {
        expect([].sort(byStatus)).toEqual([]);
    });
});
