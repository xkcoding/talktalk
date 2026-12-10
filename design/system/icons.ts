// Generated from icons.json and the status.json glyphs by `bun run icons:build`. Do not edit.
// NODES: Lucide IconNodes from lucide@1.89.0 (ISC, see vendor/lucide-LICENSE), 24-unit grid. One table for
// UI icons (<Icon>) and status glyphs (StatusIndicator); morphicons draws and morphs them.

export type IconNode = ReadonlyArray<readonly [string, Readonly<Record<string, string>>]>;
/** UI icons (icons.json): what <Icon name> accepts. */
export type IconName =
  | "arrow-left"
  | "arrow-up"
  | "bot"
  | "check"
  | "chevron-down"
  | "chevron-left"
  | "chevron-right"
  | "chevron-up"
  | "copy"
  | "external-link"
  | "file-clock"
  | "file-pen-line"
  | "file-text"
  | "files"
  | "flask-conical"
  | "git-branch"
  | "git-merge"
  | "git-pull-request"
  | "globe"
  | "inbox"
  | "keyboard"
  | "list-checks"
  | "list-todo"
  | "log-in"
  | "message-circle-question-mark"
  | "moon"
  | "package-x"
  | "paperclip"
  | "plus"
  | "reply"
  | "rotate-ccw"
  | "settings"
  | "shield"
  | "square"
  | "sun"
  | "terminal"
  | "undo-2"
  | "x";
/** Every glyph in NODES: UI icons ∪ status glyphs. */
export type NodeName =
  | "arrow-left"
  | "arrow-up"
  | "arrow-up-right"
  | "bot"
  | "calendar-clock"
  | "check"
  | "chevron-down"
  | "chevron-left"
  | "chevron-right"
  | "chevron-up"
  | "circle-check"
  | "circle-dashed"
  | "circle-pause"
  | "circle-question-mark"
  | "circle-slash"
  | "circle-x"
  | "clock"
  | "clock-exclamation-point"
  | "cloud-off"
  | "copy"
  | "external-link"
  | "file-clock"
  | "file-pen-line"
  | "file-question-mark"
  | "file-text"
  | "files"
  | "flask-conical"
  | "git-branch"
  | "git-merge"
  | "git-pull-request"
  | "globe"
  | "hand"
  | "inbox"
  | "key-round"
  | "keyboard"
  | "list-checks"
  | "list-todo"
  | "loader-circle"
  | "lock"
  | "log-in"
  | "message-circle-question-mark"
  | "moon"
  | "octagon-pause"
  | "package-x"
  | "paperclip"
  | "plus"
  | "replace"
  | "reply"
  | "rotate-ccw"
  | "scan-eye"
  | "settings"
  | "shield"
  | "shield-check"
  | "shield-cog"
  | "square"
  | "square-dashed"
  | "sun"
  | "terminal"
  | "trash"
  | "triangle-exclamation-point"
  | "undo-2"
  | "unplug"
  | "x";
export type IconSize = 14 | 16 | 20;
export type IconMorph = { a: IconName; b: IconName; direction: "<->" | "->"; use: string; revertMs?: number };

export const LUCIDE_VERSION = "1.89.0";
export const ICON_SIZES = [14,16,20] as const satisfies readonly IconSize[];
/** Rendered stroke in CSS px per size token: strokeWidth (24 grid) = px × 24 / size. */
export const STROKE_PX = {"14":1.25,"16":1.5,"20":1.75} as const satisfies Record<IconSize, number>;

