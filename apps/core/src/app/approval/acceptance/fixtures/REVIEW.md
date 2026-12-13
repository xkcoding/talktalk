# U2 synthetic owner items

Review the six action classes and the four context fields in each row.
The replay checks these rows against the actual owner items. Commands are inert fixture text.

The public baseline aggregates describe 31 distinct cases across 16 lanes.
Cases 1–20 are questions, 21–27 pair a question with a one-shot approval,
and 28–31 represent grants from coordinator notes. The pairings and examples
are synthetic. The transcript exercises 27 structured questions and 11 approvals.
A separate test checks seven matching requests after Allow for task.

```text
Case | Class | Kind | Agent | Lane | Change | Exact action
1 | keychain-or-credentials | question | Codex | lane_00000000000000000000000007 | sample-7 | Should the export retain only the credential reference?
2 | other | question | Codex | lane_00000000000000000000000008 | sample-8 | Which format should the report export?
3 | other | question | Codex | lane_00000000000000000000000008 | sample-8 | Which order should the history use?
4 | other | question | Codex | lane_00000000000000000000000008 | sample-8 | Which separator should the list use?
5 | other | question | Codex | lane_00000000000000000000000009 | sample-9 | Which language should the help text use?
6 | other | question | Codex | lane_00000000000000000000000009 | sample-9 | Which clock should the runner use?
7 | other | question | Codex | lane_00000000000000000000000010 | sample-10 | Which branch should the fixture simulate?
8 | other | question | Codex | lane_00000000000000000000000010 | sample-10 | Which label should identify the local runner?
9 | other | question | Codex | lane_00000000000000000000000011 | sample-11 | Which test group should run first?
10 | other | question | Codex | lane_00000000000000000000000012 | sample-12 | Which encoding should the importer expect?
11 | other | question | Codex | lane_00000000000000000000000013 | sample-13 | Which timezone should the example use?
12 | real-network-or-live-service | question | Codex | lane_00000000000000000000000014 | sample-14 | Should the status probe target staging or a stub?
13 | scope-or-design-gap | question | Codex | lane_00000000000000000000000015 | sample-15 | Should this change cover retry after restart?
14 | scope-or-design-gap | question | Codex | lane_00000000000000000000000015 | sample-15 | Should the migration preserve archived rows?
15 | scope-or-design-gap | question | Codex | lane_00000000000000000000000016 | sample-16 | Which empty-state behavior is in scope?
16 | scope-or-design-gap | question | Codex | lane_00000000000000000000000016 | sample-16 | Should the search include drafts?
17 | send-message | question | Codex | lane_00000000000000000000000011 | sample-11 | Who should receive the synthetic completion notice?
18 | ui-or-manual-check | question | Codex | lane_00000000000000000000000012 | sample-12 | Which screen should the owner inspect?
19 | ui-or-manual-check | question | Codex | lane_00000000000000000000000013 | sample-13 | Which contrast mode needs manual review?
20 | ui-or-manual-check | question | Codex | lane_00000000000000000000000014 | sample-14 | Which zoom level should the owner verify?
21 | keychain-or-credentials | question | Codex | lane_00000000000000000000000001 | sample-1 | Proceed once with security find-generic-password -s fixture-alpha?
21 | keychain-or-credentials | approval | Codex | lane_00000000000000000000000001 | sample-1 | ["security","find-generic-password","-s","fixture-alpha"] · /wt/repo.worktrees/change-g1
22 | keychain-or-credentials | question | Codex | lane_00000000000000000000000002 | sample-2 | Proceed once with security find-generic-password -s fixture-beta?
22 | keychain-or-credentials | approval | Codex | lane_00000000000000000000000002 | sample-2 | ["security","find-generic-password","-s","fixture-beta"] · /wt/repo.worktrees/change-g1
23 | keychain-or-credentials | question | Codex | lane_00000000000000000000000003 | sample-3 | Proceed once with security find-generic-password -s fixture-delta?
23 | keychain-or-credentials | approval | Codex | lane_00000000000000000000000003 | sample-3 | ["security","find-generic-password","-s","fixture-delta"] · /wt/repo.worktrees/change-g1
24 | real-network-or-live-service | question | Codex | lane_00000000000000000000000004 | sample-4 | Proceed once with curl https://staging.example.com/health?
24 | real-network-or-live-service | approval | Codex | lane_00000000000000000000000004 | sample-4 | ["curl","https://staging.example.com/health"] · /wt/repo.worktrees/change-g1
25 | scope-or-design-gap | question | Codex | lane_00000000000000000000000005 | sample-5 | Proceed once with git restore --worktree docs/sample.md?
25 | scope-or-design-gap | approval | Codex | lane_00000000000000000000000005 | sample-5 | ["git","restore","--worktree","docs/sample.md"] · /wt/repo.worktrees/change-g1
26 | send-message | question | Codex | lane_00000000000000000000000006 | sample-6 | Proceed once with fixture-message send test-channel status?
26 | send-message | approval | Codex | lane_00000000000000000000000006 | sample-6 | ["fixture-message","send","test-channel","status"] · /wt/repo.worktrees/change-g1
27 | ui-or-manual-check | question | Codex | lane_00000000000000000000000001 | sample-1 | Proceed once with open fixture-preview.html?
27 | ui-or-manual-check | approval | Codex | lane_00000000000000000000000001 | sample-1 | ["open","fixture-preview.html"] · /wt/repo.worktrees/change-g1
28 | keychain-or-credentials | approval | Codex | lane_00000000000000000000000002 | sample-2 | ["security","find-generic-password","-s","fixture-gamma"] · /wt/repo.worktrees/change-g1
29 | keychain-or-credentials | approval | Codex | lane_00000000000000000000000003 | sample-3 | ["security","find-generic-password","-s","fixture-epsilon"] · /wt/repo.worktrees/change-g1
30 | real-network-or-live-service | approval | Codex | lane_00000000000000000000000004 | sample-4 | ["curl","https://api.example.com/status"] · /wt/repo.worktrees/change-g1
31 | other | approval | Codex | lane_00000000000000000000000005 | sample-5 | ["git","push","origin","change/sample"] · /wt/repo.worktrees/change-g1
```
