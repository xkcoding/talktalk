# Lessons

Format: **Rule** / **Why** / **Evidence** / **Seen**.
Promotion: a lesson seen 3 times is promoted — first into an automated check, otherwise into a governance file. Promotion is the user's decision.
Agents MAY append to **Candidates** only.

## Promoted

_None yet._

## Candidates

- **Rule:** Before sending synthetic keystrokes, confirm the target window is frontmost and focused.
  **Why:** Keystrokes go to whichever app and window holds focus.
  **Evidence:** 2026-12-09, exploring the Mowen app: text landed in Chrome and in another input field.
  **Seen:** 2
- **Rule:** When registering a model, always set its context length.
  **Why:** A missing value falls back to a tiny default budget; group chats then fail.
  **Evidence:** 2026-12-09, MiniMax-M4 failed in a Mowen group chat.
  **Seen:** 1
- **Rule:** Confirm the openspec version before running it (2.3.0, 1.12.0, and 1.3.0 coexist on this machine).
  **Why:** A different shell PATH may pick an old version.
  **Evidence:** 2026-12-09, agent-spec research.
  **Seen:** 1
