import {Carrier, NormalisedEvent, RawEvent, PackageStatus, UspsEvent, YunEvent} from "./types";

const yunStatusMap: Record<YunEvent["status_code"], PackageStatus> = {
    PU: PackageStatus.PICKED_UP,
    IT: PackageStatus.IN_TRANSIT,
    OD: PackageStatus.OUT_FOR_DELIVERY,
    DL: PackageStatus.DELIVERED,
    EX: PackageStatus.EXCEPTION,
};

const uspsStatusMap: Record<UspsEvent["eventType"], PackageStatus> = {
    ACCEPTED: PackageStatus.PICKED_UP,
    IN_TRANSIT: PackageStatus.IN_TRANSIT,
    OUT_FOR_DELIVERY: PackageStatus.OUT_FOR_DELIVERY,
    DELIVERED: PackageStatus.DELIVERED,
    ALERT: PackageStatus.EXCEPTION,
};

const toValidDate = (value: string | number): Date | null => {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
};

const normaliseUspsEvent = (givenEvent: UspsEvent): NormalisedEvent | null => {
    if (!Object.hasOwn(uspsStatusMap, givenEvent.eventType)) {
        return null;
    }

    const timeStamp = toValidDate(givenEvent.eventTime);
    if (!timeStamp) return null;

    const location = [givenEvent.city, givenEvent.state].filter(Boolean).join(", ");
    return {
        carrier: Carrier.USPS,
        trackingNumber: givenEvent.trackingNumber,
        packageStatus: uspsStatusMap[givenEvent.eventType],
        timestamp: timeStamp,
        ...(location && {location}),
    };
};

const normaliseYunEvent = (givenEvent: YunEvent): NormalisedEvent | null => {
    if (!Object.hasOwn(yunStatusMap, givenEvent.status_code)) {
        return null;
    }

    const timeStamp = toValidDate(givenEvent.ts * 1000);
    if (!timeStamp) return null;

    return {
        carrier: Carrier.YUN,
        trackingNumber: givenEvent.waybill,
        packageStatus: yunStatusMap[givenEvent.status_code],
        timestamp: timeStamp,
        ...(givenEvent.location && {location: givenEvent.location}),
    };
};

export const normaliseEvent = (givenEvent: RawEvent): NormalisedEvent | null => {
    switch (givenEvent.carrier) {
        case "usps":
            return normaliseUspsEvent(givenEvent);
        case "yun":
            return normaliseYunEvent(givenEvent);
        default:
            return null;
    }
};
