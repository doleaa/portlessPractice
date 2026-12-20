import {NormalisedEvent, RawEvent, ShipmentStatus} from "./types";
import {normaliseEvent} from "./normalisation";

// const greet = (name: string): string => `Hello, ${name}!`;
//
// console.log(greet("world"));

const events: RawEvent[] = [
    {carrier: "yun", waybill: "YT100", status_code: "PU", ts: 1764590400, location: "Shenzhen"},
    {carrier: "yun", waybill: "YT100", status_code: "IT", ts: 1764676800, location: "Hong Kong"},
    {
        carrier: "usps",
        trackingNumber: "9400A",
        eventType: "IN_TRANSIT",
        eventTime: "2026-12-03T09:00:00-05:00",
        city: "Newark",
        state: "NJ"
    },
    {carrier: "yun", waybill: "YT100", status_code: "IT", ts: 1764676800, location: "Hong Kong"},
    {
        carrier: "usps",
        trackingNumber: "9400A",
        eventType: "ACCEPTED",
        eventTime: "2026-12-02T18:30:00-05:00",
        city: "Jersey City",
        state: "NJ"
    },
];

export function currentStatuses(events: RawEvent[]): Map<string, ShipmentStatus> {
    const returnable = new Map<string, ShipmentStatus>();

    if (events.length) {
        const sortedNormalisedEventsDesc: NormalisedEvent[] = events.map(normaliseEvent)
            .filter(event => event !== null)
            .sort((a, b) => b.timeStamp.getTime() - a.timeStamp.getTime());

        if (sortedNormalisedEventsDesc.length) {
            for (const event of sortedNormalisedEventsDesc) {
                if (returnable.get(event.trackingNumber) === undefined) {
                    returnable.set(event.trackingNumber, event.shipmentStatus);
                }
            }
        }
    }

    return returnable;
};


