import {Carrier, NormalisedEvent, PackageInfo, PackageStatus, RawEvent, ShipmentStatus} from "./types";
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
                    b.timestamp.getTime() !== a.timestamp.getTime()
                        ? b.timestamp.getTime() - a.timestamp.getTime()
                        : byStatus(b, a)
            );

        if (sortedNormalisedEventsDesc.length) {
            for (const event of sortedNormalisedEventsDesc) {
                const key = `${event.carrier}:${event.trackingNumber}`;
                const current = returnable.get(key);
                if (current === undefined) {
                    // Newest event for this shipment: it decides the package status.
                    // With no location yet, lastKnownLocationDate holds lastUpdated until one is found.
                    returnable.set(key, {
                        lastPackageStatus: event.packageStatus,
                        lastUpdated: event.timestamp,
                        lastKnownLocation: event.location ?? "",
                        lastKnownLocationDate: event.timestamp,
                    });
                } else if (!current.lastKnownLocation && event.location) {
                    // The newer events had no location, so fall back to the most recent one that did.
                    current.lastKnownLocation = event.location;
                    current.lastKnownLocationDate = event.timestamp;
                }
            }
        }
    }

    return returnable;
}


interface HandledEventsCounts {
    accepted: number;
    rejected: number;
    duplicates: number;
}

export class ShipmentApi {
    private store: Map<string, PackageInfo>;

    constructor() {
        this.store = new Map<string, PackageInfo>();
    }

    private getEventKey(event: NormalisedEvent): string {
        return `${event.carrier}:${event.trackingNumber}:${event.packageStatus}:${event.timestamp.toISOString()}`;
    }

    private getPackageKeyFromEvent(event: NormalisedEvent): string {
        return `${event.carrier}:${event.trackingNumber}`;
    }

    private getPackageKey(carrier: Carrier, trackingNumber: string): string {
        return `${carrier}:${trackingNumber}`;
    }

    handleEvents(events: RawEvent[]): HandledEventsCounts {
        const normalisedAndSortedEvents = events.map(normaliseEvent)
            .filter(event => event !== null)
            .sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());

        const handledEventsCounts: HandledEventsCounts = {
            accepted: 0,
            rejected: events.length - normalisedAndSortedEvents.length,
            duplicates: 0,
        };

        for (const event of normalisedAndSortedEvents) {
            const packageKey = this.getPackageKeyFromEvent(event);

            const packageInfo: PackageInfo | undefined = this.store.get(packageKey)
            const eventKey = this.getEventKey(event);
            if (packageInfo === undefined) {
                this.store.set(packageKey, {
                    latestStatus: {
                        lastPackageStatus: event.packageStatus,
                        lastUpdated: event.timestamp,
                        lastKnownLocation: event.location ?? "",
                        // With no location yet, this holds lastUpdated until one is found.
                        lastKnownLocationDate: event.timestamp,
                    },
                    history: new Map([[eventKey, event]])
                });
            } else {
                if (packageInfo.history.get(eventKey) === undefined) {
                    packageInfo.history.set(eventKey, event);
                } else {
                    handledEventsCounts.duplicates++;
                    continue;
                }
                const currentShipmentStatus = packageInfo.latestStatus;
                const eventTime = event.timestamp.getTime();
                const currentTime = currentShipmentStatus.lastUpdated.getTime();
                const isNewer = eventTime > currentTime
                    || (eventTime === currentTime
                        && statusRank[event.packageStatus] > statusRank[currentShipmentStatus.lastPackageStatus]);

                const hasKnownLocation = currentShipmentStatus.lastKnownLocation !== "";

                if (isNewer) {
                    currentShipmentStatus.lastPackageStatus = event.packageStatus;
                    currentShipmentStatus.lastUpdated = event.timestamp;
                    if (event.location) {
                        currentShipmentStatus.lastKnownLocation = event.location;
                        currentShipmentStatus.lastKnownLocationDate = event.timestamp;
                    } else if (!hasKnownLocation) {
                        // Still no location anywhere: keep the date in step with lastUpdated.
                        currentShipmentStatus.lastKnownLocationDate = event.timestamp;
                    }
                } else if (
                    event.location
                    && (!hasKnownLocation || eventTime > currentShipmentStatus.lastKnownLocationDate.getTime())
                ) {
                    // An older event that arrived late, but its location is newer than the one we hold.
                    currentShipmentStatus.lastKnownLocation = event.location;
                    currentShipmentStatus.lastKnownLocationDate = event.timestamp;
                }
            }

            handledEventsCounts.accepted++;
        }

        return handledEventsCounts
    }

    getShipment(carrier: Carrier, trackingNumber: string): PackageInfo | undefined {
        return this.store.get(this.getPackageKey(carrier, trackingNumber));
    }
}


