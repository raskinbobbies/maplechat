// Generated from MapleQueue by node scripts/sync-queue-monsters.mjs

// platform-monsters.ts
var bands = /* @__PURE__ */ new Map([
  ["pd3", [
    [0.57, ["echopus"]],
    [0.82, ["duskmander"]],
    [1, ["duskmander", "echopus"]]
  ]],
  ["rotting2", [
    [0.34, ["sporewood", "myewood", "fairy"]],
    [0.55, ["myewood", "duskmander"]],
    [1, ["duskmander"]]
  ]],
  ["sleepy3", [
    [0.45, ["curse_eye", "dark_golem", "jr_necki"]],
    [0.61, ["lupin", "curse_eye", "dark_golem"]],
    [0.78, ["dark_golem", "lupin"]],
    [1, ["dark_golem", "jr_boogie"]]
  ]],
  ["sleepy4", [[1, ["curse_eye", "dark_golem", "jr_necki", "jr_boogie"]]]],
  ["dv2", [
    [0.38, ["red_drake"]],
    [0.71, ["red_drake", "copper_drake"]],
    [1, ["fire_boar", "copper_drake"]]
  ]],
  ["tomb", [
    [0.37, ["sporewood", "rotten_cap", "fairy"]],
    [0.56, ["sporewood", "fairy"]],
    [1, ["rotten_cap", "fairy"]]
  ]]
]);
function platformMonsters(slug, { x, y }) {
  if (slug === "pd3" && y > 0.82 && x > 0.53) return ["duskmander"];
  return bands.get(slug)?.find(([bottom]) => y <= bottom)?.[1] ?? [];
}
export {
  platformMonsters
};
