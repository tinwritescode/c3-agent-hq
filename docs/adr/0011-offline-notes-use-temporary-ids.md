# Offline notes get a temporary id instead of a client-chosen id

An Unsynced Note gets a temporary id on the device, which is swapped for the API's id once the create succeeds; `Idempotency-Key` makes the retried create safe. Letting the client choose the id would be simpler offline, but it changes the create contract of the C3 Core API and would break wire compatibility with Go C3 (see ADR 0007).
