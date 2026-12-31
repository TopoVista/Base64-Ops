# Disposable Mongo proof for dormant lexical generation — review gate only

This stack depends on prepared-operation draft #46 / 8946c5ecee519ed2815428e369476be70569ee2d and reuses the prior #41 disposable proof harness. It adds a tiny explicit request-kind guard to the dormant store, tests and a branch-specific pull-request workflow. No runtime wiring, release or production Mongo readiness change. Do not merge or enable.

## Actual fixture boundary

- Official [Mongo 8.0.40 linux/amd64 image](https://hub.docker.com/layers/amd64/mongo/8.0.40-noble/images/sha256-1330e3debc7dd71e268736767218376a66726de6bd8a0c401eaf15291204b181),
  exact platform digest and version assertion; no mutable latest image.
- Repository's normal free GitHub-hosted runner; singleton local replica set
  with WiredTiger, fixed named test container, tmpfs data, localhost-published
  port, bounded memory/CPU, no mounted workspace, no service account,
  no live Atlas, no credentials or external Mongo URI.
- Test entry requires the explicit CI fixture marker and GitHub Actions environment.
  Client connects only to literal 127.0.0.1:27027, direct connection,
  verifies exact replica set name, singleton host and writable primary.
  Database name is generated per test, strictly limited to the safe
  `lexgen_ci_<uuidhex>` prefix. No arbitrary environment-supplied URI.
- No destructive cleanup of any database. The runner stops only its exact
  disposable named container. Existing default unit tests do not discover
  integration tests; explicitly invoking them off this fixture skips them.

## Proof assertions

1. Actual unique request, slot, active partial and ordinal indexes. Two
   independent Mongo clients reserve the same key concurrently: one receives
   permit; concurrent distinct request is refused. Deliberate duplicated
   internal permit in the test cannot acquire staging twice. Ready exact
   manifest and hash match, no second permit, changed scope denied, duplicate
   ordinal fails the real unique constraint.
2. Independent Python process pauses after the first actual majority-acknowledged
   chunk has been inserted. The reader sees prior proved generation but no new
   complete generation. Kill only that synthetic process. Fresh client sees
   staging (no proof), old complete untouched, no replay or auto reclaim.
3. Another independent writer is killed after its final actual majority CAS
   acknowledgement but before returning a successful application result.
   Fresh client resolves the exact receipt and verifies its corpus and older
   generation. Deliberate corruption of one synthetic row makes its internal
   read fail closed; prior generation remains readable.
4. Actual retained-generation cap, no deletion or automatic cleanup.
5. New bound-versus-unbound request identity race using two real clients,
   exact requested revision at reserve; different revision and forged
   unbound permit rejected; one staging CAS; prior complete preserved.
6. Two real Mongo marker-damage fixtures, missing and explicit null:
   Mongo equality with null matches both. Bound request kind now independently
   fences each; generic receipt and reserve refuse; no chunks written.

New records explicitly record revision_bound or legacy_unbound. Missing kind
with a revision marker and unknown/null kind fail closed. Historical records
missing both fields cannot prove original request kind; they receive no new
permit. This detects specific marker inconsistencies, not arbitrary coordinated
tampering or trusted historical migration. Child partial/lost-response tests
now call the prepared bound adapter, with exact revision asserted.

The failure hooks delegate real Mongo commands; they do not fake the database,
request acknowledgement or compare-and-set result. They interrupt at explicit
application-process boundaries, not arbitrary timing guesses.

## Scope of evidence

[Mongo majority read concern](https://www.mongodb.com/docs/manual/reference/read-concern-majority/)
and [replica-set write concern](https://www.mongodb.com/docs/manual/core/replica-set-write-concern/)
define why the store's real primary-majority and write-majority paths should be
tested. A **one-member replica set** proves actual driver, index, and
application-process interruption behavior against a real server, not
three-member failover, container/server crash persistence, production Atlas
performance, tenant storage sizing, quota, retention, authorization or reader
integration. No production feature or provider use is implied.

Local environment cannot run this container (Docker engine unavailable);
ordinary local focused tests are expected to pass with seven real tests skipped
outside the guard. Use the exact remote CI logs to determine whether real tests
actually ran and passed. Do not substitute live Atlas or a paid service if
the disposable CI fixture cannot run.
