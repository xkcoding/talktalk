// bun src/gen-profile.ts [--no-guard] [--no-cfg-ro] [--no-secsrv] [--no-exec-guard] [--no-home-guard] [--lane L1|L2]  -> writes /private/tmp/tts4/profiles/<lane>[-variant].sb
import { writeFileSync } from "node:fs";
import { COMMON_DIR, L1, L2, ROOT, codexBin } from "./env.ts";
import { laneProfile } from "./profile.ts";

export function writeProfile(opts: { lane?: "L1" | "L2"; guard?: boolean; cfgRo?: boolean; secsrv?: boolean; suffix?: string; execGuard?: boolean; homeGuard?: boolean } = {}) {
  const lane = opts.lane === "L2" ? L2 : L1;
  const other = lane === L1 ? [L2] : [L1];
  const text = laneProfile({
    lane,
    otherLanes: other,
    commonDir: COMMON_DIR,
    codexBin: codexBin(),
    credentialGuard: opts.guard ?? true,
    codexConfigReadOnly: opts.cfgRo ?? true,
    securityServer: opts.secsrv ?? true,
    codexExecGuard: opts.execGuard ?? true,
    codexHomeGuard: opts.homeGuard ?? true,
  });
  const path = `${ROOT}/profiles/${lane.id}${opts.suffix ?? ""}.sb`;
  writeFileSync(path, text);
  return path;
}

if (import.meta.main) {
  const a = process.argv.slice(2);
  const laneArg = a.includes("--lane") ? (a[a.indexOf("--lane") + 1] as "L1" | "L2") : "L1";
  const suffix = a.includes("--suffix") ? a[a.indexOf("--suffix") + 1] : "";
  console.log(
    writeProfile({ lane: laneArg, guard: !a.includes("--no-guard"), cfgRo: !a.includes("--no-cfg-ro"), secsrv: !a.includes("--no-secsrv"), execGuard: !a.includes("--no-exec-guard"), homeGuard: !a.includes("--no-home-guard"), suffix }),
  );
}
