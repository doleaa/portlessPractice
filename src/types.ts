// Carrier "YunExpress" format
export type YunEvent = {
    carrier: "yun";
    waybill: string;          // shipment tracking number
    status_code: "PU" | "IT" | "OD" | "DL" | "EX";
    ts: number;               // unix seconds
    location?: string;
};

// Carrier "USPS" format
export type UspsEvent = {
    carrier: "usps";
    trackingNumber: string;
    eventType: "ACCEPTED" | "IN_TRANSIT" | "OUT_FOR_DELIVERY" | "DELIVERED" | "ALERT";
    eventTime: string;        // ISO 8601, e.g. "2026-12-01T14:03:00-05:00"
    city?: string;
    state?: string;
};
export type RawEvent = YunEvent | UspsEvent;

export const Carrier = {
    USPS: "USPS",
    YUN: "YUN",
} as const;
export type Carrier = (typeof Carrier)[keyof typeof Carrier];

export const ShipmentStatus = {
    PICKED_UP: "PICKED_UP",
    IN_TRANSIT: "IN_TRANSIT",
    OUT_FOR_DELIVERY: "OUT_FOR_DELIVERY",
    DELIVERED: "DELIVERED",
    EXCEPTION: "EXCEPTION",
} as const;
export type ShipmentStatus = (typeof ShipmentStatus)[keyof typeof ShipmentStatus];

export type NormalisedEvent = {
    carrier: Carrier;
    trackingNumber: string;
    shipmentStatus: ShipmentStatus;
    timeStamp: Date;
    location?: string;
};