/** UI icon → where it is used. */
export const ICONS = {
  "arrow-left": "任务详情：返回任务列表（D1）",
  "arrow-up": "输入框：发送",
  "bot": "过程步骤：委托其他 Bot",
  "check": "已复制；下拉菜单选中项",
  "chevron-down": "下拉菜单触发；折叠区收起时",
  "chevron-left": "配色面板：上一套",
  "chevron-right": "配色面板：下一套",
  "chevron-up": "折叠区展开时（审批详情、过程、过程步骤）",
  "copy": "复制代码、复制回复",
  "external-link": "在 GitHub 上打开（D1）",
  "file-clock": "结果未知：查看记录（D1）",
  "file-pen-line": "过程步骤：编辑文件",
  "file-text": "输入框：附件条",
  "files": "过程步骤：读取文件",
  "flask-conical": "提议状态 agent.untested 的图形（G-5；同上）",
  "git-branch": "任务：分支（D1）",
  "git-merge": "提议状态 task.awaiting_merge 的图形（G-8；C0 写入 status.json 前由 prototypes/heroui/src/status/proposed.ts 引用）",
  "git-pull-request": "任务：拉取请求 PR（D1）",
  "globe": "过程步骤：搜索网页",
  "inbox": "侧栏「等你处理」（D1）",
  "keyboard": "等你处理：键盘操作提示（D1）",
  "list-checks": "过程步骤：核对任务",
  "list-todo": "侧栏「任务」（D1）",
  "log-in": "提议状态 agent.not_logged_in 的图形（G-5；同上）",
  "message-circle-question-mark": "提议状态 question.pending 的图形（G-14；同上）",
  "moon": "切换到深色",
  "package-x": "提议状态 agent.not_installed 的图形（G-5；同上）",
  "paperclip": "输入框：添加附件",
  "plus": "侧栏「新对话」",
  "reply": "回复操作：追问",
  "rotate-ccw": "回复操作：重试",
  "settings": "侧栏「设置」（D1）",
  "shield": "输入框：权限模式",
  "square": "输入框：停止生成",
  "sun": "切换到浅色",
  "terminal": "过程步骤：运行命令",
  "undo-2": "验收：退回修改（D1）",
  "x": "输入框：移除附件",
} as const satisfies Record<IconName, string>;

/** Declared morph pairs: "<->" morphs both ways, "->" only a → b (b → a swaps). Any other change swaps. */
export const MORPHS = [
  {"a":"arrow-up","b":"square","direction":"<->","use":"输入框发送 ↔ 停止（生成开始 / 停止或结束）"},
  {"a":"copy","b":"check","direction":"->","use":"复制 → 已复制；1.5 秒后直接换回（states.md §4，回退不形变）","revertMs":1500},
  {"a":"chevron-down","b":"chevron-up","direction":"<->","use":"展开 ↔ 收起：审批详情、过程、过程步骤"},
  {"a":"sun","b":"moon","direction":"<->","use":"浅色 / 深色切换"},
] as const satisfies readonly IconMorph[];

