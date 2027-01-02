import assert from "node:assert/strict";
import test from "node:test";
import { configureNativeDiagnosticReporter, reportProjectReadFailure, type NativeDiagnostic } from "../client/native-diagnostics.ts";

test("project read failures deduplicate by safe category, scope and retries only", t => {
  const events: NativeDiagnostic[] = [];
  configureNativeDiagnosticReporter({ platform: "web", report: event => { events.push(event); } });
  t.after(() => configureNativeDiagnosticReporter(null));
  reportProjectReadFailure(new Error("Socket closed /private/project"), true, 3);
  reportProjectReadFailure(new Error("transport closed token=fake"), true, 3);
  reportProjectReadFailure("permission denied /secret", false, 3);
  reportProjectReadFailure(new Error("timed out /secret"), false, 2);
  reportProjectReadFailure({ message: "sensitive" }, false, 1);
  assert.deepEqual(events.map(event => event.details), [
    { category: "connection", scope: "workspace", retries: "2" },
    { category: "permission", scope: "global", retries: "2" },
    { category: "timeout", scope: "global", retries: "1" },
    { category: "unknown", scope: "global", retries: "0" },
  ]);
});
