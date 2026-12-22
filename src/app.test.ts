import {Server} from "node:http";
import {AddressInfo} from "node:net";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {createApp} from "./app";
import {ShipmentApi} from "./index";

const yun = (status_code: string, ts: unknown, extra: Record<string, unknown> = {}) =>
    ({carrier: "yun", waybill: "YT1", status_code, ts, ...extra});
const usps = (eventType: string, eventTime: string, extra: Record<string, unknown> = {}) =>
    ({carrier: "usps", trackingNumber: "9400A", eventType, eventTime, ...extra});

describe("HTTP API", () => {
    let server: Server;
    let baseUrl: string;

    beforeEach(async () => {
        server = createApp(new ShipmentApi()).listen(0);
        await new Promise<void>(resolve => server.once("listening", resolve));
        baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });

    afterEach(async () => {
        await new Promise<void>(resolve => server.close(() => resolve()));
    });

    const send = (method: string, path: string, body?: string, headers: Record<string, string> = {}) =>
        fetch(baseUrl + path, {method, body, headers});

    const postEvents = async (body: unknown) => {
        const res = await send("POST", "/webhooks/events", JSON.stringify(body), {"Content-Type": "application/json"});
        return {status: res.status, body: await res.json()};
    };

    const getShipment = async (path: string) => {
        const res = await send("GET", path);
        return {status: res.status, body: await res.json()};
    };

    describe("POST /webhooks/events", () => {
        it("accepts valid events and reports the counts", async () => {
            const res = await postEvents([yun("PU", 100), yun("IT", 200), usps("ACCEPTED", "2026-12-01T00:00:00Z")]);
            expect(res).toEqual({
                status: 202,
                body: {received: 3, accepted: 3, rejected: 0, duplicates: 0, errors: []},
            });
        });

        it("accepts a single event object as a batch of one", async () => {
            expect((await postEvents(yun("PU", 100))).body).toMatchObject({received: 1, accepted: 1});
        });

        it("accepts an empty array", async () => {
            expect(await postEvents([])).toEqual({
                status: 202,
                body: {received: 0, accepted: 0, rejected: 0, duplicates: 0, errors: []},
            });
        });

        it("counts duplicates within a batch and across requests", async () => {
            expect((await postEvents([yun("IT", 200), yun("IT", 200)])).body)
                .toMatchObject({accepted: 1, duplicates: 1});
            expect((await postEvents([yun("IT", 200)])).body)
                .toMatchObject({accepted: 0, duplicates: 1});
        });

        it("rejects invalid events but still handles the valid ones in the batch", async () => {
            const res = await postEvents([
                yun("PU", 100),
                {carrier: "yun", status_code: "PU", ts: 100},          // no waybill
                usps("ACCEPTED", "2026-12-02T18:30:00"),               // no timezone offset
                yun("IT", 200),
            ]);
            expect(res.status).toBe(202);
            expect(res.body).toMatchObject({received: 4, accepted: 2, rejected: 2, duplicates: 0});
            expect(res.body.errors).toEqual([
                {index: 1, issues: [{path: "waybill", message: expect.any(String)}]},
                {index: 2, issues: [{path: "eventTime", message: expect.any(String)}]},
            ]);
            expect((await getShipment("/shipments/YUN/YT1")).body.latestStatus.lastPackageStatus).toBe("IN_TRANSIT");
        });

        it("never stores an event that fails validation", async () => {
            await postEvents([{carrier: "yun", status_code: "PU", ts: 100}]);
            expect((await getShipment("/shipments/YUN/undefined")).status).toBe(404);
        });

        it("rejects wrongly typed fields instead of trusting them", async () => {
            const res = await postEvents([yun("PU", "100"), {...yun("PU", 100), waybill: 42}]);
            expect(res.body).toMatchObject({accepted: 0, rejected: 2});
            expect(res.body.errors.map((e: { issues: { path: string }[] }) => e.issues[0].path)).toEqual(["ts", "waybill"]);
        });

        it("reports non-object entries in the array as rejected events", async () => {
            const res = await postEvents([1, null, "event", [], yun("PU", 100)]);
            expect(res.body).toMatchObject({received: 5, accepted: 1, rejected: 4});
            expect(res.body.errors.map((e: { index: number }) => e.index)).toEqual([0, 1, 2, 3]);
        });

        it("adds up rejections from validation and from normalising", async () => {
            // A ts this large passes validation (it's a non-negative number) but is past the
            // last date JavaScript can represent, so the normaliser rejects it.
            await postEvents([yun("PU", 100)]);
            const res = await postEvents([
                yun("PU", 100),     // duplicate
                {carrier: "dhl"},   // rejected by validation
                yun("IT", 9e15),    // rejected by the normaliser
                yun("IT", 200),     // accepted
            ]);
            expect(res.body).toMatchObject({received: 4, accepted: 1, rejected: 2, duplicates: 1});
            expect(res.body.errors.map((e: { index: number }) => e.index)).toEqual([1]);
        });

        it("trims tracking numbers, so padded and plain ones are the same shipment", async () => {
            await postEvents([{...yun("PU", 100), waybill: "  YT1  "}]);
            expect((await postEvents([yun("PU", 100)])).body).toMatchObject({duplicates: 1});
            expect((await getShipment("/shipments/YUN/YT1")).status).toBe(200);
        });

        it("returns 400 for a malformed JSON body", async () => {
            const res = await send("POST", "/webhooks/events", "{not json", {"Content-Type": "application/json"});
            expect(res.status).toBe(400);
            expect(await res.json()).toEqual({error: "Request body is not valid JSON."});
        });

        it("returns 400 for a JSON body that isn't an object or array", async () => {
            const res = await send("POST", "/webhooks/events", '"just a string"', {"Content-Type": "application/json"});
            expect(res.status).toBe(400);
        });

        it("returns 400 when the Content-Type header is missing", async () => {
            const res = await send("POST", "/webhooks/events", JSON.stringify([yun("PU", 100)]));
            expect(res.status).toBe(400);
            expect((await res.json()).error).toContain("Content-Type: application/json");
        });

        it("is no longer served at the old /events path", async () => {
            const res = await send("POST", "/events", "[]", {"Content-Type": "application/json"});
            expect(res.status).toBe(404);
        });
    });

    describe("GET /shipments/:carrier/:trackingNumber", () => {
        it("returns the latest status and the history, oldest first, as JSON", async () => {
            await postEvents([yun("IT", 200), yun("PU", 100, {location: "Shenzhen"})]);
            const res = await getShipment("/shipments/YUN/YT1");
            expect(res).toEqual({
                status: 200,
                body: {
                    carrier: "YUN",
                    trackingNumber: "YT1",
                    latestStatus: {
                        lastPackageStatus: "IN_TRANSIT",
                        lastUpdated: "1970-01-01T00:03:20.000Z",
                        lastKnownLocation: "Shenzhen",
                        lastKnownLocationDate: "1970-01-01T00:01:40.000Z",
                    },
                    history: [
                        {carrier: "YUN", trackingNumber: "YT1", packageStatus: "PICKED_UP", timestamp: "1970-01-01T00:01:40.000Z", location: "Shenzhen"},
                        {carrier: "YUN", trackingNumber: "YT1", packageStatus: "IN_TRANSIT", timestamp: "1970-01-01T00:03:20.000Z"},
                    ],
                },
            });
        });

        it("accepts the carrier in any case", async () => {
            await postEvents([usps("ACCEPTED", "2026-12-01T00:00:00Z")]);
            for (const carrier of ["usps", "USPS", "Usps"]) {
                expect((await getShipment(`/shipments/${carrier}/9400A`)).status).toBe(200);
            }
        });

        it("returns 404 for an unknown shipment", async () => {
            expect((await getShipment("/shipments/YUN/NOPE")).status).toBe(404);
        });

        it("returns 400 for an unknown carrier", async () => {
            expect((await getShipment("/shipments/dhl/X")).status).toBe(400);
        });

        it("decodes URL-encoded tracking numbers", async () => {
            await postEvents([{...yun("PU", 100), waybill: "YT 1/2"}]);
            expect((await getShipment(`/shipments/YUN/${encodeURIComponent("YT 1/2")}`)).status).toBe(200);
        });
    });

    it("returns JSON 404s for unknown routes", async () => {
        const res = await send("GET", "/nope");
        expect(res.status).toBe(404);
        expect(await res.json()).toEqual({error: "No route for GET /nope."});
    });

    it("returns a JSON 500 without leaking details when something unexpected fails", async () => {
        const api = new ShipmentApi();
        vi.spyOn(api, "handleEvents").mockImplementation(() => {
            throw new Error("secret internals");
        });
        vi.spyOn(console, "error").mockImplementation(() => {});
        const broken = createApp(api).listen(0);
        await new Promise<void>(resolve => broken.once("listening", resolve));
        try {
            const res = await fetch(`http://127.0.0.1:${(broken.address() as AddressInfo).port}/webhooks/events`, {
                method: "POST",
                body: JSON.stringify([yun("PU", 100)]),
                headers: {"Content-Type": "application/json"},
            });
            expect(res.status).toBe(500);
            expect(await res.json()).toEqual({error: "Internal server error."});
        } finally {
            await new Promise<void>(resolve => broken.close(() => resolve()));
            vi.restoreAllMocks();
        }
    });
});