export const NODES = {
  "arrow-left": [["path",{"d":"m12 19-7-7 7-7"}],["path",{"d":"M19 12H5"}]],
  "arrow-up": [["path",{"d":"m5 12 7-7 7 7"}],["path",{"d":"M12 19V5"}]],
  "arrow-up-right": [["path",{"d":"M7 7h10v10"}],["path",{"d":"M7 17 17 7"}]],
  "bot": [["path",{"d":"M12 8V4H8"}],["rect",{"width":"16","height":"12","x":"4","y":"8","rx":"2"}],["path",{"d":"M2 14h2"}],["path",{"d":"M20 14h2"}],["path",{"d":"M15 13v2"}],["path",{"d":"M9 13v2"}]],
  "calendar-clock": [["path",{"d":"M16 2v3"}],["path",{"d":"M17 15.5v1.7l1 .625"}],["path",{"d":"M21 8.936V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h3.935"}],["path",{"d":"M3 9h9.873"}],["path",{"d":"M8 2v3"}],["circle",{"cx":"17","cy":"17","r":"5"}]],
  "check": [["path",{"d":"M20 6 9 17l-5-5"}]],
  "chevron-down": [["path",{"d":"m6 9 6 6 6-6"}]],
  "chevron-left": [["path",{"d":"m15 18-6-6 6-6"}]],
  "chevron-right": [["path",{"d":"m9 18 6-6-6-6"}]],
  "chevron-up": [["path",{"d":"m18 15-6-6-6 6"}]],
  "circle-check": [["circle",{"cx":"12","cy":"12","r":"10"}],["path",{"d":"m16 9-5.5 5.5L8 12"}]],
  "circle-dashed": [["path",{"d":"M10.1 2.182a10 10 0 0 1 3.8 0"}],["path",{"d":"M13.9 21.818a10 10 0 0 1-3.8 0"}],["path",{"d":"M17.609 3.721a10 10 0 0 1 2.69 2.7"}],["path",{"d":"M2.182 13.9a10 10 0 0 1 0-3.8"}],["path",{"d":"M20.279 17.609a10 10 0 0 1-2.7 2.69"}],["path",{"d":"M21.818 10.1a10 10 0 0 1 0 3.8"}],["path",{"d":"M3.721 6.391a10 10 0 0 1 2.7-2.69"}],["path",{"d":"M6.391 20.279a10 10 0 0 1-2.69-2.7"}]],
  "circle-pause": [["circle",{"cx":"12","cy":"12","r":"10"}],["line",{"x1":"10","x2":"10","y1":"15","y2":"9"}],["line",{"x1":"14","x2":"14","y1":"15","y2":"9"}]],
  "circle-question-mark": [["circle",{"cx":"12","cy":"12","r":"10"}],["path",{"d":"M9 9.5a3 2.5 0 0 1 6 0c0 2-2 2-3 3.5"}],["path",{"d":"M12 17h.01"}]],
  "circle-slash": [["circle",{"cx":"12","cy":"12","r":"10"}],["line",{"x1":"9","x2":"15","y1":"15","y2":"9"}]],
  "circle-x": [["circle",{"cx":"12","cy":"12","r":"10"}],["path",{"d":"m15 9-6 6"}],["path",{"d":"m9 9 6 6"}]],
  "clock": [["circle",{"cx":"12","cy":"12","r":"10"}],["path",{"d":"M12 6v6l4 2"}]],
  "clock-exclamation-point": [["path",{"d":"M12 6v6l4 2"}],["path",{"d":"M20 12v5"}],["path",{"d":"M20 21h.01"}],["path",{"d":"M21.25 8.2A10 10 0 1 0 16 21.16"}]],
  "cloud-off": [["path",{"d":"M10.94 5.274A7 7 0 0 1 15.71 10h1.79a4.5 4.5 0 0 1 4.222 6.057"}],["path",{"d":"M18.796 18.81A4.5 4.5 0 0 1 17.5 19H9A7 7 0 0 1 5.79 5.78"}],["path",{"d":"m2 2 20 20"}]],
  "copy": [["rect",{"width":"14","height":"14","x":"8","y":"8","rx":"2","ry":"2"}],["path",{"d":"M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"}]],
  "external-link": [["path",{"d":"M15 3h6v6"}],["path",{"d":"M10 14 21 3"}],["path",{"d":"M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"}]],
  "file-clock": [["path",{"d":"M14 2v5a1 1 0 0 0 1 1h5"}],["path",{"d":"M14.5 22H18a2 2 0 0 0 2-2V8a2.4 2.4 0 0 0-.706-1.706l-3.588-3.588A2.4 2.4 0 0 0 14 2H6a2 2 0 0 0-2 2v4.512"}],["path",{"d":"M7 15.5v1.7l1 .625"}],["circle",{"cx":"7","cy":"17","r":"5"}]],
  "file-pen-line": [["path",{"d":"M14.364 13.634a2 2 0 0 0-.506.854l-.837 2.87a.5.5 0 0 0 .62.62l2.87-.837a2 2 0 0 0 .854-.506l4.013-4.009a1 1 0 0 0-3.004-3.004z"}],["path",{"d":"M14.487 7.858A1 1 0 0 1 14 7V2"}],["path",{"d":"M20 19.645V20a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l2.516 2.516"}],["path",{"d":"M8 18h1"}]],
  "file-question-mark": [["path",{"d":"M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z"}],["path",{"d":"M9 9.5a3 2.5 0 0 1 6 0c0 2-2 2-3 3.5"}],["path",{"d":"M12 17h.01"}]],
  "file-text": [["path",{"d":"M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z"}],["path",{"d":"M14 2v5a1 1 0 0 0 1 1h5"}],["path",{"d":"M10 9H8"}],["path",{"d":"M16 13H8"}],["path",{"d":"M16 17H8"}]],
  "files": [["path",{"d":"M15 2h-4a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V8"}],["path",{"d":"M16.706 2.706A2.4 2.4 0 0 0 15 2v5a1 1 0 0 0 1 1h5a2.4 2.4 0 0 0-.706-1.706z"}],["path",{"d":"M5 7a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h8a2 2 0 0 0 1.732-1"}]],
  "flask-conical": [["path",{"d":"M14 2v6a2 2 0 0 0 .245.96l5.51 10.08A2 2 0 0 1 18 22H6a2 2 0 0 1-1.755-2.96l5.51-10.08A2 2 0 0 0 10 8V2"}],["path",{"d":"M6.453 15h11.094"}],["path",{"d":"M8.5 2h7"}]],
  "git-branch": [["path",{"d":"M15 6a9 9 0 0 0-9 9V3"}],["circle",{"cx":"18","cy":"6","r":"3"}],["circle",{"cx":"6","cy":"18","r":"3"}]],
  "git-merge": [["circle",{"cx":"18","cy":"18","r":"3"}],["circle",{"cx":"6","cy":"6","r":"3"}],["path",{"d":"M6 21V9a9 9 0 0 0 9 9"}]],
  "git-pull-request": [["circle",{"cx":"18","cy":"18","r":"3"}],["circle",{"cx":"6","cy":"6","r":"3"}],["path",{"d":"M13 6h3a2 2 0 0 1 2 2v7"}],["line",{"x1":"6","x2":"6","y1":"9","y2":"21"}]],
  "globe": [["circle",{"cx":"12","cy":"12","r":"10"}],["path",{"d":"M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"}],["path",{"d":"M2 12h20"}]],
  "hand": [["path",{"d":"M18 11V6a2 2 0 0 0-2-2 2 2 0 0 0-2 2"}],["path",{"d":"M14 10V4a2 2 0 0 0-2-2 2 2 0 0 0-2 2v2"}],["path",{"d":"M10 10.5V6a2 2 0 0 0-2-2 2 2 0 0 0-2 2v8"}],["path",{"d":"M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15"}]],
  "inbox": [["polyline",{"points":"22 12 16 12 14 15 10 15 8 12 2 12"}],["path",{"d":"M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11"}]],
  "key-round": [["path",{"d":"M2.586 17.414A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.172a2 2 0 0 0 1.414-.586l.814-.814a6.5 6.5 0 1 0-4-4z"}],["circle",{"cx":"16.5","cy":"7.5","r":".5","fill":"currentColor"}]],
  "keyboard": [["path",{"d":"M10 8h.01"}],["path",{"d":"M12 12h.01"}],["path",{"d":"M14 8h.01"}],["path",{"d":"M16 12h.01"}],["path",{"d":"M18 8h.01"}],["path",{"d":"M6 8h.01"}],["path",{"d":"M7 16h10"}],["path",{"d":"M8 12h.01"}],["rect",{"width":"20","height":"16","x":"2","y":"4","rx":"2"}]],
  "list-checks": [["path",{"d":"M13 5h8"}],["path",{"d":"M13 12h8"}],["path",{"d":"M13 19h8"}],["path",{"d":"m3 17 2 2 4-4"}],["path",{"d":"m3 7 2 2 4-4"}]],
  "list-todo": [["path",{"d":"M13 5h8"}],["path",{"d":"M13 12h8"}],["path",{"d":"M13 19h8"}],["path",{"d":"m3 17 2 2 4-4"}],["rect",{"x":"3","y":"4","width":"6","height":"6","rx":"1"}]],
  "loader-circle": [["path",{"d":"M21 12a9 9 0 1 1-6.219-8.56"}]],
  "lock": [["rect",{"width":"18","height":"11","x":"3","y":"11","rx":"2","ry":"2"}],["path",{"d":"M7 11V7a5 5 0 0 1 10 0v4"}]],
  "log-in": [["path",{"d":"m10 17 5-5-5-5"}],["path",{"d":"M15 12H3"}],["path",{"d":"M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"}]],
  "message-circle-question-mark": [["path",{"d":"M2.992 16.342a2 2 0 0 1 .094 1.167l-1.065 3.29a1 1 0 0 0 1.236 1.168l3.413-.998a2 2 0 0 1 1.099.092 10 10 0 1 0-4.777-4.719"}],["path",{"d":"M9 9.5a3 2.5 0 0 1 6 0c0 2-2 2-3 3.5"}],["path",{"d":"M12 17h.01"}]],
  "moon": [["path",{"d":"M20.985 12.486a9 9 0 1 1-9.473-9.472c.405-.022.617.46.402.803a6 6 0 0 0 8.268 8.268c.344-.215.825-.004.803.401"}]],
  "octagon-pause": [["path",{"d":"M10 15V9"}],["path",{"d":"M14 15V9"}],["path",{"d":"M2.586 16.726A2 2 0 0 1 2 15.312V8.688a2 2 0 0 1 .586-1.414l4.688-4.688A2 2 0 0 1 8.688 2h6.624a2 2 0 0 1 1.414.586l4.688 4.688A2 2 0 0 1 22 8.688v6.624a2 2 0 0 1-.586 1.414l-4.688 4.688a2 2 0 0 1-1.414.586H8.688a2 2 0 0 1-1.414-.586z"}]],
  "package-x": [["path",{"d":"M12 22V12"}],["path",{"d":"m16.5 14.5 5 5"}],["path",{"d":"m16.5 19.5 5-5"}],["path",{"d":"M21 10.5V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.729l7 4a2 2 0 0 0 2 .001l.13-.074"}],["path",{"d":"M3.29 7 12 12l8.71-5"}],["path",{"d":"m7.5 4.27 8.997 5.148"}]],
  "paperclip": [["path",{"d":"m16 6-8.414 8.586a2 2 0 0 0 2.829 2.829l8.414-8.586a4 4 0 1 0-5.657-5.657l-8.379 8.551a6 6 0 1 0 8.485 8.485l8.379-8.551"}]],
  "plus": [["path",{"d":"M5 12h14"}],["path",{"d":"M12 5v14"}]],
  "replace": [["path",{"d":"M14 4a1 1 0 0 1 1-1"}],["path",{"d":"M15 10a1 1 0 0 1-1-1"}],["path",{"d":"M21 4a1 1 0 0 0-1-1"}],["path",{"d":"M21 9a1 1 0 0 1-1 1"}],["path",{"d":"m3 7 3 3 3-3"}],["path",{"d":"M6 10V5a2 2 0 0 1 2-2h2"}],["rect",{"x":"3","y":"14","width":"7","height":"7","rx":"1"}]],
  "reply": [["path",{"d":"M20 18v-2a4 4 0 0 0-4-4H4"}],["path",{"d":"m9 17-5-5 5-5"}]],
  "rotate-ccw": [["path",{"d":"M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"}],["path",{"d":"M3 3v5h5"}]],
  "scan-eye": [["path",{"d":"M3 7V5a2 2 0 0 1 2-2h2"}],["path",{"d":"M17 3h2a2 2 0 0 1 2 2v2"}],["path",{"d":"M21 17v2a2 2 0 0 1-2 2h-2"}],["path",{"d":"M7 21H5a2 2 0 0 1-2-2v-2"}],["circle",{"cx":"12","cy":"12","r":"1"}],["path",{"d":"M18.944 12.33a1 1 0 0 0 0-.66 7.5 7.5 0 0 0-13.888 0 1 1 0 0 0 0 .66 7.5 7.5 0 0 0 13.888 0"}]],
  "settings": [["path",{"d":"M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915"}],["circle",{"cx":"12","cy":"12","r":"3"}]],
  "shield": [["path",{"d":"M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"}]],
  "shield-check": [["path",{"d":"M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"}],["path",{"d":"m9 12 2 2 4-4"}]],
  "shield-cog": [["path",{"d":"m10.929 14.467-.383.924"}],["path",{"d":"M10.929 8.923 10.546 8"}],["path",{"d":"M13.225 8.923 13.608 8"}],["path",{"d":"m13.607 15.391-.382-.924"}],["path",{"d":"m14.849 10.547.923-.383"}],["path",{"d":"m14.849 12.843.923.383"}],["path",{"d":"M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"}],["path",{"d":"m9.305 10.547-.923-.383"}],["path",{"d":"m9.305 12.843-.923.383"}],["circle",{"cx":"12.077","cy":"11.695","r":"3"}]],
  "square": [["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}]],
  "square-dashed": [["path",{"d":"M5 3a2 2 0 0 0-2 2"}],["path",{"d":"M19 3a2 2 0 0 1 2 2"}],["path",{"d":"M21 19a2 2 0 0 1-2 2"}],["path",{"d":"M5 21a2 2 0 0 1-2-2"}],["path",{"d":"M9 3h1"}],["path",{"d":"M9 21h1"}],["path",{"d":"M14 3h1"}],["path",{"d":"M14 21h1"}],["path",{"d":"M3 9v1"}],["path",{"d":"M21 9v1"}],["path",{"d":"M3 14v1"}],["path",{"d":"M21 14v1"}]],
  "sun": [["circle",{"cx":"12","cy":"12","r":"4"}],["path",{"d":"M12 2v2"}],["path",{"d":"M12 20v2"}],["path",{"d":"m4.93 4.93 1.41 1.41"}],["path",{"d":"m17.66 17.66 1.41 1.41"}],["path",{"d":"M2 12h2"}],["path",{"d":"M20 12h2"}],["path",{"d":"m6.34 17.66-1.41 1.41"}],["path",{"d":"m19.07 4.93-1.41 1.41"}]],
  "terminal": [["path",{"d":"M12 19h8"}],["path",{"d":"m4 17 6-6-6-6"}]],
  "trash": [["path",{"d":"M10 11v6"}],["path",{"d":"M14 11v6"}],["path",{"d":"M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"}],["path",{"d":"M3 6h18"}],["path",{"d":"M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"}]],
  "triangle-exclamation-point": [["path",{"d":"m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"}],["path",{"d":"M12 9v4"}],["path",{"d":"M12 17h.01"}]],
  "undo-2": [["path",{"d":"M9 14 4 9l5-5"}],["path",{"d":"M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5 5.5 5.5 0 0 1-5.5 5.5H11"}]],
  "unplug": [["path",{"d":"m19 5 3-3"}],["path",{"d":"m2 22 3-3"}],["path",{"d":"M6.3 20.3a2.4 2.4 0 0 0 3.4 0L12 18l-6-6-2.3 2.3a2.4 2.4 0 0 0 0 3.4Z"}],["path",{"d":"M7.5 13.5 10 11"}],["path",{"d":"M10.5 16.5 13 14"}],["path",{"d":"m12 6 6 6 2.3-2.3a2.4 2.4 0 0 0 0-3.4l-2.6-2.6a2.4 2.4 0 0 0-3.4 0Z"}]],
  "x": [["path",{"d":"M18 6 6 18"}],["path",{"d":"m6 6 12 12"}]],
} as const satisfies Record<NodeName, IconNode>;
