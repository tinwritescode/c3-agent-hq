export const RAPIDOC_VERSION = '15.0.0';
export const RAPIDOC_SCRIPT_URL = `https://cdn.jsdelivr.net/npm/rapidoc@${RAPIDOC_VERSION}/dist/rapidoc-min.js`;
export const RAPIDOC_SCRIPT_INTEGRITY =
  'sha384-DCySZwnB3NGXX0bVjItLySh4uGM+fAXwCtsOaIsfeKcFNiaP8txGmu8ax8Pm3p3H';

export interface RenderRapiDocHtmlOptions {
  readonly title: string;
  readonly specUrl: string;
}

function escapeHtmlAttr(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

/**
 * Renders the self-contained RapiDoc OpenAPI 3.1 interactive UI HTML:
 *   - 1-click inline `TRY` console (no extra Test -> Send modal hop)
 *   - `persist-auth="true"` so Bearer JWTs survive page reloads via localStorage
 *   - Dynamic `server-url` bound to `window.location.origin` (works identically on
 *     localhost, Railway service domains, and custom domains)
 *   - Pinned CDN version with Subresource Integrity (SHA-384).
 */
export function renderRapiDocHtml(options: RenderRapiDocHtmlOptions): string {
  const safeTitle = escapeHtmlAttr(options.title);
  const safeSpecUrl = escapeHtmlAttr(options.specUrl);

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${safeTitle}</title>
    <style>
      html, body {
        margin: 0;
        padding: 0;
        height: 100%;
        background: #1f1f23;
      }
      rapi-doc {
        width: 100%;
        height: 100%;
      }
    </style>
    <script
      type="module"
      src="${RAPIDOC_SCRIPT_URL}"
      integrity="${RAPIDOC_SCRIPT_INTEGRITY}"
      crossorigin="anonymous"
    ></script>
  </head>
  <body>
    <rapi-doc
      id="rapidoc"
      spec-url="${safeSpecUrl}"
      color-scheme="dark"
      primary-color="#38bdf8"
      render-style="focused"
      show-header="false"
      allow-try="true"
      allow-authentication="true"
      persist-auth="true"
      fill-request-fields-with-example="true"
      allow-spec-url-load="false"
      allow-spec-file-load="false"
    ></rapi-doc>
    <script>
      (() => {
        const el = document.getElementById('rapidoc');
        const origin = window.location.origin;
        if (!el || !origin || origin === 'null') return;
        el.setAttribute('server-url', origin);
        el.setAttribute('default-api-server', origin);
      })();
    </script>
  </body>
</html>
`;
}
