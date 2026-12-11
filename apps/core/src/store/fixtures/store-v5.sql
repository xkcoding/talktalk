CREATE TABLE audit (
  seq INTEGER PRIMARY KEY,
  at TEXT NOT NULL,
  command_id TEXT,
  actor TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  from_state TEXT,
  to_state TEXT,
  reason TEXT,
  decider TEXT NOT NULL CHECK (length(decider) > 0),
  refs TEXT NOT NULL DEFAULT '{}'
) STRICT;
INSERT INTO audit (seq, at, command_id, actor, entity, entity_id, from_state, to_state, reason, decider, refs) VALUES (1, '2026-12-10T09:00:00.000Z', NULL, 'code:store.recovery', 'store', 'boot_01M9FJWKM03SPAHEMBCGF61Q3D', NULL, 'booted', NULL, 'code:store.recovery', '{}');
INSERT INTO audit (seq, at, command_id, actor, entity, entity_id, from_state, to_state, reason, decider, refs) VALUES (2, '2026-12-10T09:00:00.000Z', 'cmd_01M9FJWKM0W4E6QM82PDAEXG53', 'code:test', 'task', 'task_a', NULL, 'queued', NULL, 'rule:test.create', '{}');
INSERT INTO audit (seq, at, command_id, actor, entity, entity_id, from_state, to_state, reason, decider, refs) VALUES (3, '2026-12-10T09:00:00.000Z', 'cmd_01M9FJWKM0XKAXWREXN9AV0E0P', 'code:test', 'task', 'task_b', NULL, 'queued', NULL, 'rule:test.create', '{}');
INSERT INTO audit (seq, at, command_id, actor, entity, entity_id, from_state, to_state, reason, decider, refs) VALUES (4, '2026-12-10T09:00:00.000Z', 'cmd_01M9FJWKM0NRQTP2JM485263CA', 'code:test', 'task', 'task_a', 'queued', 'running', NULL, 'rule:fixture.start', '{}');
INSERT INTO audit (seq, at, command_id, actor, entity, entity_id, from_state, to_state, reason, decider, refs) VALUES (5, '2026-12-10T09:00:00.000Z', 'cmd_01M9FJWKM0QWV5JNM6CBN32RFC', 'code:fixture', 'outbox', 'effect_01M9FJWKM01BZQEMYPFB85N6J4', 'in_flight', 'unknown', 'ambiguous', 'code:store.outbox.once_unknown', '{"type":"x.unregistered"}');
INSERT INTO audit (seq, at, command_id, actor, entity, entity_id, from_state, to_state, reason, decider, refs) VALUES (6, '2026-12-10T09:00:00.000Z', 'cmd_01M9FJWKM0FV2W8Y649YTJGQRH', 'code:test', 'outbox', 'effect_01M9FJWKM04N0TJ48XT5QKS069', 'pending', 'superseded', 'cancelled', 'rule:fixture.cancel', '{"serialKey":"attempt:B"}');
INSERT INTO audit (seq, at, command_id, actor, entity, entity_id, from_state, to_state, reason, decider, refs) VALUES (7, '2026-12-10T09:00:01.000Z', 'cmd_Q50V80VZPHQV0SWVJK0R2P2QK3', 'code:store.timers', 'timer', 'timer_2', 'armed', 'fired', NULL, 'code:store.timers', '{"kind":"fixture","subject":"task_b"}');
INSERT INTO audit (seq, at, command_id, actor, entity, entity_id, from_state, to_state, reason, decider, refs) VALUES (8, '2026-12-10T09:00:01.000Z', 'cmd_Q50V80VZPHQV0SWVJK0R2P2QK3', 'code:store.timers', 'fixture', 'task_b', NULL, 'expired', NULL, 'rule:fixture.timer', '{}');
CREATE TABLE deleted_keys (
  entity TEXT NOT NULL,
  id TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version >= 1),
  PRIMARY KEY (entity, id)
) STRICT;
CREATE TABLE fixture_tasks (
  id TEXT PRIMARY KEY,
  version INTEGER NOT NULL CHECK (version >= 1),
  state TEXT NOT NULL,
  since TEXT NOT NULL,
  reason TEXT,
  as_of TEXT NOT NULL,
  fields TEXT NOT NULL DEFAULT '{}'
) STRICT;
INSERT INTO fixture_tasks (id, version, state, since, reason, as_of, fields) VALUES ('task_a', 2, 'running', '2026-12-10T09:00:00.000Z', NULL, '2026-12-10T09:00:00.000Z', '{"generation":1}');
INSERT INTO fixture_tasks (id, version, state, since, reason, as_of, fields) VALUES ('task_b', 1, 'queued', '2026-12-10T09:00:00.000Z', NULL, '2026-12-10T09:00:00.000Z', '{"generation":2}');
CREATE TABLE leases (
  name TEXT PRIMARY KEY,
  holder TEXT,
  epoch INTEGER NOT NULL,
  until_ms INTEGER NOT NULL,
  boot_id TEXT
) STRICT;
INSERT INTO leases (name, holder, epoch, until_ms, boot_id) VALUES ('final:/repo', 'w', 1, 1796893230000, 'boot_01M9FJWKM03SPAHEMBCGF61Q3D');
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
INSERT INTO meta (key, value) VALUES ('boot', 'boot_01M9FJWKM03SPAHEMBCGF61Q3D');
CREATE TABLE outbox (
  id TEXT PRIMARY KEY,
  effect_type TEXT NOT NULL,
  class TEXT NOT NULL CHECK (class IN ('idempotent', 'probeable', 'once')),
  payload TEXT NOT NULL,
  dedupe_key TEXT NOT NULL,
  serial_key TEXT,
  preconditions TEXT NOT NULL,
  subject TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending', 'claimed', 'in_flight', 'done', 'failed', 'unknown', 'superseded')),
  phase TEXT NOT NULL DEFAULT 'run' CHECK (phase IN ('run', 'probe')),
  claim_epoch INTEGER NOT NULL DEFAULT 0,
  lease_until INTEGER,
  claimed_by TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  probe_errors INTEGER NOT NULL DEFAULT 0,
  next_at INTEGER NOT NULL DEFAULT 0,
  created_seq INTEGER NOT NULL UNIQUE,
  reason TEXT,
  result TEXT,
  evidence TEXT NOT NULL DEFAULT '[]',
  command_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
INSERT INTO outbox (id, effect_type, class, payload, dedupe_key, serial_key, preconditions, subject, status, phase, claim_epoch, lease_until, claimed_by, attempts, probe_errors, next_at, created_seq, reason, result, evidence, command_id, created_at, updated_at) VALUES ('effect_01M9FJWKM07JCBBZAYBE2G7DKY', 'fx.idempotent', 'idempotent', '{"ref":"dk-done"}', 'dk-done', NULL, '[]', NULL, 'in_flight', 'run', 1, 1796893201000, 'w', 1, 0, 0, 1, NULL, NULL, '[]', 'cmd_01M9FJWKM0J9EZMRTMSSAC27XE', '2026-12-10T09:00:00.000Z', '2026-12-10T09:00:00.000Z');
INSERT INTO outbox (id, effect_type, class, payload, dedupe_key, serial_key, preconditions, subject, status, phase, claim_epoch, lease_until, claimed_by, attempts, probe_errors, next_at, created_seq, reason, result, evidence, command_id, created_at, updated_at) VALUES ('effect_01M9FJWKM097F8DQB1AJBMZAHG', 'fx.once', 'once', '{"ref":"dk-claimed"}', 'dk-claimed', 'attempt:A', '[]', NULL, 'claimed', 'run', 1, 1796893201000, 'w', 0, 0, 0, 2, NULL, NULL, '[]', 'cmd_01M9FJWKM0CYQQE6VDDFDDT5S1', '2026-12-10T09:00:00.000Z', '2026-12-10T09:00:00.000Z');
INSERT INTO outbox (id, effect_type, class, payload, dedupe_key, serial_key, preconditions, subject, status, phase, claim_epoch, lease_until, claimed_by, attempts, probe_errors, next_at, created_seq, reason, result, evidence, command_id, created_at, updated_at) VALUES ('effect_01M9FJWKM04FTMS7GBEPFCX63N', 'fx.once', 'once', '{"ref":"dk-pending"}', 'dk-pending', 'attempt:A', '[]', NULL, 'pending', 'run', 0, NULL, NULL, 0, 0, 0, 3, NULL, NULL, '[]', 'cmd_01M9FJWKM08GZ7YCWEH1K00TRD', '2026-12-10T09:00:00.000Z', '2026-12-10T09:00:00.000Z');
INSERT INTO outbox (id, effect_type, class, payload, dedupe_key, serial_key, preconditions, subject, status, phase, claim_epoch, lease_until, claimed_by, attempts, probe_errors, next_at, created_seq, reason, result, evidence, command_id, created_at, updated_at) VALUES ('effect_01M9FJWKM071ETCJW1CXXCY46Y', 'fx.probeable', 'probeable', '{"ref":"dk-inflight"}', 'dk-inflight', NULL, '[]', NULL, 'in_flight', 'run', 1, 1796893201000, 'w', 1, 0, 0, 4, NULL, NULL, '[]', 'cmd_01M9FJWKM0H7FW41Z35MYYJVS9', '2026-12-10T09:00:00.000Z', '2026-12-10T09:00:00.000Z');
INSERT INTO outbox (id, effect_type, class, payload, dedupe_key, serial_key, preconditions, subject, status, phase, claim_epoch, lease_until, claimed_by, attempts, probe_errors, next_at, created_seq, reason, result, evidence, command_id, created_at, updated_at) VALUES ('effect_01M9FJWKM04N0TJ48XT5QKS069', 'fx.once', 'once', '{"ref":"dk-superseded"}', 'dk-superseded', 'attempt:B', '[]', NULL, 'superseded', 'run', 0, NULL, NULL, 0, 0, 0, 5, 'cancelled', NULL, '[]', 'cmd_01M9FJWKM0P5AKFDCRQ505S9DF', '2026-12-10T09:00:00.000Z', '2026-12-10T09:00:00.000Z');
INSERT INTO outbox (id, effect_type, class, payload, dedupe_key, serial_key, preconditions, subject, status, phase, claim_epoch, lease_until, claimed_by, attempts, probe_errors, next_at, created_seq, reason, result, evidence, command_id, created_at, updated_at) VALUES ('effect_01M9FJWKM01BZQEMYPFB85N6J4', 'x.unregistered', 'once', '{"ref":"dk-hookless"}', 'dk-hookless', NULL, '[]', 'task_b', 'unknown', 'run', 2, NULL, NULL, 1, 0, 0, 6, 'ambiguous', NULL, '[]', 'cmd_01M9FJWKM0EV2XQS485D9QM492', '2026-12-10T09:00:00.000Z', '2026-12-10T09:00:00.000Z');
CREATE TABLE receipts (
  command_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  actor TEXT NOT NULL,
  digest TEXT NOT NULL,
  ok INTEGER NOT NULL CHECK (ok IN (0, 1)),
  result TEXT NOT NULL,
  at TEXT NOT NULL
, seq INTEGER NOT NULL DEFAULT 0) STRICT;
INSERT INTO receipts (command_id, name, actor, digest, ok, result, at, seq) VALUES ('cmd_01M9FJWKM0W4E6QM82PDAEXG53', 'test.command', 'code:test', '605953f5ec85d7ced19ffa9391dd6458ba6b386a500d115100ef5684815e1ac6', 1, 'null', '2026-12-10T09:00:00.000Z', 8);
INSERT INTO receipts (command_id, name, actor, digest, ok, result, at, seq) VALUES ('cmd_01M9FJWKM0XKAXWREXN9AV0E0P', 'test.command', 'code:test', 'aed1bec1970847aa84168bdb19daf87fc0da15df9b1f80c318ab074a94e540ba', 1, 'null', '2026-12-10T09:00:00.000Z', 8);
INSERT INTO receipts (command_id, name, actor, digest, ok, result, at, seq) VALUES ('cmd_01M9FJWKM0NRQTP2JM485263CA', 'test.command', 'code:test', 'c21c3428d9d9454ca30d71da577ec8bfcbab770ef2eb1b1f6766f39108fa6938', 1, 'null', '2026-12-10T09:00:00.000Z', 8);
INSERT INTO receipts (command_id, name, actor, digest, ok, result, at, seq) VALUES ('cmd_01M9FJWKM0J9EZMRTMSSAC27XE', 'test.enqueue', 'code:test', 'beebf0c01cb799bdc58e256cbb61964f2b22b6d5079919cd177ef2871c259fc0', 1, 'null', '2026-12-10T09:00:00.000Z', 8);
INSERT INTO receipts (command_id, name, actor, digest, ok, result, at, seq) VALUES ('cmd_01M9FJWKM0CYQQE6VDDFDDT5S1', 'test.enqueue', 'code:test', '5faceb355435efb0d192f26376130250b3866d79d5cbcad423ce7e2a9bba5db3', 1, 'null', '2026-12-10T09:00:00.000Z', 8);
INSERT INTO receipts (command_id, name, actor, digest, ok, result, at, seq) VALUES ('cmd_01M9FJWKM08GZ7YCWEH1K00TRD', 'test.enqueue', 'code:test', '286b31a0aee79182f9f0cd9a47a148f86b1b0490fd97671e56add23b5e54493d', 1, 'null', '2026-12-10T09:00:00.000Z', 8);
INSERT INTO receipts (command_id, name, actor, digest, ok, result, at, seq) VALUES ('cmd_01M9FJWKM0H7FW41Z35MYYJVS9', 'test.enqueue', 'code:test', 'bcc936027654402f809e661aedaca5f316b50962396b26c4f24652dde4550289', 1, 'null', '2026-12-10T09:00:00.000Z', 8);
INSERT INTO receipts (command_id, name, actor, digest, ok, result, at, seq) VALUES ('cmd_01M9FJWKM0P5AKFDCRQ505S9DF', 'test.enqueue', 'code:test', 'a93cfd00d8b229289fdc8e65995cfc0f6af37e19de89173aaa3f7d79f881e690', 1, 'null', '2026-12-10T09:00:00.000Z', 8);
INSERT INTO receipts (command_id, name, actor, digest, ok, result, at, seq) VALUES ('cmd_01M9FJWKM0EV2XQS485D9QM492', 'test.enqueue', 'code:test', 'd19f669b290fef2fa86db0f9359485ad4d769913b50075375cb18d12cb10b696', 1, 'null', '2026-12-10T09:00:00.000Z', 8);
INSERT INTO receipts (command_id, name, actor, digest, ok, result, at, seq) VALUES ('cmd_01M9FJWKM0QWV5JNM6CBN32RFC', 'effect.ambiguous', 'code:fixture', '8229dd432bd8fc9849831a4ad2451cda17c699d64349ea3df4d4ea83466e01da', 1, '{"status":"unknown"}', '2026-12-10T09:00:00.000Z', 8);
INSERT INTO receipts (command_id, name, actor, digest, ok, result, at, seq) VALUES ('cmd_01M9FJWKM0FV2W8Y649YTJGQRH', 'test.command', 'code:test', 'afd6f04074d734bb9e29c389933a9de62a795a748dfa5d5b7759b3e6e8404faf', 1, 'null', '2026-12-10T09:00:00.000Z', 8);
INSERT INTO receipts (command_id, name, actor, digest, ok, result, at, seq) VALUES ('cmd_Q50V80VZPHQV0SWVJK0R2P2QK3', 'timer.fired', 'code:store.timers', '6a42b902cf94518a7b6a5ba21364f8ea5b4ec3f06866bbf5bebc54a9ffc63203', 1, '{"fired":true}', '2026-12-10T09:00:01.000Z', 8);
CREATE TABLE schema_migrations (
  namespace TEXT NOT NULL,
  version INTEGER NOT NULL,
  checksum TEXT NOT NULL,
  applied_at TEXT NOT NULL,
  PRIMARY KEY (namespace, version)
) STRICT;
INSERT INTO schema_migrations (namespace, version, checksum, applied_at) VALUES ('store', 1, '18d0cca63853a79df17050ad5dec12aa69938220ff8c3e1d3fc528349ab73012', '2026-12-10T09:00:00.000Z');
INSERT INTO schema_migrations (namespace, version, checksum, applied_at) VALUES ('store', 2, 'ede0f1c1b471a2de885eb790e9277d13b13c2176b7263f0813cc53bb75052411', '2026-12-10T09:00:00.000Z');
INSERT INTO schema_migrations (namespace, version, checksum, applied_at) VALUES ('store', 3, '9f8598f375509faa070c445bc5cb4be09e196ca35a2b891f53affb57b973c965', '2026-12-10T09:00:00.000Z');
INSERT INTO schema_migrations (namespace, version, checksum, applied_at) VALUES ('fixture', 1, '04f773eee93c55df6ab7345dbd3f049906760b0267efb1fe26682fa3cefd51e0', '2026-12-10T09:00:00.000Z');
INSERT INTO schema_migrations (namespace, version, checksum, applied_at) VALUES ('store', 4, 'f8424c1e99bb6302e10ac6d2930f9195b7d16c4165edb34c40750e35b3cb4d89', '2026-12-10T09:00:00.000Z');
INSERT INTO schema_migrations (namespace, version, checksum, applied_at) VALUES ('store', 5, '99c9eeaca13c5d9431429d1e8b4f2b37fddbe76bd0f6ab751fab30508a375156', '2026-12-10T09:00:00.000Z');
CREATE TABLE timers (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  subject TEXT NOT NULL,
  due_at INTEGER NOT NULL,
  armed INTEGER NOT NULL CHECK (armed IN (0, 1)),
  fired INTEGER NOT NULL DEFAULT 0 CHECK (fired IN (0, 1)),
  updated_at TEXT NOT NULL
, generation INTEGER NOT NULL DEFAULT 0) STRICT;
INSERT INTO timers (id, kind, subject, due_at, armed, fired, updated_at, generation) VALUES ('timer_1', 'fixture', 'task_a', 1796893260000, 1, 0, '2026-12-10T09:00:00.000Z', 1);
INSERT INTO timers (id, kind, subject, due_at, armed, fired, updated_at, generation) VALUES ('timer_2', 'fixture', 'task_b', 1796893201000, 0, 1, '2026-12-10T09:00:01.000Z', 1);
CREATE TABLE unattended (
  effect_id TEXT PRIMARY KEY REFERENCES outbox (id),
  type TEXT NOT NULL,
  subject TEXT,
  code TEXT NOT NULL,
  created_at TEXT NOT NULL
) STRICT;
INSERT INTO unattended (effect_id, type, subject, code, created_at) VALUES ('effect_01M9FJWKM01BZQEMYPFB85N6J4', 'x.unregistered', 'task_b', 'no_hook', '2026-12-10T09:00:00.000Z');
CREATE TRIGGER audit_gapless BEFORE INSERT ON audit
WHEN NEW.seq IS NOT (SELECT COALESCE(MAX(seq), 0) + 1 FROM audit)
BEGIN SELECT RAISE(ABORT, 'audit sequence must be gapless'); END;
CREATE TRIGGER audit_no_delete BEFORE DELETE ON audit
BEGIN SELECT RAISE(ABORT, 'audit rows are append-only'); END;
CREATE TRIGGER audit_no_update BEFORE UPDATE ON audit
BEGIN SELECT RAISE(ABORT, 'audit rows are append-only'); END;
CREATE INDEX outbox_by_serial_key ON outbox (serial_key, created_seq);
CREATE INDEX outbox_by_status ON outbox (status, next_at, created_seq);
