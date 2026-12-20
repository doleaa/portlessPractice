import {NormalisedEvent, PackageStatus, RawEvent, ShipmentStatus} from "./types";
import {normaliseEvent} from "./normalisation";

const statusRank: Record<PackageStatus, number> = {
    PICKED_UP: 0,
    IN_TRANSIT: 1,
    OUT_FOR_DELIVERY: 2,
    DELIVERED: 3,
    EXCEPTION: 4,
};

export const byStatus = (a: NormalisedEvent, b: NormalisedEvent): number =>
    statusRank[a.packageStatus] - statusRank[b.packageStatus];

export function currentStatuses(events: RawEvent[]): Map<string, ShipmentStatus> {
    const returnable = new Map<string, ShipmentStatus>();

    if (events.length) {
        const sortedNormalisedEventsDesc: NormalisedEvent[] = events.map(normaliseEvent)
            .filter(event => event !== null)
            .sort(
                (a, b) =>
                    b.timeStamp.getTime() !== a.timeStamp.getTime()
                        ? b.timeStamp.getTime() - a.timeStamp.getTime()
                        : byStatus(b, a)
            );

        if (sortedNormalisedEventsDesc.length) {
            for (const event of sortedNormalisedEventsDesc) {
                const key = `${event.carrier}:${event.trackingNumber}`;
                const current = returnable.get(key);
                if (current === undefined) {
                    // Newest event for this shipment: it decides the package status.
                    returnable.set(key, {
                        packageStatus: event.packageStatus,
                        lastUpdated: event.timeStamp,
                        lastKnownLocation: event.location ?? "",
                        locationFromLastEvent: Boolean(event.location),
                    });
                } else if (!current.lastKnownLocation && event.location) {
                    // The newer events had no location, so fall back to the most recent one that did.
                    current.lastKnownLocation = event.location;
                    current.locationFromLastEvent = false;
                }
            }
        }
    }

    return returnable;
};


