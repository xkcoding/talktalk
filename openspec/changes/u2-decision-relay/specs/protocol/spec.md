## MODIFIED Requirements

### Requirement: Approval states and transitions
Entity `approval` SHALL have states `pending`, `sending`, `allowed_once`, `allowed_for_task`, `denied`, `expired`, `superseded`, `delivery_failed` with the transitions and reasons below; `allowed_once`, `allowed_for_task`, `denied`, `expired` and `superseded` are terminal.

The owner approved the `delivery_failed` transitions in `7407239c` on 2026-12-13 in chat with the lead (D4). Only the owner may resend on a live, open request.

#### Scenario: Allowed approval transitions and reasons
- **WHEN** the approval table is listed
- **THEN** `pending` → `sending`, `expired`, `superseded`; `sending` → `allowed_once`, `allowed_for_task`, `denied`, `delivery_failed`, `superseded`; `delivery_failed` → `sending`, `allowed_once`, `allowed_for_task`, `denied`, `superseded`; reasons are `expired`: `timeout`, `superseded`: `newer`, `task_ended`, `cleared`, `delivery_failed`: `agent_disconnected`

#### Scenario: Superseded while sending
- **WHEN** the agent clears its request, or the owner cancels the task, after the owner answered but before the answer was marked `in_flight`
- **THEN** the only allowed move is `sending → superseded` with reason `cleared` or `task_ended` respectively (G-10 reason, G-13 transition)

#### Scenario: Late approval evidence
- **WHEN** an approval is in `delivery_failed` and the journal shows the matching outbound write before `request.resolved` or the corresponding `item.completed`
- **THEN** core SHALL record `allowed_once`, `allowed_for_task` or `denied` only for the decision the journal proves the agent received, even if a newer reply was queued, and SHALL NOT resend

#### Scenario: Late approval clear
- **WHEN** the journal shows `request.resolved` for an approval in `delivery_failed` without a preceding matching write
- **THEN** core moves the approval to `superseded(cleared)` without recording delivery or resending

### Requirement: Question states and transitions
Entity `question` (G-18, owner approval 2026-12-10) SHALL track display states for Codex `item/tool/requestUserInput` and `tt ask`: `pending`, `sending`, `answered`, `superseded`, `delivery_failed`. Both `answered` and `superseded` are terminal. The attention item retains queue and deduplication identity.

The owner approved the `delivery_failed` transitions in `7407239c` on 2026-12-13 in chat with the lead (D4). Only the owner may resend on a live, open request.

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
- **WHEN** a question is in `delivery_failed` and the journal shows the matching outbound write before acknowledgement of the last outstanding route
- **THEN** core SHALL move the question to `answered` only when the ordered journal proves the agent received our write and SHALL NOT enqueue a resend

#### Scenario: Late question clear
- **WHEN** the journal shows the last outstanding route of a question in `delivery_failed` was cleared without a preceding matching write
- **THEN** core moves the question to `superseded(cleared)` without recording delivery or resending
