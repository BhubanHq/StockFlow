import { randomBytes, scrypt as scryptCb, timingSafeEqual, createHash, createHmac } from 'node:crypto';
import { promisify } from 'node:util';
const scrypt = promisify(scryptCb);
export const hash = (text: string) => createHash('sha256').update(text).digest('hex');
export const token = () => randomBytes(32).toString('hex');
export async function passwordHash(password: string) {
 const salt = randomBytes(16).toString('hex');
 const key = await scrypt(password, salt, 64) as Buffer;
 return `${salt}:${key.toString('hex')}`;
}
export async function verifyPassword(password: string, encoded: string) {
 const [salt, key] = encoded.split(':');
 if (!salt || !key) return false;
 const actual = await scrypt(password, salt, 64) as Buffer;
 const expected = Buffer.from(key, 'hex');
 return actual.length === expected.length && timingSafeEqual(actual, expected);
}
export function validSignature(body: Buffer, timestamp: string, signature: string, secret: string) {
 if (!/^\d+$/.test(timestamp) || Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false;
 const expected = createHmac('sha256', secret).update(timestamp + '.').update(body).digest();
 const received = Buffer.from(signature, 'hex');
 return expected.length === received.length && timingSafeEqual(expected, received);
}
