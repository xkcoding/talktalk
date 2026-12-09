// Aggregates results/<variant>/<scenario>/rep*/ into results/summary.{json,md}.
//   bun scripts/summarize.ts
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const RESULTS = resolve(import.meta.dir, "../results");
const read = (p: string) => (existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : null);
const reps = (dir: string) => (existsSync(dir) ? readdirSync(dir).filter((d) => d.startsWith("rep")).sort().map((d) => join(dir, d)) : []);
const f1 = (n: number | undefined) => (n === undefined || Number.isNaN(n) ? "–" : n.toFixed(1));
const median = (a: number[]) => {
  const s = [...a].sort((x, y) => x - y);
  return s.length ? s[Math.floor((s.length - 1) / 2)]! : NaN;
};

type Row = Record<string, unknown>;
const summary: Record<string, Record<string, Row>> = {};
const md: string[] = [];

for (const variant of ["stock", "unlocked"]) {
  const vdir = join(RESULTS, variant);
  if (!existsSync(vdir)) continue;
  summary[variant] = {};
  md.push(`\n### ${variant}\n`);
  md.push("| scenario | probe fps per rep | probe median / p99 / max interval (ms) | intervals >16.7 ms (per rep) | intervals >12.5 ms (per rep) | rAF fps per rep | rAF max (ms) | tokens/s |");
  md.push("|---|---|---|---|---|---|---|---|");
  for (const scenario of readdirSync(vdir).sort()) {
    if (scenario === "cold") continue;
    const rs = reps(join(vdir, scenario));
    const probes = rs.map((r) => read(join(r, "probe.json"))).filter(Boolean);
    const pages = rs.map((r) => read(join(r, "page.json"))).filter(Boolean);
    const row: Row = {
      reps: rs.length,
      probeFps: probes.map((p) => p.distinctFps),
      probeMedianMs: probes.map((p) => p.intervalMs.median),
      probeP99Ms: probes.map((p) => p.intervalMs.p99),
      probeMaxMs: probes.map((p) => p.intervalMs.max),
      probeOver16_7: probes.map((p) => p.over16_7ms),
      probeOver12_5: probes.map((p) => p.over12_5ms),
      probeHist: probes.map((p) => p.periodsHistogram),
      rafFps: pages.map((p) => p.raf.fps),
      rafMaxMs: pages.map((p) => p.raf.max),
      rafOver16_7: pages.map((p) => p.raf.over16_7),
      tokensPerSecond: pages.map((p) => p.tokensPerSecond),
      scrollTravel: pages.map((p) => p.scrollTravel),
      scrollEvents: pages.map((p) => p.scrollEvents),
    };
    const anchor = rs.map((r) => read(join(r, "anchor.json"))).filter(Boolean);
    if (anchor.length) row.anchor = anchor.map((a) => ({ pass: a.pass, worstDriftPx: a.worstDriftPx }));
    const mem = rs.map((r) => read(join(r, "memory.json"))).filter(Boolean);
    if (mem.length) row.memory = mem;
    const pref = rs.map((r) => read(join(r, "fps-pref.json"))).filter(Boolean);
    if (pref.length) row.fpsPref = pref[0];
    summary[variant][scenario] = row;
    const arr = (k: string) => (row[k] as number[]) ?? [];
    md.push(
      `| ${scenario} | ${arr("probeFps").map(f1).join(" / ") || "–"} | ${
        probes.length ? `${f1(median(arr("probeMedianMs")))} / ${f1(Math.max(...arr("probeP99Ms")))} / ${f1(Math.max(...arr("probeMaxMs")))}` : "–"
      } | ${arr("probeOver16_7").join(" / ") || "–"} | ${arr("probeOver12_5").join(" / ") || "–"} | ${arr("rafFps").map(f1).join(" / ") || "–"} | ${
        pages.length ? f1(Math.max(...arr("rafMaxMs"))) : "–"
      } | ${pages.length ? f1(median(arr("tokensPerSecond"))) : "–"} |`,
    );
  }
}

// Cold start
const cold = reps(join(RESULTS, "stock", "cold")).map((r) => read(join(r, "ready.json"))).filter(Boolean);
if (cold.length) {
  const ms = cold.map((c) => c.coldStartMs as number);
  summary.cold = { runs: { coldStartMs: ms, perfNowAtReadyMs: cold.map((c) => c.perfNow) } };
  md.push(`\n### cold start (spawn → first transcript render + 2 frames, IPC-reported)\n`);
  md.push(`runs (ms): ${ms.map(f1).join(", ")} — median ${f1(median(ms))}, min ${f1(Math.min(...ms))}, max ${f1(Math.max(...ms))}`);
}
const idle = summary.stock?.idle?.memory as Array<{ totalFootprintMiB: number; totalRssMiB: number; processes: Array<{ name: string; footprintBytes: number }> }> | undefined;
if (idle?.length) {
  md.push(`\n### idle memory (stock, 4 s after warm-up, no streaming)\n`);
  for (const m of idle) {
    md.push(`total footprint ${f1(m.totalFootprintMiB)} MiB, total RSS ${f1(m.totalRssMiB)} MiB`);
    for (const p of m.processes) md.push(`- ${p.name}: ${f1(p.footprintBytes / 2 ** 20)} MiB footprint`);
  }
}

writeFileSync(join(RESULTS, "summary.json"), JSON.stringify(summary, null, 2));
writeFileSync(join(RESULTS, "summary.md"), md.join("\n") + "\n");
console.log(md.join("\n"));
