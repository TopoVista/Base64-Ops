# Base64 Ops event replay — local contract v1

The visual workflow studio emits a bounded, synthetic event stream from its deterministic simulation. It is **not** a GitHub Actions log stream, Kafka deployment, or live incident monitor.

Each NDJSON line is an immutable event with a schema version, stream ID, event ID (stream + sequence), 1-based contiguous sequence, logical offset in milliseconds (250 ms increments), fixture scenario, known event type, and structured synthetic step/attempt/detail. Logical offsets describe replay positions, not elapsed CI time or a real event timestamp. A fresh simulation has a new stream ID; restart replays the existing envelopes. Export contains emitted events only, independent of the timeline filter.

The local consumer rejects invalid schemas, wrong stream IDs, gaps and conflicting duplicate sequences. Identical duplicates do not change state. Events are capped at 80; payload detail is capped at 512 characters. No credentials, raw CI logs, user data, repository paths or write operations are included. Browser memory is not durable storage. A replay does not grant approval or trigger actions.

## Optional future broker adapter (not implemented)

Kafka ordering is partition-local; a future **server-side read-only** visibility adapter could route events by a stable authorized run ID as message key so one run is ordered within one partition. The consumer should validate version and authorization, dedupe by run ID + event ID, and persist the read-model and consumer offset/checkpoint transactionally or tolerate at-least-once delivery using idempotent processing. Gaps should trigger replay from an authorized durable log, not fabricating missing events. Transport timestamps must be kept distinct from logical sequence. Retention, access control, redaction, and failure recovery must be verified on an approved test broker before any deployment. No browser connection to broker credentials, no new external accounts, and no production broker or provider transport is configured here.

Reference: Apache Kafka [design and delivery semantics](https://kafka.apache.org/41/design/design/), [partition mapping and request protocol](https://kafka.apache.org/38/design/protocol/).
