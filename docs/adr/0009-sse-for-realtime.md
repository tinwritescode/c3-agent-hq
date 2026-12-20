# Server-Sent Events, not WebSockets, for realtime

Note changes reach the web app over SSE. Traffic only flows from server to client, SSE works over plain HTTP with the existing Bearer auth and proxies, and the browser reconnects on its own. WebSockets would add a second protocol for no two-way need.
