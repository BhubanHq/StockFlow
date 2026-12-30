import { createApp } from './app.js';
import { postgres, databaseUrl } from './db.js';
const db = postgres(databaseUrl());
const minutes = Number(process.env.RESERVATION_MINUTES || 15);
if (!Number.isFinite(minutes) || minutes < 1 || minutes > 1440) throw new Error('RESERVATION_MINUTES must be 1–1440');
const app = createApp(db, { webhookSecret: process.env.PAYMENT_WEBHOOK_SECRET, reservationMinutes: minutes });
const server = app.listen(Number(process.env.PORT || 3000), '0.0.0.0', () => console.log('StockFlow listening on http://localhost:' + (process.env.PORT || 3000)));
for (const signal of ['SIGTERM','SIGINT']) process.on(signal, () => {
 server.close(() => { void db.close().then(() => process.exit(0)); });
 setTimeout(() => process.exit(1), 10_000).unref();
});
