// Shared parts of request schemas.
import { type TProperties, Type } from 'typebox';

/** Request body: fields outside the schema are a 400 (API.md §1). */
export const Body = <P extends TProperties>(properties: P) =>
  Type.Object(properties, { additionalProperties: false });

/** A 204 without a body: described so in openapi.json, not as a default 200. */
export const NoContent = { 204: Type.Null({ description: 'No body' }) };
