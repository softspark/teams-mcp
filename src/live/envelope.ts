// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

import { constants, createDecipheriv, createHmac, privateDecrypt, timingSafeEqual } from 'node:crypto';

import { z } from 'zod';

import type { Message } from '../graph/schemas.js';
import { MessageSchema } from '../graph/schemas.js';
import type { EncryptionKey } from './certificate.js';

const AES_KEY_BYTES = 32;
const IV_BYTES = 16;

export const EncryptedContentSchema = z.object({
  data: z.string(),
  dataSignature: z.string(),
  dataKey: z.string(),
  encryptionCertificateId: z.string(),
});
export type EncryptedContent = z.infer<typeof EncryptedContentSchema>;

const ChatMessageSchema = MessageSchema.extend({ chatId: z.string() });
export type ChatMessage = Message & { readonly chatId: string };

/**
 * Opens an encrypted notification in the order Microsoft describes: unwrap the
 * key, check the signature, and only then decrypt. Returns null for anything
 * that is not a chat message encrypted for this profile; there is nothing to
 * tell apart for the caller, and the reason must not help who tampered.
 */
export function openMessage(content: EncryptedContent, keys: readonly EncryptionKey[]): ChatMessage | null {
  const key = keys.find((candidate) => candidate.id === content.encryptionCertificateId);
  if (!key) return null;
  try {
    // Microsoft's samples use OAEP with SHA-1, which is about padding, not about signing.
    const padding = { padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha1' };
    const symmetric = privateDecrypt({ key: key.private_key, ...padding }, Buffer.from(content.dataKey, 'base64'));
    if (symmetric.length !== AES_KEY_BYTES) return null;
    const data = Buffer.from(content.data, 'base64');
    const expected = createHmac('sha256', symmetric).update(data).digest();
    const signature = Buffer.from(content.dataSignature, 'base64');
    if (signature.length !== expected.length || !timingSafeEqual(signature, expected)) return null;
    const decipher = createDecipheriv('aes-256-cbc', symmetric, symmetric.subarray(0, IV_BYTES));
    const text = Buffer.concat([decipher.update(data), decipher.final()]).toString('utf-8');
    return ChatMessageSchema.parse(JSON.parse(text));
  } catch {
    return null;
  }
}
