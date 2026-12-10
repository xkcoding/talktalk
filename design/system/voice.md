# 躬行 — voice and copy

UI language: Simplified Chinese only (vision D-016). No i18n layer in v1; strings live next to the
components that show them, so a later i18n pass can extract them mechanically.

## 1. Tone

- Quiet, plain, specific. Say what happened or what is needed, in as few words as the screen allows (P9).
- No exclamation marks, no emoji, no "AI 助手" voice, no apologies for normal states.
- Name things by what the owner controls: Bot 名、任务、审批、来源. Never expose internal terms
  (lane, outbox, generation, receipt) in UI copy.
- Numbers, times and code stay as data: `14:02`, `3 个提交`, `bun test`. Chinese punctuation around them.

### Mixed Chinese and Latin (typography.md §6)

- Half-width space between Chinese and Latin letters or digits in authored strings: `3 个提交`, `给 Codex 的备注`.
  (Message prose also gets `text-autospace`; authored UI strings must not rely on it.)
- Number and unit are spaced (`10 GB`, `2.1 KB`, `0.8 秒`); no space before `%` or `°` (`80%`, `30°`).
- No space next to full-width punctuation: `完成，3 项`, not `完成， 3 项`.
- Full-width Chinese punctuation in Chinese sentences (`，。：；？（）`); half-width only inside code, paths and Latin runs.
- Official casing for names: GitHub, macOS, OpenSpec, PR, U4.
- No leading `：` or `（` in labels; show key and value with layout (two columns, muted key), not punctuation.
- Quotation marks `“”` (nested `‘’`), per GB/T 15834; never straight `"` or corner brackets in UI copy.
- No space between two Chinese words: `躬行核心`, not `躬行 核心`.

## 2. Empty states: one line of classical poetry

Every independent module's empty state shows **one line (a couplet) of classical Chinese poetry or
prose**, its attribution, and at most one primary action. No explanatory sentence beyond that; the
action label says what to do.

- One fixed line per module (not random): the line becomes part of the module's identity.
- The line must echo the module's job; a line that only sounds nice does not qualify.
- Quote exactly; attribution as `作者《篇名》`. Verify against an authoritative text before shipping.
- **Hint level, never content.** Poems and the slogan sit at placeholder tone (`--muted`), Song face 18/1.6, attribution `caption` muted, slightly above optical centre; they must never compete with the screen's action (e.g. the composer). No emphasis animation beyond a short fade; reduced motion shows it statically.
- The slogan 「书上得来，聊中想透，事上躬行」 follows the same rule wherever it appears (first launch, About).

### Draft mapping (final per module when its design artifact is approved)

| Module (vision scope) | Line | Source |
|---|---|---|
| First launch / brand | 纸上得来终觉浅，绝知此事要躬行。 | 陆游《冬夜读书示子聿》 |
| Bots list, no Bot yet | 独学而无友，则孤陋而寡闻。 | 《礼记·学记》 |
| 1:1 conversation, no messages | 闻道有先后，术业有专攻。 | 韩愈《师说》 |
| Group discussion, no messages (U3) | 奇文共欣赏，疑义相与析。 | 陶渊明《移居二首·其一》 |
| Second opinions, none requested (U4) | 横看成岭侧成峰，远近高低各不同。 | 苏轼《题西林壁》 |
| Tasks / dispatch, nothing running (U1) | 行到水穷处，坐看云起时。 | 王维《终南别业》 |
| Verification / accepted results, none yet (U1) | 千淘万漉虽辛苦，吹尽狂沙始到金。 | 刘禹锡《浪淘沙九首·其八》 |
| Approvals inbox, nothing pending (U2) | 闲坐小窗读周易，不知春去几多时。 | 叶采《暮春即事》 |
| Information sources, none added (U5) | 问渠那得清如许？为有源头活水来。 | 朱熹《观书有感二首·其一》 |
| Scheduled jobs, none (U5) | 及时当勉励，岁月不待人。 | 陶渊明《杂诗十二首·其一》 |
| Notes / memory, empty | 旧书不厌百回读，熟读深思子自知。 | 苏轼《送安惇秀才失解西归》 |
| Search, no results | 山重水复疑无路，柳暗花明又一村。 | 陆游《游山西村》 |
