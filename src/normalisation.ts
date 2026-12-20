import {Carrier, NormalisedEvent, RawEvent, ShipmentStatus, UspsEvent, YunEvent} from "./types";

const yunStatusMap: Record<YunEvent["status_code"], ShipmentStatus> = {
    PU: ShipmentStatus.PICKED_UP,
    IT: ShipmentStatus.IN_TRANSIT,
    OD: ShipmentStatus.OUT_FOR_DELIVERY,
    DL: ShipmentStatus.DELIVERED,
    EX: ShipmentStatus.EXCEPTION,
};

const uspsStatusMap: Record<UspsEvent["eventType"], ShipmentStatus> = {
    ACCEPTED: ShipmentStatus.PICKED_UP,
    IN_TRANSIT: ShipmentStatus.IN_TRANSIT,
    OUT_FOR_DELIVERY: ShipmentStatus.OUT_FOR_DELIVERY,
    DELIVERED: ShipmentStatus.DELIVERED,
    ALERT: ShipmentStatus.EXCEPTION,
};

const toValidDate = (value: string | number): Date | null => {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
};

const normaliseUspsEvent = (givenEvent: UspsEvent): NormalisedEvent | null => {
    const timeStamp = toValidDate(givenEvent.eventTime);
    if (!timeStamp) return null;

    const location = [givenEvent.city, givenEvent.state].filter(Boolean).join(", ");
    return {
        carrier: Carrier.USPS,
        trackingNumber: givenEvent.trackingNumber,
        shipmentStatus: uspsStatusMap[givenEvent.eventType],
        timeStamp,
        ...(location && {location}),
    };
};

const normaliseYunEvent = (givenEvent: YunEvent): NormalisedEvent | null => {
    const timeStamp = toValidDate(givenEvent.ts * 1000);
    if (!timeStamp) return null;

    return {
        carrier: Carrier.YUN,
        trackingNumber: givenEvent.waybill,
        shipmentStatus: yunStatusMap[givenEvent.status_code],
        timeStamp,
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
