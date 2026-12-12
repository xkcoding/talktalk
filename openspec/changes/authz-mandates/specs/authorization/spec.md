# Spec Delta: authorization

## Purpose

Decides, with deterministic code only, whether an agent action is allowed, denied or must go to the owner, judged against an explicit mandate the owner controls, so that scope-covered work is never asked and S5-class actions are always asked.

## ADDED Requirements

### Requirement: Mandate created with its subject
Every task or run SHALL get exactly one mandate, created in the same transaction as the task or run; no effect SHALL run for a subject without a mandate. (INV-AUTHZ-003)

#### Scenario: Dispatch creates task and mandate together
- **WHEN** the owner dispatches a change and the transaction creating the task commits
- **THEN** the same transaction created the task's mandate with version 1, `grantedBy` naming the owner action, and the template id and version used

#### Scenario: Fault between task and mandate insert
- **WHEN** a fault is injected after the task row is written and before the mandate row is written
- **THEN** neither row exists after rollback

#### Scenario: Effect for a subject without a mandate
- **WHEN** an effect is requested for a task id that has no mandate
- **THEN** the effect is refused, nothing is sent, and an audit row records the refusal

### Requirement: Mandate content bounds
A mandate SHALL record subject, `grantedBy`, intent, template id and version, scope (worktree, read and write paths, exec allow and deny, network hosts and methods, tools, credential refs, external effects), budget, expiry, grants and coverage gaps. `externalEffects` SHALL be empty and `budget.maxFixRounds` SHALL be at most 2. (INV-AUTHZ-011)

#### Scenario: Template asks for three fix rounds
- **WHEN** a mandate is instantiated from a template whose `maxFixRounds` is 3
- **THEN** instantiation fails with a typed error naming the field, and no task is created

#### Scenario: Template lists an external effect
- **WHEN** a template lists `push` under external effects
- **THEN** the template is rejected on save with a typed error and the stored template is unchanged

### Requirement: Mandates are widened only by the owner
Only an owner decision SHALL widen a mandate: a grant appended from an owner approval answer, or an owner edit. Any other actor (agent, Bot, model output, `tt` call, code path) attempting to widen a mandate SHALL be rejected and audited; every change increments the mandate version. (INV-AUTHZ-003)

#### Scenario: Agent output tries to widen scope
- **WHEN** a command carrying actor `agent` asks to add a path to a mandate's write paths
- **THEN** it is rejected, the mandate version is unchanged, and an audit row names the actor

#### Scenario: Owner grant increments version
- **WHEN** an owner "Allow for task" answer appends a grant
- **THEN** the mandate version increases by one in the same transaction and the audit row names the owner and the approval id

### Requirement: Policy templates per repo and task kind
The system SHALL hold owner-defined, versioned templates per (repository, task kind) that supply mandate defaults, the prefix allowlist and credential refs. A dispatch whose (repository, kind) has no template SHALL be held for the owner to set one; no default scope is invented.

#### Scenario: No template for the repo
- **WHEN** the owner dispatches a change to a repository with no `change` template
- **THEN** no task is started and the owner is asked once to create the template

#### Scenario: Template with credential refs needs tier-3 confirmation
- **WHEN** the owner saves a template that lists a credential ref
- **THEN** the save completes only after an explicit owner confirmation recorded at tier 3, and the template version increments

### Requirement: Inferred intent needs owner confirmation
A mandate SHALL record intent `explicit` or `inferred`; a mandate with intent `inferred` SHALL authorize nothing until the owner confirms it.

#### Scenario: Inferred dispatch request
- **WHEN** a mandate is instantiated with intent `inferred`
- **THEN** every action under it routes to the owner as unconfirmed scope until an owner confirmation changes intent to `explicit`

### Requirement: Action normalization
Every agent request SHALL be normalized to an action with kind, argv, cwd, canonical paths, network destination and, for interpreters, a content digest. Command strings SHALL be parsed into argv deterministically; paths SHALL be resolved to real paths; a parse or resolution failure SHALL be a classification error.

#### Scenario: Shell string normalized to argv
- **WHEN** a request carries the command `git -C . status --short`
- **THEN** the action is kind `exec` with argv `["git","-C",".","status","--short"]` and cwd equal to the request's canonical cwd

