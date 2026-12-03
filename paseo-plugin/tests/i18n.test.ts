import assert from "node:assert/strict";
import test from "node:test";

import {
  getWorkbenchCopy,
  normalizeWorkbenchLocale,
  resolveWorkbenchLocale,
} from "../shared/copy.ts";

test("Workbench locale resolution supports explicit Chinese and English values", () => {
  assert.equal(normalizeWorkbenchLocale("zh"), "zh-CN");
  assert.equal(normalizeWorkbenchLocale("zh-Hans"), "zh-CN");
  assert.equal(normalizeWorkbenchLocale("en-GB"), "en-US");
  assert.equal(resolveWorkbenchLocale({ language: "zh-CN" }), "zh-CN");
  assert.equal(resolveWorkbenchLocale({ locale: "en-US" }), "en-US");
});
