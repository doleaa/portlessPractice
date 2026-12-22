import {z} from "zod";
import {RawEvent, UspsEvent, YunEvent} from "./types";

// Tracking numbers must be real text: surrounding whitespace is trimmed, and blank values are rejected.
const trackingNumber = z.string().trim().min(1, "must not be empty");

// Carriers often send null for a missing optional field; treat it the same as leaving the field out.
const optionalText = z.string().nullish().transform(value => value ?? undefined);

export const YunEventSchema = z.object({
    carrier: z.literal("yun"),
    waybill: trackingNumber,
    status_code: z.enum(["PU", "IT", "OD", "DL", "EX"]),
    ts: z.number().nonnegative(),  // unix seconds
    location: optionalText,
}) satisfies z.ZodType<YunEvent>;

export const UspsEventSchema = z.object({
    carrier: z.literal("usps"),
    trackingNumber,
    eventType: z.enum(["ACCEPTED", "IN_TRANSIT", "OUT_FOR_DELIVERY", "DELIVERED", "ALERT"]),
    // A timezone offset (or Z) is required: without one, the moment it describes is ambiguous.
    eventTime: z.iso.datetime({offset: true}),
    city: optionalText,
    state: optionalText,
}) satisfies z.ZodType<UspsEvent>;

export const RawEventSchema = z.discriminatedUnion("carrier", [YunEventSchema, UspsEventSchema]) satisfies z.ZodType<RawEvent>;

export type EventValidationError = {
    index: number;
    issues: { path: string; message: string }[];
};

// Checks each incoming event on its own, so one bad event doesn't block the rest of a batch.
export const validateEvents = (input: unknown[]): { valid: RawEvent[]; errors: EventValidationError[] } => {
    const valid: RawEvent[] = [];
    const errors: EventValidationError[] = [];

    input.forEach((candidate, index) => {
        const result = RawEventSchema.safeParse(candidate);
        if (result.success) {
            valid.push(result.data);
        } else {
            errors.push({
                index,
                issues: result.error.issues.map(issue => ({
                    path: issue.path.join(".") || "(event)",
                    message: issue.message,
                })),
            });
        }
    });

    return {valid, errors};
};
