# Outcome unknown — spec (D1, Slice 1)

Serves vision P5 (an unknown outcome is shown as unknown and never resolved by guessing or automatic retry), U1, P2, P9. Architecture: overview §2.6.1 (lane host lost), §2.8.2 step 4 (`verify_unclear`), §2.8.4 (`archive_unconfirmed`, no cleanup until resolved), §6 rows "Lane host or agent lost while a once effect was in flight" and "Archive could not be confirmed", DP-12, §12.1 Q8 (a probe never re-arms an effect), Q9. Registry: `task.outcome_unknown` — 「结果未知」, reason `lost_contact` 「与编码代理失去联系，无法确认是否已执行」; actions 查看记录 · 标记结果 · 重新派发, never automatic (states.md §6.2).

Prototype: `prototypes/heroui/unknown.html?state=<name>`. Content: `content.json` (two variants). Structure: `src/d1/unknown.tsx`. Baselines: `baseline/<state>-<scheme>.png`. Shared rules: `../lanes-board/spec.md` § Shared.

## Anatomy

0. Frame; back `任务` · change id · task state `label` (结果未知, elapsed).
1. Meta: repo · agent · branch · attempt.
2. Lead: `StatusIndicator row` — glyph · 结果未知 · reason.
3. **已确认** — what the core knows for certain, as timed facts (dispatch, the request, the owner's decision, the loss of contact / the failed probe).
4. **无法确认** — exactly what cannot be known, each with its consequence (`gh issue comment 37 是否已经执行：issue #37 上可能已有这条评论`).
5. **证据** — worktree diff (files, `+n −m`) · the last journal records (mono, raw: they are data, like code) · 可以自己核对 (a link to the place where the owner can check the external fact: the GitHub issue, or the worktree).
6. Action bar: 「躬行不会自动重试，也不会自动判断结果。」 · `查看记录` · `标记结果` · `重新派发` — all neutral (tertiary): none is "the right move", so no accent (open question 1).

## States

| `?state=` | What the owner sees |
|---|---|
| `unknown` (default) | `lost_contact` variant (keychain-ffi): Codex exited after the owner allowed `gh issue comment 37`; no result arrived |
| `mark` | The bar becomes the mark panel: 你确认的结果 · radio `已完成` / `失败` (registry words via `labelOf`) · note field (placeholder 「例如：#37 上已经有这条评论」) · 取消 · 标记 (primary) |
| `redispatch` | Alert: 「重新派发 keychain-ffi？」 「上一次的 gh issue comment 37 可能已经执行。重新派发会从 7d03b18 新建第 2 次尝试，Codex 可能再次请求同一条命令，那时仍会先问你。第 1 次尝试的工作区保留。」 · 取消 (default, leading) · 重新派发 |
| `archive` | `archive_unconfirmed` variant (credentials-keychain, G-9): accepted, `openspec archive` ran, the probe found a file missing; finalize stopped — nothing pushed, no PR, no cleanup; 可以自己核对 = open the worktree |
| `marked` | After marking 失败: title state 失败; receipt 「你在 14:44 标记 失败」 + note 「#37 上没有这条评论；工作区保留，可以重试或放弃。」; facts and evidence stay readable; no action bar (retry and discard live on the lanes board / review `failed`) |

Not applicable: **first-use / empty / no-results** (exists only for one task in this state) · **loading** (snapshot; < 1 s) · **streaming** · **partial** (journal unreadable → 「最后的记录读不到」 in the evidence card; specified) · **stale / offline** (banner + actions inactive as in review `stale`) · **error** (lanes-board error block) · **permission-denied** (none). The screen *is* the `unknown` data state.

## Entities and placements

| Element | StatusKeys | Placement | `where` |
|---|---|---|---|
| Title, lead | `task.outcome_unknown` + reason `lost_contact` / `archive_unconfirmed` (G-9) | `label`, `row` | H, W |
| Marked receipt | `task.failed` (or `task.done`) | `label` | H |

The registry allows `outcome_unknown → done | failed | queued` only (owner actions): 标记结果 → done/failed; 重新派发 → queued (new generation).

## Interaction states

| Control | hover | focus-visible | pressed | selected | disabled / inactive | busy |
|---|---|---|---|---|---|---|
| 查看记录 · 标记结果 · 重新派发 | yes | ink ring | .97 → 1 | — | inactive offline | — |
| Radio 已完成 / 失败 | yes | ring | — | HeroUI radio (default 失败: the conservative choice; question 2) | — | — |
| 标记 | yes | ring | .97 → 1 | — | — | label + spinner |
| 在 GitHub 上打开 | yes | ring | .97 → 1 | — | — | — |

## Feedback per event

| Event | Channel | Notification | Copy |
|---|---|---|---|
| Task enters `outcome_unknown` | row in 等你处理 + badge | yes (`notify: true`) | 结果未知 + reason |
| Owner marks | inline receipt | no | 你在 hh:mm 标记 + word |
| Owner re-dispatches | lanes board: new attempt row `排队中` | no | — |

## Destructive actions

| Action | Reversible? | Pattern |
|---|---|---|
| 重新派发 | no: may repeat an external effect | alert (drawn): restates the object and the risk; verb button; Cancel default and leading. Uses `danger` style per states.md (question 3) |
| 标记结果 | an owner record; reversible only by another decision | two-step panel (choose + 标记), no alert |

## Waits

None of its own; the elapsed time since contact was lost shows in the title after 60 s.

## Formats and overflow

Fact times `14:02`; record lines `14:20:31` (journal precision); paths middle-truncate in the diff; record lines scroll horizontally (`pre`), never wrap.

## Motion

| Change | Motion | Reduced |
|---|---|---|
| Bar → mark panel | clip reveal from the bottom `--spring-default` | crossfade |
| Marked | lead row crossfades into the receipt; glyph `circle-question-mark` → `circle-x` / `circle-check` (morph ≤ 400 ms) | jump |
| Alert | HeroUI CSS enter | fade |

## Copy

No poem. Record lines stay in the journal's own words (data, not UI copy). Section titles 已确认 · 无法确认 · 证据 · 工作区改动 · 最后的记录 · 可以自己核对.

## Accessibility

The unknown list items are text with a decorative `?`; the radio group is labelled 你确认的结果; the alert focuses Cancel; the receipt is a `status` region.

## Open questions for the owner

1. All three actions neutral (no accent), since none is the default — agree?
2. Default selection in 标记结果: 失败 (conservative) or none?
3. 重新派发 alert button in danger style (states.md rule) or neutral, since the agent will ask again before repeating an external command?
4. Q9 (overview): after lost contact, run verification automatically and attach its evidence here, while keeping the state unknown?

## Evidence

See `../lanes-board/spec.md` § Evidence.