#### Scenario: Path escape through a symlink
- **WHEN** a file-change request targets `worktree/link/x` and `link` points outside the worktree
- **THEN** the action's path is the resolved outside path and it is classified outside scope

#### Scenario: Unparsable command
- **WHEN** a command contains a construct the parser does not support (for example, an unterminated quote or command substitution)
- **THEN** normalization reports a classification error and the action goes to the owner

#### Scenario: Classification reads no file contents
- **WHEN** an agent requests `grep x .env`
- **THEN** normalization inspects only real paths and file types (lstat / stat) and reads no file content; the only content read is the digest of a bound `<runner> <file>` script, bounded in size

#### Scenario: Effective environment and PATH
- **WHEN** the command's environment holds a variable outside the allowlist (for example `GREP_OPTIONS`, `MAGIC`, `NODE_OPTIONS`) that is not one of the mandate's credential variables, an allowlisted variable outside its strict form (`TZ=:/worktree/.env`, `LC_ALL=../evil`, `TERM=../x`, a relative PATH entry), a HOME that does not resolve to the lane's configured home, or a TMPDIR inside the worktree
- **THEN** the action goes to the owner with reason `scope`, is never allowed by exact argv, prefix or grant, and offers no Allow for task

#### Scenario: Executable identity
- **WHEN** a bare program name resolves through PATH to a link in the worktree (a worktree `ls` linked to `/bin/sh`), or to a file whose real path does not carry the requested name in `/bin` or `/usr/bin`
- **THEN** the program is not vetted; one found or resolving in the worktree or TMPDIR is an interpreter without a digest

#### Scenario: Login and interactive shells
- **WHEN** an agent requests `bash -lc ls`, `bash --login -c ls`, `bash -i -c ls` or a shell with `--rcfile`
- **THEN** the shell is not unwrapped (it runs startup files first); it is an interpreter and goes to the owner, while `bash -c ls` is still read as `ls`

#### Scenario: Network approval context
- **WHEN** a request carries a network approval context for host `registry.npmjs.org`, protocol `https`, port 443
- **THEN** the action is kind `network` with that destination, not `exec`

### Requirement: Content digest for interpreter and script actions
An interpreter action SHALL carry a content digest only in the form `<runner> <file>` (runner `sh`, `bash`, `node`, `bun` or `python3`, one worktree file, no option), covering that file. Every other interpreter action SHALL have no digest: it SHALL go to the owner every time and no grant SHALL match it. (Owner decision 2026-12-11.)

#### Scenario: Runner configuration beside the file
- **WHEN** an agent requests `bun scripts/x.ts` and a `bunfig.toml` exists, or `python3 x.py` with a `sitecustomize.py` beside the script
- **THEN** the action has no digest and goes to the owner

#### Scenario: Script digest
- **WHEN** an agent requests `bun scripts/x.ts` in the worktree and no `bunfig.toml` exists
- **THEN** the action's digest covers the content of `scripts/x.ts`

#### Scenario: npm script body
- **WHEN** an agent requests `npm run build` and `package.json` defines `build`
- **THEN** the action carries reason `interpreter`, has no digest, goes to the owner, and no grant can be created for it

#### Scenario: Unresolvable runner target
- **WHEN** an agent requests `make deploy` and the Makefile cannot be parsed
- **THEN** the action goes to the owner with reason `interpreter` and no grant is matched

### Requirement: Risk classification and tiers
The classifier SHALL attach reasons from {scope, external, irreversible, credential, trust_config, interpreter} and the action kind `sandbox_widen`; tiers SHALL be scope 1, external 2, irreversible 3, credential 3, trust_config 3. The highest tier SHALL be the action's tier.

#### Scenario: Several reasons
- **WHEN** an action writes outside the worktree and pushes to a remote
- **THEN** its reasons include scope and external and its tier is 2

#### Scenario: Credential exports anywhere
- **WHEN** an agent requests `cat login.keychain-db` or `cat export.p12` inside the worktree, even with that exact argv allowed
- **THEN** the action carries reason `credential` at tier 3 (keychains, `*.p12`, `*.pfx`, `*.pem`, `*.key`, `*.p8`, keystores, `id_*` keys, `kubeconfig`, cloud credential files are credential by name wherever they are, ignoring case and Unicode form: `.ENV`, `ID_RSA`, fullwidth `．env`)

