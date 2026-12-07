import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { applyObservations } from "../.test-dist/monitor/diff.js";
import { createEmptyMonitorState, normalizeDelivery } from "../.test-dist/monitor/model.js";
import {
  FileMonitorStateStore,
  MonitorStateBusyError,
  MonitorStateCorruptError,
} from "../.test-dist/monitor/state-store.js";

const firstTime = "2026-01-01T00:00:00.000Z";
const secondTime = "2026-01-01T01:00:00.000Z";

function delivery(statusCode = 2) {
  return {
    carrier_code: "ups",
    tracking_number: "SYNTHETIC-42",
    description: "Synthetic parcel",
    status_code: statusCode,
    events: [{ event: "Synthetic event", date: firstTime }],
  };
}

test("normalization and changes are deterministic", () => {
  const observation = normalizeDelivery(delivery(), firstTime);
  const baseline = applyObservations(createEmptyMonitorState(firstTime), [observation], firstTime);
  assert.equal(baseline.changes[0].kind, "first_seen");

  const changed = normalizeDelivery(delivery(4), secondTime);
  const update = applyObservations(baseline.state, [changed], secondTime);
  assert.deepEqual(update.changes.map((item) => item.kind), ["status_changed"]);
  assert.equal(
    applyObservations(baseline.state, [changed], secondTime).changes[0].changeId,
    update.changes[0].changeId
  );
});

test("a parcel requires two successful omissions before becoming inactive", () => {
  const observation = normalizeDelivery(delivery(), firstTime);
  const baseline = applyObservations(createEmptyMonitorState(firstTime), [observation], firstTime);
  const once = applyObservations(baseline.state, [], secondTime);
  assert.equal(once.changes.length, 0);
  assert.equal(Object.values(once.state.parcels)[0].active, true);
  const twice = applyObservations(once.state, [], "2026-01-01T02:00:00.000Z");
  assert.equal(twice.changes[0].kind, "inactive");
});

test("state writes atomically and lock rejects concurrent work", async () => {
  const directory = await mkdtemp(join(tmpdir(), "parcel-state-test-"));
  const store = new FileMonitorStateStore(directory);
  const state = createEmptyMonitorState(firstTime);
  await store.save(state);
  const saved = JSON.parse(await readFile(store.statePath, "utf8"));
  assert.equal(saved.revision, 1);

  const release = await store.acquireLock();
  await assert.rejects(store.acquireLock(), MonitorStateBusyError);
  await release();
});

test("corrupt state is quarantined and never treated as empty", async () => {
  const directory = await mkdtemp(join(tmpdir(), "parcel-corrupt-test-"));
  const store = new FileMonitorStateStore(directory);
  await writeFile(store.statePath, "not-json", "utf8");
  await assert.rejects(store.load(), MonitorStateCorruptError);
});

test("repeated transitions retain each occurrence and replay deterministically", () => {
  let state = createEmptyMonitorState(firstTime);
  const ids = [];
  for (const [hour, status] of [2, 4, 2, 4].entries()) {
    const at = `2026-01-01T0${hour}:00:00.000Z`;
    const observation = normalizeDelivery(delivery(status), at);
    const result = applyObservations(state, [observation], at);
    assert.deepEqual(applyObservations(state, [observation], at).changes, result.changes);
    ids.push(...result.changes.map(change => change.changeId));
    state = result.state;
  }
  assert.equal(new Set(ids).size, 4);
  assert.equal(Object.keys(state.changes).length, 4);
});

test("malformed state maps and entries are quarantined without losing their bytes", async () => {
  for (const field of ["parcels", "changes", "notifications", "unifiEvents"]) {
    for (const value of [[], "invalid", 1, { fixture: null }, { fixture: {} }]) {
      const directory = await mkdtemp(join(tmpdir(), "parcel-invalid-map-"));
      const store = new FileMonitorStateStore(directory);
      const bytes = JSON.stringify({ ...createEmptyMonitorState(firstTime), [field]: value });
      await writeFile(store.statePath, bytes);
      let corruption;
      await assert.rejects(store.load(), error => {
        corruption = error;
        return error instanceof MonitorStateCorruptError;
      });
      assert.equal(await readFile(corruption.quarantinePath, "utf8"), bytes);
    }
  }
});

test("valid populated state loads with legacy change IDs intact", async () => {
  const directory = await mkdtemp(join(tmpdir(), "parcel-populated-"));
  const store = new FileMonitorStateStore(directory);
  const state = applyObservations(createEmptyMonitorState(firstTime),
    [normalizeDelivery(delivery(), firstTime)], firstTime).state;
  const change = Object.values(state.changes)[0];
  state.changes = { legacy: { ...change, changeId: "legacy" } };
  state.notifications.notice = {
    notificationId: "notice", status: "pending", createdAt: firstTime,
    attemptCount: 0, changeIds: ["legacy"], payload: {},
  };
  state.unifiEvents.event = {
    eventId: "event", receivedAt: firstTime, updatedAt: firstTime,
    stage: "received", expiresAt: secondTime, data: {},
  };
  await writeFile(store.statePath, JSON.stringify(state));
  assert.deepEqual(await store.load(), state);
  for (const mutate of [
    copy => { Object.values(copy.parcels)[0].latest.statusCode = "invalid"; },
    copy => { copy.notifications.notice.changeIds = [null]; },
    copy => { copy.unifiEvents.event.data = []; },
    copy => { copy.changes.legacy.occurredAt = null; },
    copy => { copy.pollControl.requestAttempts = [null]; },
  ]) {
    const invalid = structuredClone(state);
    mutate(invalid);
    await writeFile(store.statePath, JSON.stringify(invalid));
    await assert.rejects(store.load(), MonitorStateCorruptError);
  }
});
