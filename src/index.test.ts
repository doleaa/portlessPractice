import {describe, expect, it} from "vitest";
import {currentStatuses} from "./index";
import {RawEvent, UspsEvent, YunEvent} from "./types";

const yun = (waybill: string, status_code: YunEvent["status_code"], ts: number): YunEvent =>
    ({carrier: "yun", waybill, status_code, ts});

const usps = (trackingNumber: string, eventType: UspsEvent["eventType"], eventTime: string): UspsEvent =>
    ({carrier: "usps", trackingNumber, eventType, eventTime});

describe("currentStatuses", () => {
    it("returns an empty map for no events", () => {
        expect(currentStatuses([])).toEqual(new Map());
    });

    it("returns the status of a single event", () => {
        expect(currentStatuses([yun("YT1", "PU", 100)])).toEqual(new Map([["YT1", "PICKED_UP"]]));
    });

    it("picks the latest event by timestamp, not by position in the input", () => {
        const events = [
            usps("9400A", "IN_TRANSIT", "2026-12-03T09:00:00-05:00"),
            usps("9400A", "ACCEPTED", "2026-12-02T18:30:00-05:00"),
        ];
        expect(currentStatuses(events).get("9400A")).toBe("IN_TRANSIT");
    });

    it("tracks several shipments independently", () => {
        const events = [
            yun("YT1", "PU", 100),
            usps("9400A", "ACCEPTED", "2026-12-01T00:00:00Z"),
            yun("YT1", "DL", 300),
            usps("9400A", "OUT_FOR_DELIVERY", "2026-12-02T00:00:00Z"),
        ];
        expect(currentStatuses(events)).toEqual(new Map([
            ["YT1", "DELIVERED"],
            ["9400A", "OUT_FOR_DELIVERY"],
        ]));
    });

    it("handles duplicate events without double-counting", () => {
        const events = [yun("YT1", "IT", 200), yun("YT1", "IT", 200), yun("YT1", "PU", 100)];
        const result = currentStatuses(events);
        expect(result.size).toBe(1);
        expect(result.get("YT1")).toBe("IN_TRANSIT");
    });

    it("compares USPS times across different timezone offsets correctly", () => {
        // 23:00 at -05:00 is 04:00Z the next day, which is later than 02:00Z.
        const events = [
            usps("9400A", "DELIVERED", "2026-12-02T23:00:00-05:00"),
            usps("9400A", "OUT_FOR_DELIVERY", "2026-12-03T02:00:00Z"),
        ];
        expect(currentStatuses(events).get("9400A")).toBe("DELIVERED");
    });

    it("reports the latest status even when it looks like a regression", () => {
        // An exception after delivery is still the most recent thing that happened.
        const events = [yun("YT1", "DL", 100), yun("YT1", "EX", 200)];
        expect(currentStatuses(events).get("YT1")).toBe("EXCEPTION");
    });

    it("keeps the first event in input order when timestamps tie", () => {
        const events = [yun("YT1", "OD", 100), yun("YT1", "DL", 100)];
        expect(currentStatuses(events).get("YT1")).toBe("OUT_FOR_DELIVERY");
    });

    it("skips events from unknown carriers instead of throwing", () => {
        const events = [
            {carrier: "dhl", id: "X1"} as unknown as RawEvent,
            yun("YT1", "PU", 100),
        ];
        expect(currentStatuses(events)).toEqual(new Map([["YT1", "PICKED_UP"]]));
    });

    it("returns an empty map when every event is from an unknown carrier", () => {
        const events = [{carrier: "dhl", id: "X1"} as unknown as RawEvent];
        expect(currentStatuses(events)).toEqual(new Map());
    });

    it("merges different carriers that share a tracking number", () => {
        // The map is keyed by tracking number alone, so a clash across carriers
        // collapses into one entry holding whichever event is latest.
        const events = [
            yun("SAME", "PU", Date.parse("2026-12-01T00:00:00Z") / 1000),
            usps("SAME", "DELIVERED", "2026-12-05T00:00:00Z"),
        ];
        expect(currentStatuses(events)).toEqual(new Map([["SAME", "DELIVERED"]]));
    });

    it("does not mutate the input array", () => {
        const events = [yun("YT1", "PU", 100), yun("YT1", "DL", 300), yun("YT1", "IT", 200)];
        const snapshot = structuredClone(events);
        currentStatuses(events);
        expect(events).toEqual(snapshot);
    });

    it("ignores events whose timestamp cannot be parsed, whatever their position", () => {
        const bad = usps("A", "DELIVERED", "not a date");
        const first = usps("A", "ACCEPTED", "2026-12-01T00:00:00Z");
        const latest = usps("A", "IN_TRANSIT", "2026-12-02T00:00:00Z");

        for (const events of [[bad, first, latest], [first, bad, latest], [first, latest, bad]]) {
            expect(currentStatuses(events)).toEqual(new Map([["A", "IN_TRANSIT"]]));
        }
    });

    it("leaves out a shipment whose only events have invalid timestamps", () => {
        const events = [usps("A", "DELIVERED", "not a date"), yun("YT1", "PU", 100)];
        expect(currentStatuses(events)).toEqual(new Map([["YT1", "PICKED_UP"]]));
    });
});
