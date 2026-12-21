import express, {NextFunction, Request, Response} from "express";
import {ShipmentApi} from "./index";
import {Carrier, RawEvent} from "./types";

const api = new ShipmentApi();
const app = express();

app.use(express.json());

// POST /events  — body: a JSON array of raw carrier events (a single event object is also accepted).
app.post("/events", (req: Request, res: Response) => {
    const body: unknown = req.body;
    const events = Array.isArray(body) ? body : [body];

    if (events.some(event => typeof event !== "object" || event === null || Array.isArray(event))) {
        res.status(400).json({error: "Body must be an event object or an array of event objects."});
        return;
    }

    api.handleEvents(events as RawEvent[]);
    res.status(202).json({received: events.length});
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

const port = Number(process.env.PORT) || 3000;
app.listen(port, () => {
    console.log(`Shipment API listening on http://localhost:${port}`);
});
