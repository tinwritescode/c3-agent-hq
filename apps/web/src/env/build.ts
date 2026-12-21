/** True under `vite dev`, false in a build. */
export const isDevServer = import.meta.env.DEV;

/** True in a production `vite build`, false in dev server or tests. */
export const isProductionBuild = import.meta.env.PROD;
