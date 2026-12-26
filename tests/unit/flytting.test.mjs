// Arbeidsflyten Flytting (.github/workflows/flytting.yml). Krypteringen selv er libsodium (sealed box), som GitHub
// krever, og testes ikke her.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fill, pick } from "../../scripts/flytting/seal.mjs";

const plan = { envs: { production: { key_id: "p", key: "AAAA", names: ["A", "B", "ugyldig-navn"] } } };

test("tar med navnene i planen som har en verdi, og melder resten", () => {
  const r = pick(plan, "production", { A: "a", B: "", C: "c" });
  assert.deepEqual(r.have, ["A"]);
  assert.deepEqual(r.missing, ["B"]);
  assert.equal(r.key.key_id, "p");
});

test("uten nøkkel for miljøet stopper det", () => {
  assert.throws(() => pick(plan, "annet", {}));
  assert.throws(() => pick({}, "production", {}));
});

test("ALERT_FROM blir varsel@ på domenet over vertsnavnet bare når ALERT_TO finnes", () => {
  assert.equal(fill({ ALERT_TO: "x", WX_HOSTNAME: "wx.example.invalid" }).ALERT_FROM, "varsel@example.invalid");
  assert.equal(fill({ ALERT_TO: "x", ALERT_FROM: "a", WX_HOSTNAME: "wx.example.invalid" }).ALERT_FROM, "a");
  assert.equal(fill({ WX_HOSTNAME: "wx.example.invalid" }).ALERT_FROM, undefined);
});
