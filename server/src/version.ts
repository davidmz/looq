import pkg from '../package.json' with { type: 'json' };

export const SERVER_VERSION = pkg.version;
/** Major API version, also the /api/v1 route prefix. */
export const API_VERSION = '1';
