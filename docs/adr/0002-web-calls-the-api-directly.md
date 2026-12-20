# The web app calls the API directly, with no BFF

One generated client runs both in server loaders and in the browser and sends the Owner's Clerk token as a Bearer header straight to the API, which allows the web origin through CORS. A backend-for-frontend would hide the API, but the API is the product's public contract, and its headers (`ETag`, `Idempotency-Key`, `Link`, `Retry-After`) must reach the client unchanged. Start server functions are kept for work that needs server-only secrets.
