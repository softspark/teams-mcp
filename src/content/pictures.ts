// SPDX-License-Identifier: Apache-2.0
// Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
// Source: https://github.com/softspark/teams-mcp

const HOSTED_CONTENT = /^https:\/\/graph\.microsoft\.com\/[^?#]*\/hostedContents\/([^/?#]+)\/(?:\$|%24)value$/i;
export const PICTURE_ID = /^[A-Za-z0-9+/=_-]{1,1000}$/;

/** Kinds every browser shows and none of which can carry a script. SVG is left out for that reason. */
export type PictureType = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';

/** Decides by the content. What the sender or Microsoft call it does not count. */
export function pictureType(bytes: Buffer): PictureType | null {
  const starts = (signature: string, at = 0): boolean => bytes.subarray(at, at + signature.length).equals(Buffer.from(signature, 'latin1'));
  if (starts('\x89PNG\r\n\x1a\n')) return 'image/png';
  if (starts('\xff\xd8\xff')) return 'image/jpeg';
  if (starts('GIF87a') || starts('GIF89a')) return 'image/gif';
  return starts('RIFF') && starts('WEBP', 8) ? 'image/webp' : null;
}

/**
 * Id of a picture that Teams keeps with the message, from the address in the
 * message. Only the id is used: chat and message always come from the caller,
 * so an address a sender made up cannot lead anywhere else.
 */
export function hostedPictureId(source: string): string | null {
  const encoded = HOSTED_CONTENT.exec(source)?.[1];
  if (encoded === undefined) return null;
  try {
    const id = decodeURIComponent(encoded);
    return PICTURE_ID.test(id) ? id : null;
  } catch {
    return null;
  }
}
