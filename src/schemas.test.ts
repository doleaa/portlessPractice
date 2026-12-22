import {describe, expect, it} from "vitest";
import {RawEventSchema, validateEvents} from "./schemas";

const yun = {carrier: "yun", waybill: "YT1", status_code: "PU", ts: 1764590400, location: "Shenzhen"};
const usps = {
    carrier: "usps",
    trackingNumber: "9400A",
    eventType: "ACCEPTED",
    eventTime: "2026-12-02T18:30:00-05:00",
    city: "Jersey City",
    state: "NJ",
};

const issuesFor = (event: unknown) => {
    const result = RawEventSchema.safeParse(event);
    return result.success ? [] : result.error.issues.map(issue => issue.path.join("."));
};

describe("RawEventSchema", () => {
    describe("valid events", () => {
        it.each([["Yun", yun], ["USPS", usps]])("accepts a complete %s event unchanged", (_label, event) => {
            expect(RawEventSchema.parse(event)).toEqual(event);
        });

        it("accepts a Yun event without a location", () => {
            const {location: _, ...noLocation} = yun;
            expect(RawEventSchema.safeParse(noLocation).success).toBe(true);
        });

        it("accepts a USPS event without city and state", () => {
            const {city: _c, state: _s, ...noPlace} = usps;
            expect(RawEventSchema.safeParse(noPlace).success).toBe(true);
        });

        it("treats null optional fields as missing", () => {
            expect(RawEventSchema.parse({...yun, location: null})).not.toHaveProperty("location", null);
            const parsed = RawEventSchema.parse({...usps, city: null, state: null});
            expect(parsed).toMatchObject({city: undefined, state: undefined});
        });

        it("drops fields it doesn't know about", () => {
            expect(RawEventSchema.parse({...yun, internalId: 42})).not.toHaveProperty("internalId");
        });

        it("trims whitespace around tracking numbers", () => {
            expect(RawEventSchema.parse({...yun, waybill: "  YT1 "})).toMatchObject({waybill: "YT1"});
            expect(RawEventSchema.parse({...usps, trackingNumber: "\t9400A\n"})).toMatchObject({trackingNumber: "9400A"});
        });

        it.each(["2026-12-02T23:30:00Z", "2026-12-02T23:30:00.123Z", "2026-12-03T08:30:00+09:00"])(
            "accepts the USPS eventTime %s",
            (eventTime) => {
                expect(RawEventSchema.safeParse({...usps, eventTime}).success).toBe(true);
            },
        );

        it("accepts ts of 0", () => {
            expect(RawEventSchema.safeParse({...yun, ts: 0}).success).toBe(true);
        });
    });

    describe("carrier", () => {
        it.each([
            ["missing", undefined],
            ["unknown", "dhl"],
            ["wrong case", "YUN"],
            ["not a string", 1],
        ])("rejects a %s carrier", (_label, carrier) => {
            expect(issuesFor({...yun, carrier})).toEqual(["carrier"]);
        });

        it("checks the fields of the carrier that was named", () => {
            // A Yun-shaped event labelled as USPS is missing every USPS field.
            expect(issuesFor({...yun, carrier: "usps"}).sort()).toEqual(["eventTime", "eventType", "trackingNumber"]);
        });
    });

    describe("Yun fields", () => {
        it.each([
            ["waybill", undefined],
            ["waybill", ""],
            ["waybill", "   "],
            ["waybill", 123],
            ["status_code", undefined],
            ["status_code", "ZZ"],
            ["status_code", "pu"],
            ["ts", undefined],
            ["ts", "1764590400"],
            ["ts", -1],
            ["ts", null],
            ["location", 5],
        ])("rejects %s = %j", (field, value) => {
            expect(issuesFor({...yun, [field]: value})).toEqual([field]);
        });
    });

    describe("USPS fields", () => {
        it.each([
            ["trackingNumber", undefined],
            ["trackingNumber", ""],
            ["trackingNumber", 9400],
            ["eventType", undefined],
            ["eventType", "RETURNED"],
            ["eventTime", undefined],
            ["eventTime", "not a date"],
            ["eventTime", "2026-12-02T18:30:00"],       // no offset: ambiguous
            ["eventTime", "2026-12-02"],                // date only
            ["eventTime", "2026-13-01T00:00:00Z"],      // month 13
            ["eventTime", 1764590400],
            ["city", 7],
            ["state", true],
        ])("rejects %s = %j", (field, value) => {
            expect(issuesFor({...usps, [field]: value})).toEqual([field]);
        });
    });

    it.each([null, 1, "event", [], true])("rejects a non-object event (%j)", (event) => {
        expect(RawEventSchema.safeParse(event).success).toBe(false);
    });
});

describe("validateEvents", () => {
    it("returns nothing for an empty list", () => {
        expect(validateEvents([])).toEqual({valid: [], errors: []});
    });

    it("splits a batch into valid events and errors, keeping each error's position", () => {
        const result = validateEvents([yun, {carrier: "dhl"}, usps, {...yun, ts: "soon"}]);
        expect(result.valid).toEqual([yun, usps]);
        expect(result.errors.map(error => error.index)).toEqual([1, 3]);
    });

    it("reports every problem with an event, by field", () => {
        const [error] = validateEvents([{carrier: "yun", status_code: "ZZ", ts: "100"}]).errors;
        expect(error.issues.map(issue => issue.path).sort()).toEqual(["status_code", "ts", "waybill"]);
        expect(error.issues.every(issue => issue.message.length > 0)).toBe(true);
    });

    it("labels a problem with the event as a whole as '(event)'", () => {
        expect(validateEvents([null]).errors[0].issues[0].path).toBe("(event)");
    });

    it("returns the cleaned-up event, not the original", () => {
        const [event] = validateEvents([{...yun, waybill: " YT1 ", extra: true}]).valid;
        expect(event).toEqual(yun);
    });
});
