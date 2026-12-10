# Settings — spec (D1, Slice 1): coding agents, repo templates, credentials

Serves vision D-004 (local coding agents; Codex first, OD2), P3 (mandates from owner templates), P6, security S1 (credentials only in the Keychain, never shown), §1 pain (48 pasted credential blocks). Architecture: overview §2.5 (driver / instance; readiness gate G-5), §2.7 (Mandate template: scope, network, secrets, budget), §2.8.2 step 3 + §12.1 Q19 (default checks detected and confirmed once), §2.12 + Q18 (credentials: forward injection listed on the dispatch card, confirmed once per template), DP-22 (untested CLI version needs owner opt-in), OD7 (Codex lanes keep the login, not hooks/MCP).

Prototype: `prototypes/heroui/settings.html?state=<name>`. Content: `content.json`. Structure: `src/d1/settings.tsx`. Baselines: `baseline/<state>-<scheme>.png`. Shared rules: `../lanes-board/spec.md` § Shared.

## Anatomy

0. Frame; sidebar 设置 selected; title 设置.
1. Tabs (secondary, underline, start-aligned): **编码代理** · **仓库模板** · **凭据**.
2. **编码代理** — one card per supported driver; Slice 1 lists Codex only: avatar `Cx` · Codex · tag 默认 · state (`agent.*`, G-5) · key/values 版本 · 已验证版本 · 路径 · 登录 (as Codex reports it; talktalk never reads `~/.codex`) · 隔离 (per-task macOS sandbox; no inherited hooks/MCP; login kept). Note: 「Claude Code、agy、omp 在后续版本接入。」
3. **仓库模板** — note (what a template is; default checks confirmed once) · `添加仓库`. Per repo card: name · path · `12月8日确认` · `修改`; key/values 默认检查 (command + where detected) · 准备命令 · 工作区位置 · 自动修复上限 (≤ 2, can only be lowered) · 网络 · 注入的凭据 (`NPM_TOKEN ← npm · xkcoding` + `RiskChip` 凭据, and 「每张派发卡片都会列出注入的凭据，可以随时移除。」). An unconfirmed repo shows the detected checks as checkboxes (a check with external effects is unticked and explained: it becomes a manual check, never runs automatically) and `确认默认检查` (primary).
4. **凭据** — note 「凭据的值只存放在 macOS 钥匙串里，躬行不显示、不记录，也不写进工作区。」 · `添加凭据`. Rows: name · service (mono) · used by (template · env name) · 值不显示 · state (`credential.*`) + last check time · `重新输入` (`输入值` when not set) · `删除`.

## First-use line per module (scope addition)

| Module | First-use | Decision |
|---|---|---|
| 编码代理 | **No poem.** | The list is never empty: it shows every supported driver (Slice 1: Codex). A driver whose CLI is missing is the `agent.not_installed` state with `重新检测` and 安装说明 — an actionable state, not an empty module. Drawn: `agent-not-installed`. |
| 仓库模板 | 「工欲善其事，必先利其器。」 《论语·卫灵公》 + `添加仓库` | Echoes the module's job: set up the tool (the template) before the work. Proposed addition to voice.md §2 (owner to confirm). Drawn: `templates-empty`. |
| 凭据 | 「君子藏器于身，待时而动。」 《周易·系辞下》 + `添加凭据` | Echoes keeping the instrument stored until the moment it is needed (Keychain, injected only at lane start). Quoted from 《易·系辞下》 "君子藏器于身，待时而动，何不利之有？"; proposed addition to voice.md §2. Drawn: `credentials-empty`. |

## States

| `?state=` | What the owner sees |
|---|---|
| `agents` (default) | Codex · 就绪 (`agent.ready`) with all key/values |
| `agent-untested` | Codex · 版本未验证: version `codex-cli 0.99.1`; inline block 「检测到 0.99.1，已验证到 0.98.x。新版本的协议可能有变化，审批和结果回写可能不完整。」 · `仍然使用 0.99.1` (owner opt-in, DP-22) · 「选择后，派发卡片上会标出这个版本。」 |
| `agent-not-installed` | Codex · 未安装: 「没有在 PATH 中找到 codex。安装后回到这里重新检测。」 · `重新检测` · `安装说明`; only 已验证版本 and 隔离 rows (version/path/login unknown) |
| `templates` | talktalk (confirmed) + notes-site (unconfirmed, first dispatch pending) with `确认默认检查` as the view's one accent |
| `templates-empty` | poem + `添加仓库` |
| `credentials` | four rows: 可用 · 已失效 · 未设置 · 检查中 |
| `credentials-denied` | every row `credential.keychain_denied`; inline permission block 「钥匙串拒绝了躬行核心的访问，凭据无法检查，也无法注入任务。」 「在“钥匙串访问”中允许“躬行核心”读取这些项目，然后回到这里。」 · `打开钥匙串访问`; row actions and 添加 disabled |
| `credential-enter` | sheet 「重新输入“Sentry · 上传令牌”」: secure field (empty, `type=password`, no autocomplete) · 「保存到钥匙串后只显示状态，不再显示这个值。」 · 取消 · 保存到钥匙串 |
| `credential-remove` | alert 「删除凭据“npm · xkcoding”？」 「钥匙串里的值会被删除；talktalk 模板之后的派发不再注入 NPM_TOKEN。这一步不能撤销。」 · 取消 (default, leading, focused) · 删除 (danger) |
| `credentials-empty` | poem + `添加凭据` |

