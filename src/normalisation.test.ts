import {describe, expect, it} from "vitest";
import {normaliseEvent} from "./normalisation";
import {RawEvent, UspsEvent, YunEvent} from "./types";

const yunEvent = (overrides: Partial<YunEvent> = {}): YunEvent => ({
    carrier: "yun",
    waybill: "YT100",
    status_code: "PU",
    ts: 1764590400,
    location: "Shenzhen",
    ...overrides,
});

const uspsEvent = (overrides: Partial<UspsEvent> = {}): UspsEvent => ({
    carrier: "usps",
    trackingNumber: "9400A",
    eventType: "ACCEPTED",
    eventTime: "2026-12-02T18:30:00-05:00",
    city: "Jersey City",
    state: "NJ",
    ...overrides,
});

describe("normaliseEvent", () => {
    describe("Yun events", () => {
        it("maps every field to the normalised shape", () => {
            expect(normaliseEvent(yunEvent())).toEqual({
                carrier: "YUN",
                trackingNumber: "YT100",
                packageStatus: "PICKED_UP",
                timestamp: new Date("2025-12-01T12:00:00Z"),
                location: "Shenzhen",
            });
        });

        it.each([
            ["PU", "PICKED_UP"],
            ["IT", "IN_TRANSIT"],
            ["OD", "OUT_FOR_DELIVERY"],
            ["DL", "DELIVERED"],
            ["EX", "EXCEPTION"],
        ] as const)("maps status %s to %s", (code, expected) => {
            expect(normaliseEvent(yunEvent({status_code: code}))?.packageStatus).toBe(expected);
        });

        it("treats ts as unix seconds, not milliseconds", () => {
            expect(normaliseEvent(yunEvent({ts: 0}))?.timestamp).toEqual(new Date(0));
            expect(normaliseEvent(yunEvent({ts: 1}))?.timestamp.getTime()).toBe(1000);
        });

        it.each([NaN, Infinity, 9e15])("returns null when ts is %s (not a valid date)", (ts) => {
            expect(normaliseEvent(yunEvent({ts}))).toBeNull();
        });

        it("omits location when it is missing", () => {
            const result = normaliseEvent(yunEvent({location: undefined}));
            expect(result).not.toHaveProperty("location");
        });

        it("omits location when it is an empty string", () => {
            const result = normaliseEvent(yunEvent({location: ""}));
            expect(result).not.toHaveProperty("location");
        });
    });

    describe("USPS events", () => {
        it("maps every field to the normalised shape", () => {
            expect(normaliseEvent(uspsEvent())).toEqual({
                carrier: "USPS",
                trackingNumber: "9400A",
                packageStatus: "PICKED_UP",
                timestamp: new Date("2026-12-02T23:30:00Z"),
                location: "Jersey City, NJ",
            });
        });

        it.each([
            ["ACCEPTED", "PICKED_UP"],
            ["IN_TRANSIT", "IN_TRANSIT"],
            ["OUT_FOR_DELIVERY", "OUT_FOR_DELIVERY"],
            ["DELIVERED", "DELIVERED"],
            ["ALERT", "EXCEPTION"],
        ] as const)("maps eventType %s to %s", (type, expected) => {
            expect(normaliseEvent(uspsEvent({eventType: type}))?.packageStatus).toBe(expected);
        });

        it("respects the timezone offset in eventTime", () => {
            const result = normaliseEvent(uspsEvent({eventTime: "2026-12-02T23:00:00+09:00"}));
            expect(result?.timestamp.toISOString()).toBe("2026-12-02T14:00:00.000Z");
        });

        it.each(["not a date", "", "2026-13-01T00:00:00Z"])(
            "returns null when eventTime is %j (not a valid date)",
            (eventTime) => {
                expect(normaliseEvent(uspsEvent({eventTime}))).toBeNull();
            },
        );

        it("uses only the city when state is missing", () => {
            expect(normaliseEvent(uspsEvent({state: undefined}))?.location).toBe("Jersey City");
        });

        it("uses only the state when city is missing", () => {
            expect(normaliseEvent(uspsEvent({city: undefined}))?.location).toBe("NJ");
        });

        it("omits location when both city and state are missing", () => {
            const result = normaliseEvent(uspsEvent({city: undefined, state: undefined}));
            expect(result).not.toHaveProperty("location");
        });

        it("ignores empty city/state strings when building location", () => {
            expect(normaliseEvent(uspsEvent({city: "", state: "NJ"}))?.location).toBe("NJ");
        });
    });

    // Carriers can send codes our types don't know about; we can't map those, so the event is dropped.
    describe("unknown status codes", () => {
        // "constructor" and "toString" exist on every object, so a plain map lookup would wrongly find them.
        const unknownCodes = ["XX", "", "pu", "RETURNED", "constructor", "toString", "__proto__"];

        it.each(unknownCodes)("returns null for a Yun event with status_code %j", (code) => {
            const event = yunEvent({status_code: code as YunEvent["status_code"]});
            expect(normaliseEvent(event)).toBeNull();
        });

        it.each(unknownCodes)("returns null for a USPS event with eventType %j", (code) => {
            const event = uspsEvent({eventType: code as UspsEvent["eventType"]});
            expect(normaliseEvent(event)).toBeNull();
        });
    });

    it("returns null for an unknown carrier", () => {
        const unknown = {carrier: "dhl", id: "X1"} as unknown as RawEvent;
        expect(normaliseEvent(unknown)).toBeNull();
    });
});
