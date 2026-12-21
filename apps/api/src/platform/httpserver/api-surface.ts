import { ApiTags } from '@nestjs/swagger';

/**
 * ADR 0007: every operation belongs to exactly one of these two surfaces. The parity script
 * compares only the C3 Core API with Go C3, so tagging an operation is what includes it.
 */
export const C3_CORE_API_TAG = 'C3 Core API';
export const C3_TS_EXTENSION_TAG = 'C3 TS Extension';

export const API_SURFACE_TAG_DESCRIPTIONS = {
  [C3_CORE_API_TAG]: 'Behaves exactly like Go C3 on the wire; proven by the parity script.',
  [C3_TS_EXTENSION_TAG]: 'Offered only by C3 TS; Go C3 has no equivalent.',
} as const;

/** Marks a controller or handler as wire-compatible with Go C3. */
export function CoreApi(): ClassDecorator & MethodDecorator {
  return ApiTags(C3_CORE_API_TAG);
}

/** Marks a controller or handler as offered only by C3 TS. */
export function TsExtension(): ClassDecorator & MethodDecorator {
  return ApiTags(C3_TS_EXTENSION_TAG);
}
