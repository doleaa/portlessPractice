import express, {Express, NextFunction, Request, Response} from "express";
import {ShipmentApi} from "./index";
import {validateEvents} from "./schemas";
import {Carrier} from "./types";

export const createApp = (api: ShipmentApi = new ShipmentApi()): Express => {
    const app = express();

    app.use(express.json());

    // POST /webhooks/events  — body: a JSON array of raw carrier events (a single event object is also accepted).
    // Each event is validated on its own; valid ones are handled and invalid ones are reported back.
    // Responds with how many events were accepted, rejected (invalid or couldn't be normalised) or duplicates,
    // plus the reasons for each event that failed validation.
    app.post("/webhooks/events", (req: Request, res: Response) => {
        const body: unknown = req.body;
        if (body === undefined) {
            // express.json() only parses bodies sent with Content-Type: application/json.
            res.status(400).json({error: "Send a JSON body with the header Content-Type: application/json."});
            return;
        }
        const candidates: unknown[] = Array.isArray(body) ? body : [body];

        const {valid, errors} = validateEvents(candidates);
        const counts = api.handleEvents(valid);

        res.status(202).json({
            received: candidates.length,
            accepted: counts.accepted,
            rejected: errors.length + counts.rejected,
            duplicates: counts.duplicates,
            errors,
        });
    });

    // GET /shipments/:carrier/:trackingNumber  — carrier is "YUN" or "USPS" (any case).
    app.get("/shipments/:carrier/:trackingNumber", (req: Request, res: Response) => {
        const carrier = String(req.params.carrier).toUpperCase();
        const trackingNumber = String(req.params.trackingNumber);

        if (!Object.values(Carrier).includes(carrier as Carrier)) {
            res.status(400).json({error: `Unknown carrier "${req.params.carrier}". Use one of: ${Object.values(Carrier).join(", ")}.`});
            return;
        }

        const shipment = api.getShipment(carrier as Carrier, trackingNumber);
        if (!shipment) {
            res.status(404).json({error: `No shipment ${trackingNumber} for carrier ${carrier}.`});
            return;
        }

        // A Map serialises to {} in JSON, so send the history as an array, oldest first.
        res.json({
            carrier,
            trackingNumber,
            latestStatus: shipment.latestStatus,
            history: [...shipment.history.values()]
                .sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime()),
        });
    });

    app.use((req: Request, res: Response) => {
        res.status(404).json({error: `No route for ${req.method} ${req.path}.`});
    });

    // Malformed JSON bodies and any unexpected errors come back as JSON rather than an HTML page.
    app.use((err: Error & {status?: number; type?: string}, _req: Request, res: Response, _next: NextFunction) => {
        if (err.type === "entity.parse.failed") {
            res.status(400).json({error: "Request body is not valid JSON."});
            return;
        }
        console.error(err);
        res.status(err.status ?? 500).json({error: "Internal server error."});
    });

    return app;
};
