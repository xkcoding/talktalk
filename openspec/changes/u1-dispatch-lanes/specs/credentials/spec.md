## ADDED Requirements

### Requirement: Exact npm token exception
The environment-name filter SHALL allow exactly `NPM_TOKEN` among reserved `NPM_` names.
All entitlement, mandate, recipient, redaction and handoff checks SHALL still apply.

#### Scenario: Only an explicitly authorized binding reaches spawn
- **WHEN** a current mandate grants one agent the NPM_TOKEN binding
- **THEN** the agent may receive that value but verification receives none

#### Scenario: Other npm variables stay reserved
- **WHEN** a binding names NPM_CONFIG_USERCONFIG, npm_config_userconfig or NPM_TOKEN_EXTRA
- **THEN** the filter rejects the binding
