# Split the C3 Core API from C3 TS Extensions

c3-nest began as a 1:1 wire-compatible remake of Go C3, proven by the parity script. New capabilities that Go C3 lacks (attachments, note events) are C3 TS Extensions: they are tagged separately in OpenAPI and the docs and are not checked for parity. The C3 Core API stays byte-for-byte compatible with Go C3.

## Considered Options

- Add every new capability to Go C3 as well: doubles the work.
- Drop the new capabilities: loses the use cases the web app exists to show.