Not applicable: **no-results** (no search) · **loading** (local reads < 1 s; `credential.checking` / agent detection are per-row active states) · **streaming** · **partial** (one row's check failing is that row's state) · **stale / offline** (settings are read from the core: banner + actions inactive as elsewhere; not repeated) · **error** (lanes-board error block) · **unknown** (none). **Permission-denied** is `credentials-denied` (Keychain).

## Entities and placements

| Element | StatusKeys | Placement | `where` |
|---|---|---|---|
| Agent card | `agent.ready/not_installed/not_logged_in/untested` (G-5) | `label` | W |
| Credential rows | `credential.valid/invalid/not_set/checking/keychain_denied` | `label` | W |
| Injected credential | `risks.credential` | `RiskChip` | — |

`credential.keychain_denied` has `where: ["W"]`, while states.md §2.12 / overview §6 say "banner". The prototype draws it in rows plus an inline permission-denied block (not a banner) — open question 3.

`agent.not_logged_in` (未登录) is specified, not drawn: 「Codex 报告未登录。请在终端运行 codex login，躬行不读取它的登录信息。」 in the same inline block as `agent-untested`.

## Interaction states

| Control | hover | focus-visible | pressed | selected | disabled / inactive | busy |
|---|---|---|---|---|---|---|
| Tabs | yes | ink ring | — | underline indicator + 500 weight | — | — |
| 重新输入 / 输入值 / 删除 | yes | ring | .97 → 1 | — | disabled when the Keychain is denied (prerequisite visible in the block above) | — |
| Detected-check checkboxes | yes | ring | — | ink fill (not coral) | — | — |
| 确认默认检查 | yes | ring | .97 → 1 | — | — | label + spinner |
| Secure field | — | ring | — | — | — | — |
| 保存到钥匙串 | yes | ring | .97 → 1 | — | until a value exists | label + spinner (Keychain write, then `checking`) |

## Feedback per event

| Event | Channel | Notification | Copy |
|---|---|---|---|
| Credential becomes invalid | row state + a needs-you item | yes (`credential.invalid` notifies) | 已失效 |
| Keychain denied | inline block (see question 3) | no | — |
| Value saved | row → 检查中 → 可用 / 已失效 | no | — |
| Default checks confirmed | the card switches to the confirmed layout with the date | no | 12月10日确认 |
| New CLI version detected | agent state `untested`, shown at dispatch too | no | — |

## Destructive actions

| Action | Reversible? | Pattern |
|---|---|---|
| 删除 credential | no (Keychain item deleted) | alert, drawn (`credential-remove`) |
| Remove an injected credential from a template | yes | undo snackbar (8 s, ⌘Z) — the only toast type allowed; not drawn |
| Remove a repo template | yes (re-add) unless tasks are live; blocked while a lane runs | undo snackbar; not drawn |

## Waits

Credential check: `credential.checking` spinner < 60 s, then elapsed; agent detection on `重新检测`: button spinner, < 1 s usually.

## Formats and overflow

Paths mono, truncate at the start of the directory part (middle) on narrow widths; dates `12月8日`; times `14:02 检查`. A credential value is never rendered, logged, or placed in `aria-*`.

## Motion

| Change | Motion | Reduced |
|---|---|---|
| Tab switch | HeroUI indicator slide (CSS); panel crossfade `--motion-fast` | indicator jumps; crossfade |
| Row state change | registry motions (checking → valid morph ≤ 400 ms) | jump |
| Sheet / alert | HeroUI CSS enter/exit | fade |
| Unconfirmed → confirmed card | crossfade + height via FLIP/clip `--spring-default` | crossfade |

## Copy

Poems above (proposals). Tab names, notes and dialog copy in `content.json`. `凭据` is also a risk word; it appears here as the module name (JSON copy, not a state).

## Accessibility

Secure field labelled 新的值, `autocomplete=off`; the sheet traps focus and returns it to the row. Checkbox labels are the command text. The Keychain block is `role=alert`. Every row's state is text.

## Open questions for the owner

1. Agents module: confirm "no poem" (the list always shows the supported drivers).
2. Approve the two new module lines (仓库模板 · 工欲善其事, 凭据 · 君子藏器于身) for voice.md §2.
3. Keychain denied: banner (states.md text) or inline block (registry `where: W`, drawn here)? One of the two documents should change.
4. Should `仍然使用 0.99.1` require re-confirmation per dispatch, or once per version (drawn: once, flagged on the dispatch card)?
5. Should templates show the full network allowlist and read paths, or only a summary with "展开"?

## Evidence

See `../lanes-board/spec.md` § Evidence.