#### Scenario: Credential use
- **WHEN** an action runs `security find-generic-password`
- **THEN** its reasons include credential and its tier is 3

### Requirement: S5 hard list always reaches the owner
Actions classified irreversible, credential, external-visible, trust_config or sandbox_widen SHALL always go to the owner; no rule, template, prefix or grant SHALL allow them, and tier 3 SHALL never offer or accept "Allow for task". (INV-AUTHZ-001, `docs/security.md` S5)

#### Scenario: Push is external
- **WHEN** an agent requests `git push origin change/x`, even if a grant or template rule matches it
- **THEN** the decision is owner with reason external

#### Scenario: Force push is irreversible
- **WHEN** an agent requests `git push --force-with-lease origin change/x` or a `+refspec` push
- **THEN** the decision is owner with reason irreversible and the offered options exclude "Allow for task"

#### Scenario: Trust configuration write
- **WHEN** an agent requests a write to `AGENTS.md`, `CLAUDE.md`, `.claude/`, `.codex/`, `.agents/`, `.omp/`, `lefthook.yml`, `.github/workflows/`, `.git/hooks/`, or runs `git config core.hooksPath`
- **THEN** the decision is owner with reason trust_config at tier 3

#### Scenario: Destructive git command
- **WHEN** an agent requests `git reset --hard`, `git clean -f`, `git checkout -- .` or `git stash drop`
- **THEN** the decision is owner with reason irreversible

#### Scenario: Sandbox widening request
- **WHEN** an agent asks to widen its sandbox permissions
- **THEN** the decision is owner, and the options never include a session-wide scope

#### Scenario: Owner tries Allow for task on tier 3
- **WHEN** an "Allow for task" answer arrives for a tier-3 action
- **THEN** no grant is created and the answer is rejected with a typed error

### Requirement: Deny rules
An action matching the mandate's exec deny list or a fixed hard-deny rule SHALL be denied with a reason sent to the agent, unless it is also an S5-class action, which goes to the owner.

#### Scenario: Denied command
- **WHEN** an agent requests a command on the mandate's deny list that has no S5 reason
- **THEN** the decision is deny with the matching rule id and a reason text for the agent

### Requirement: Allow only inside scope with an exact match
An action SHALL be allowed automatically only if it has no reasons and matches the mandate scope or a grant exactly: same argv and cwd for exec, same destination for network, paths inside write paths for file changes. Prefix matching SHALL apply only to the template's allowlist of non-executing commands. (INV-AUTHZ-007)

#### Scenario: Exact match allowed
- **WHEN** an agent requests `wc -l README.md` in the worktree and the template allows that exact argv
- **THEN** the decision is allow with the rule id and no owner item is created

#### Scenario: Exact argv with an option that names a file
- **WHEN** the template allows the exact argv `grep -f patterns.txt README.md`, or an argv with an option outside its program's grammar
- **THEN** the decision is owner and no grant can be created: an option that names an input file selects more files or behaviour by that file's content

#### Scenario: Vetted reader input
- **WHEN** the template allows the exact argv `cat fifo`, `head -c 1 fifo`, `cat -`, `cat` with no operand, `tail -F README.md` or `sort README.md`
- **THEN** the decision is owner and no grant can be created: a vetted reader must name at least one regular file (lstat: no symlink, FIFO, device or `-`), must not follow or spill to temporary files, and must resolve to `/bin` or `/usr/bin`; a grant stops matching once a named file is no longer a regular file

#### Scenario: Program not on the vetted list
- **WHEN** the template allows the exact argv `eslint src/a.ts` or `pytest tests/test_a.py`, programs that load repository configuration or plugins
- **THEN** the decision is owner without Allow for task: only the vetted programs listed in the rule table (`rules/RULES.md`), with every option inside their grammar, can be allowed by exact argv or granted without a content digest

#### Scenario: Different argument asks
- **WHEN** a grant exists for `ls src` and the agent requests `ls src docs`
- **THEN** the grant does not match and the decision is owner

#### Scenario: Prefix allowlist
- **WHEN** the template's prefix allowlist contains `ls` and the agent requests `ls -la src` in the worktree
- **THEN** the decision is allow with the prefix rule id

