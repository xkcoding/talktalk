## MODIFIED Requirements

### Requirement: Approval states and transitions
Entity `approval` SHALL have states `pending`, `sending`, `allowed_once`, `allowed_for_task`, `denied`, `expired`, `superseded`, `delivery_failed` with the transitions and reasons below; `allowed_once`, `allowed_for_task`, `denied`, `expired` and `superseded` are terminal.

#### Scenario: Allowed approval transitions and reasons
- **WHEN** the approval table is listed
- **THEN** `pending` → `sending`, `expired`, `superseded`; `sending` → `allowed_once`, `allowed_for_task`, `denied`, `delivery_failed`, `superseded`; `delivery_failed` → `sending`, `allowed_once`, `allowed_for_task`, `denied`, `superseded`; reasons are `expired`: `timeout`, `superseded`: `newer`, `task_ended`, `cleared`, `delivery_failed`: `agent_disconnected`

#### Scenario: Superseded while sending
- **WHEN** the agent clears its request, or the owner cancels the task, after the owner answered but before the answer was marked `in_flight`
- **THEN** the only allowed move is `sending → superseded` with reason `cleared` or `task_ended` respectively (G-10 reason, G-13 transition)

#### Scenario: Late approval evidence
- **WHEN** the ordered journal resolves a request after delivery was reported failed
- **THEN** matching prior write evidence SHALL settle the original decision directly, and a clear without a write SHALL supersede the approval. Only an owner resend can return it to sending.

### Requirement: Question states and transitions
Entity `question` (G-18, approved by the owner 2026-12-10) SHALL carry the display state of an agent's informational question to the owner (a Codex `item/tool/requestUserInput` request or a `tt ask` call). It SHALL have states `pending`, `sending`, `answered`, `superseded`, `delivery_failed`; `answered` and `superseded` are terminal. The attention item of kind `question` remains the needs-you and dedupe carrier; the `question` entity is its display state.

#### Scenario: Allowed question transitions and reasons
- **WHEN** the question table is listed
- **THEN** `pending` → `sending`, `superseded`; `sending` → `answered`, `delivery_failed`, `superseded`; `delivery_failed` → `sending`, `answered`, `superseded`; reasons are `superseded`: `task_ended`, `cleared`, `delivery_failed`: `agent_disconnected`; notify is `always` for `pending` and `delivery_failed` and `never` otherwise

#### Scenario: Asker withdraws the question
- **WHEN** Codex clears a pending `requestUserInput` request (turn ended or interrupted) before the owner's answer is marked `in_flight`
- **THEN** the question moves to `superseded` with reason `cleared` and no answer is sent

#### Scenario: tt ask timeout keeps the question
- **WHEN** a `tt ask` call reaches its timeout before the owner answers
- **THEN** the call gets error `timeout`, the question stays `pending`, and a later answer is stored for the next identical `tt ask` of the same attempt (capability `decision-relay`)

#### Scenario: Question resend
- **WHEN** the owner sends `question.resend` for a question in `delivery_failed`
- **THEN** the allowed move is `delivery_failed → sending`; for a question in any other state the result is `invalid_transition`

#### Scenario: Late question evidence
- **WHEN** the last outstanding route resolves after delivery was reported failed
- **THEN** the ordered journal SHALL settle the question as answered or superseded without enqueuing a resend.
