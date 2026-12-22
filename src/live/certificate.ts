// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import { createPrivateKey, generateKeyPair, randomBytes, randomUUID, sign } from 'node:crypto';
import { promisify } from 'node:util';

/**
 * A self-signed X.509 certificate, made on this machine. Microsoft uses only
 * its public key and accepts 2048 to 4096 bits. Node.js can read certificates
 * but not write them, hence the few lines of DER below.
 */
export interface EncryptionKey {
  /** Goes to Microsoft and comes back with each notification. */
  readonly id: string;
  /** Base64 of the DER form, public part only. */
  readonly certificate: string;
  /** PKCS #8 in PEM. Never leaves this machine. */
  readonly private_key: string;
  readonly created_at: string;
}

const KEY_BITS = 3072;
const VALID_DAYS = 730;
const DAY_MS = 86_400_000;

const SEQUENCE = 0x30;
const SET = 0x31;
const INTEGER = 0x02;
const BIT_STRING = 0x03;
const OCTET_STRING = 0x04;
const OBJECT_ID = 0x06;
const UTF8_STRING = 0x0c;
const UTC_TIME = 0x17;
const BOOLEAN_TRUE = Buffer.from([0x01, 0x01, 0xff]);

const SHA256_WITH_RSA = Buffer.from('300d06092a864886f70d01010b0500', 'hex');
const COMMON_NAME = der(OBJECT_ID, Buffer.from('550403', 'hex'));
const KEY_USAGE = der(OBJECT_ID, Buffer.from('551d0f', 'hex'));
/** keyEncipherment and dataEncipherment. */
const ENCIPHERMENT = Buffer.from('03020430', 'hex');

export async function createEncryptionKey(now: number): Promise<EncryptionKey> {
  const pair = await promisify(generateKeyPair)('rsa', {
    modulusLength: KEY_BITS,
    publicKeyEncoding: { type: 'spki', format: 'der' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  // Says nothing about the user: the certificate goes to Microsoft.
  const name = der(SEQUENCE, der(SET, der(SEQUENCE, COMMON_NAME, der(UTF8_STRING, Buffer.from('teams-mcp')))));
  const serial = randomBytes(16);
  // Positive and without a leading zero, as DER wants it.
  serial.writeUInt8((serial.readUInt8(0) & 0x3f) | 0x40, 0);
  const usage = der(SEQUENCE, KEY_USAGE, BOOLEAN_TRUE, der(OCTET_STRING, ENCIPHERMENT));
  const body = der(
    SEQUENCE,
    der(0xa0, der(INTEGER, Buffer.from([2]))),
    der(INTEGER, serial),
    SHA256_WITH_RSA,
    name,
    der(SEQUENCE, utcTime(now - DAY_MS), utcTime(now + VALID_DAYS * DAY_MS)),
    name,
    pair.publicKey,
    der(0xa3, der(SEQUENCE, usage)),
  );
  const signature = sign('RSA-SHA256', body, createPrivateKey(pair.privateKey));
  const certificate = der(SEQUENCE, body, SHA256_WITH_RSA, der(BIT_STRING, Buffer.from([0]), signature));
  return {
    id: randomUUID(),
    certificate: certificate.toString('base64'),
    private_key: pair.privateKey,
    created_at: new Date(now).toISOString(),
  };
}

function der(tag: number, ...parts: readonly Buffer[]): Buffer {
  const content = Buffer.concat(parts);
  return Buffer.concat([Buffer.from([tag]), derLength(content.length), content]);
}

function derLength(length: number): Buffer {
  if (length < 0x80) return Buffer.from([length]);
  const hex = length.toString(16);
  const bytes = Buffer.from(hex.padStart(hex.length + (hex.length % 2), '0'), 'hex');
  return Buffer.concat([Buffer.from([0x80 | bytes.length]), bytes]);
}

/** YYMMDDHHMMSSZ, good until 2049. */
function utcTime(time: number): Buffer {
  const digits = new Date(time).toISOString().replace(/\D/g, '').slice(2, 14);
  return der(UTC_TIME, Buffer.from(`${digits}Z`));
}