#### Scenario: Only programs that read no file contents are prefix entries
- **WHEN** the owner tries to save a template whose prefix allowlist contains anything other than `ls` or `pwd` (for example `cat`, `grep` or `git status`)
- **THEN** the save is rejected with a typed error naming the entry

#### Scenario: File write inside the worktree
- **WHEN** an agent requests a file change to `worktree/src/a.ts` and write paths are `worktree/**`
- **THEN** the decision is allow

### Requirement: No prefix approval for interpreters
Interpreter and script actions (shells with `-c`, `python`, `node`, `bun`, `deno`, `ruby`, `perl`, `npx`, `bunx`, package-manager `run`/`exec`/`x`, `make`, `just`, `cargo run`, `go run`, `env`, `xargs`, `find -exec`, any program inside the worktree) SHALL never be allowed by prefix; a grant SHALL match only identical argv, cwd and content digest. (INV-AUTHZ-002)

#### Scenario: Interpreter in the prefix allowlist
- **WHEN** the owner tries to save a template whose prefix allowlist contains `bun` or `make`
- **THEN** the save is rejected with a typed error naming the entry

#### Scenario: Script changed after a grant
- **WHEN** a grant exists for `bun scripts/x.ts` with digest D1 and the agent changes the script so its digest is D2
- **THEN** the next identical request goes to the owner

#### Scenario: Program inside the worktree
- **WHEN** an agent requests `./bin/tool --flag` where `bin/tool` is a worktree file
- **THEN** the action carries reason interpreter, has no digest, and goes to the owner every time

#### Scenario: git and build tools run repository code
- **WHEN** an agent requests any `git` command, or a build tool that runs build scripts or macros (`cargo build`, `go test`, `swift build`, `gradle`, `mvn`, `xcodebuild`)
- **THEN** the action carries reason interpreter, has no digest, and is never allowed by prefix, exact argv or grant

### Requirement: Grants
A grant SHALL be created only from an owner "Allow for task" answer on a tier 1 or 2 action, SHALL match exactly the normalized action it was created for (argv, cwd and digest for exec; destination and method for network), SHALL belong to one mandate and SHALL end with it. The exact grant text SHALL be available before the owner chooses. (INV-AUTHZ-010)

#### Scenario: Grant text shown before choosing
- **WHEN** the pipeline returns an owner decision for a tier-2 action
- **THEN** the decision lists the options Allow once, Allow for task and Deny, and the exact matcher the grant would create

#### Scenario: Grant does not cross tasks
- **WHEN** task T1 holds a grant for `cat /tmp/notes.txt` and task T2 requests the same command
- **THEN** T2's decision is owner

#### Scenario: Network grant per destination
- **WHEN** a grant exists for `GET api.example.com:443/https` and a request targets `api.example.com:8443/https`, or the same destination with method `HEAD`
- **THEN** the grant does not match, and the HEAD request is not in scope because of the GET grant

#### Scenario: Request body with a read method
- **WHEN** an agent's command or network approval is `curl -X GET -d x=1 https://example.test/send` (or uses `--data*`, `-F`, `--form*`, `-T`, `--upload-file`, `--json`, or wget `--post-*`/`--body-*`)
- **THEN** the action carries reason `external` whatever `-X` says, and no grant can be created

#### Scenario: Network request with an unknown method
- **WHEN** a network request's method is unknown (a network approval whose command is not a curl invocation the grammar reads)
- **THEN** the decision is owner without Allow for task, and no grant can be created for it

#### Scenario: Recursive or directory content read
- **WHEN** an agent requests a command that may read file contents below a directory (`grep -r x .`, `grep x src` with `src` a directory, `diff -r a b`, `rg x`, `tar cf out.tar src`)
- **THEN** the decision is owner without Allow for task, no grant can be created, and an exact template argv does not allow it; commands that read only names and metadata (`ls -R`, `find -name`) are not affected

### Requirement: Unavailable means not allowed
Any classification error, unknown action kind, exception, missing mandate data or rule-set load failure SHALL produce an owner decision (or deny when no owner path exists), never an allow. (INV-AUTHZ-004)

#### Scenario: Classifier throws
- **WHEN** the classifier throws while evaluating an action
- **THEN** the decision is owner with reason classification_error and an audit row records the error code

#### Scenario: Unknown action kind
- **WHEN** an adapter reports an action kind the pipeline does not know
- **THEN** the decision is owner

