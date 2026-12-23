import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import test from "node:test";

// #166 (owner direction, Dec 20 2026): the Today page is abolished —
// "already on the front overview and holds nothing useful". The view,
// its side-nav entry and every navigation that pointed at it are gone;
// links that pointed at Today land on the Overview home instead, and
// SILK opens on Overview. The DATA layer is untouched on purpose: the
// bootstrap `today` payload and the /api/today endpoints stay, because
// the Overview home's Tasks block and counts feed from the same data.

const read = (rel) => readFile(new URL(rel, import.meta.url), "utf8");

test("the shell has no Today view, nav entry or landing path", async () => {
  const shell = await read("../app/silk-os.tsx");
  // No nav entry, no view id, no render branch, no component.
  assert.doesNotMatch(shell, /\{id:"today",label:"Today"/);
  assert.doesNotMatch(shell, /"today"/);
  assert.doesNotMatch(shell, /view==="today"/);
  assert.doesNotMatch(shell, /function Today\(/);
  assert.doesNotMatch(shell, /nav\("today"\)/);
  // SILK opens on the Overview home, and the mobile tab bar offers
  // Overview / Ask Silk / Memory only.
  assert.match(shell, /useState<View>\("home"\)/);
  assert.match(shell, /\["home","chat","memory"\]/);
  // The Overview Dashboard keeps its Tasks block, fed by data.today,
  // but its "Open tracker" link to the abolished page is gone.
  assert.match(shell, /<Panel title="Today" eyebrow=\{data\.today\.date\}/);
});

test("the Today v2 bridge and its route map are removed", async () => {
  const page = await read("../app/page.tsx");
  assert.doesNotMatch(page, /TodayV2Bridge/);
  await assert.rejects(access(new URL("../app/today-v2-bridge.tsx", import.meta.url)));
  await assert.rejects(access(new URL("../app/today-v2.module.css", import.meta.url)));
  await assert.rejects(access(new URL("../app/components/silk-route-map.tsx", import.meta.url)));
  await assert.rejects(access(new URL("../app/components/silk-route-map.module.css", import.meta.url)));
});

test("home links that pointed at Today now land on Overview", async () => {
  const bridge = await read("../app/home-command-bridge.tsx");
  assert.doesNotMatch(bridge, /openView\("Today"\)/);
  assert.doesNotMatch(bridge, /target: "Today"/);
  assert.doesNotMatch(bridge, /schedule: "Today"/);
  // The orb orbit, the Life Pulse schedule tile, the Your Day panel
  // action and the mobile dock all resolve to the Overview home.
  assert.match(bridge, /\{ label: "Overview", target: "Overview", icon: Home \}/);
  assert.match(bridge, /schedule: "Overview"/);
  assert.match(bridge, /openView\("Overview"\)/);
});

test("the today data layer is preserved for the Overview home", async () => {
  const core = await read("../worker/silk-core.js");
  // The endpoints the tracker used stay live for every other consumer.
  assert.match(core, /request\.method === "GET" && path === "\/api\/today"/);
  assert.match(core, /request\.method === "POST" && path === "\/api\/today"/);
  assert.match(core, /getTodayDashboard\(env\)/);
  // Bootstrap still carries the today payload the home renders from.
  assert.match(core, /today: \{ \.\.\.today, items: unfinished \}/);
  const shell = await read("../app/silk-os.tsx");
  assert.match(shell, /data\.today\.progress\.completed/);
  assert.match(shell, /data\.today\.week\.completed/);
  assert.match(shell, /data\.today\.deadlines/);
});
