import { OpenFeature } from '@openfeature/web-sdk';

export const enabled = OpenFeature.getClient().getBooleanValue('note-import', true);