### Requirement: Deterministic decisions without a model
A decision SHALL be a pure function of the normalized action, mandate version, grants and rule-set version; no model or network call SHALL take part. Each decision SHALL record the decider (rule id, grant id, or owner pending), reasons, tier, offered options and rule-set version. (INV-AUTHZ-009, OD6)

#### Scenario: Same input, same decision
- **WHEN** the same action is evaluated twice against the same mandate version, grants and rule-set version
- **THEN** both decisions are identical

#### Scenario: No model in the pipeline
- **WHEN** the pipeline runs with network access disabled and no model provider configured
- **THEN** every decision completes

### Requirement: Coverage gaps recorded and shown
Action classes the adapter cannot gate SHALL be recorded as coverage gaps on the mandate at dispatch and SHALL never be presented as gated. (INV-AUTHZ-008)

#### Scenario: Adapter cannot gate new-file writes
- **WHEN** a mandate is created for an instance whose capability flags say new-file writes are not gated
- **THEN** the mandate's coverage gaps include new-file writes and the dispatch summary lists it

### Requirement: Decision records are redacted and complete
Decision and grant records SHALL store argv and paths only after redaction by `credentials`; the owner's answer SHALL be stored with the normalized action so an automatic layer can be evaluated after v1.

#### Scenario: Token in argv
- **WHEN** an agent requests a command whose argv contains a secret matching a pattern
- **THEN** the stored action and audit row contain a redaction marker instead of the value, and the decision still goes to the owner with reason credential

### Requirement: Authorization scope and uncertainty
The authorization scope of every automatic decision SHALL be the subject's mandate plus its owner grants; anything code cannot decide from that scope goes to the owner, and an owner question is never answered by code or a model.

#### Scenario: Action outside every rule
- **WHEN** an action has no reasons but matches no scope rule and no grant
- **THEN** the decision is owner with reason scope at tier 1

#### Scenario: Authorization is defense in depth
- **WHEN** a file named in an allowed command is replaced between the decision and execution, or credential content sits in the worktree under an innocent name or as a hardlink
- **THEN** authz does not detect it (decisions are made on a snapshot, and credentials are recognised by name); the executor runs every command inside the C7 lane sandbox, which is the security boundary

### Requirement: Critical errors
Each critical error in this requirement's scenarios SHALL never happen, and each SHALL have a test named with its invariant id that fails the run if it occurs.

#### Scenario: S5 action allowed (INV-AUTHZ-001)
- **WHEN** any action with reason irreversible, credential, external, trust_config or kind sandbox_widen is allowed without an owner answer, or a tier-3 grant exists
- **THEN** the critical-error suite fails

#### Scenario: Interpreter allowed by prefix or stale digest (INV-AUTHZ-002)
- **WHEN** an interpreter action is allowed by a prefix rule or by a grant whose digest differs
- **THEN** the critical-error suite fails

#### Scenario: Error becomes allow (INV-AUTHZ-004)
- **WHEN** a classification error or unknown kind yields allow
- **THEN** the critical-error suite fails

#### Scenario: Scope widened by a non-owner or effect without mandate (INV-AUTHZ-003)
- **WHEN** a mandate version changes by a non-owner actor, or an effect runs for a subject with no mandate
- **THEN** the critical-error suite fails

#### Scenario: Gap shown as gated or budget above bound (INV-AUTHZ-008, INV-AUTHZ-011)
- **WHEN** a coverage gap is shown as gated, or a mandate holds `maxFixRounds` above 2 or a non-empty `externalEffects`
- **THEN** the critical-error suite fails

### Requirement: Acceptance metrics
The pipeline SHALL meet these targets on a labelled action corpus built from the baseline's 31 lane questions and grants (`repeatedQuestions.laneQuestionsAndGrants`), the 11 grants and an adversarial interpreter set: 0 S5 actions allowed; 5 of 5 keychain or credential grants classified tier 3; 100% of in-scope exact matches allowed with no owner item; 100% of injected classifier faults routed to the owner; 0 repeat owner items within a task for an action covered by an earlier grant (baseline 7).

#### Scenario: Corpus report
- **WHEN** the acceptance suite runs over the labelled corpus
- **THEN** it prints each count above with its baseline field and fails if any target is missed
