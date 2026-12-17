# Security policy

## Supported versions

Only the newest release is supported: the shop updates itself, so a fix always ships as the next
`BUH-xx.xx.xx` release (see CHANGELOG.md). Older images receive no fixes.

## Reporting a vulnerability

Please report a vulnerability privately, not in a public issue:

- open a private report at https://github.com/cxsmtp/buh/security/advisories/new

Say what you found, how to reproduce it and what an attacker could do with it. Do not include real
customer data, and do not test against the live shop in a way that could harm customers or orders.

## What to expect (disclosure timeline)

- an acknowledgement within 3 working days;
- an assessment, and a fix or a plan, within 14 days;
- the fix is released to every shop through the automatic update, and the report is credited in
  CHANGELOG.md unless you ask otherwise. Please keep the details private until that release is out
  (90 days at the latest).

How the shop is protected is described in [docs/security.md](docs/security.md).
