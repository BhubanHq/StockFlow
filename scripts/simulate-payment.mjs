import 'dotenv/config';
import { createHmac, randomUUID } from 'node:crypto';
const [orderId, amount, suppliedEventId] = process.argv.slice(2);
const secret=process.env.PAYMENT_WEBHOOK_SECRET;
if(!orderId || !/^\d+$/.test(amount || '') || !secret || secret.length<32) {
 console.error('Usage: node scripts/simulate-payment.mjs ORDER_UUID AMOUNT_IN_MINOR_UNITS [EVENT_ID]\nSet PAYMENT_WEBHOOK_SECRET in .env. This sends a simulator event only.'); process.exit(1);
}
const body=JSON.stringify({eventId:suppliedEventId || randomUUID(),orderId,amountCents:Number(amount)});
const timestamp=String(Math.floor(Date.now()/1000));
const signature=createHmac('sha256',secret).update(timestamp+'.'+body).digest('hex');
const base=process.env.API_URL || 'http://localhost:3000';
const response=await fetch(base+'/api/payments/simulator/webhook',{method:'POST',headers:{'Content-Type':'application/json','x-timestamp':timestamp,'x-signature':signature},body});
console.log(response.status,await response.json());
if(!response.ok)process.exitCode=1;
