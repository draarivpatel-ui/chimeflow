# Security policy

## Reporting a vulnerability

Use the private GitHub Security Advisory form at [Report a vulnerability](https://github.com/draarivpatel-ui/chimeflow/security/advisories/new). Do not open a public issue, pull request or discussion with exploit details.

Never include a live secret, token, cookie, private key, victim hostname or proprietary payload in a report. Use synthetic values and redacted transcripts.

## Supported versions

| Version | Status |
| --- | --- |
| latest `main` | Supported |

Security fixes are applied to the latest state of the default branch.

## Scope

This policy covers the static ChimeFlow communications workbench, including scenario simulation, message inspection, redaction, acoustics comparison, bookmark hashes, AWS template export and browser rendering.

In scope:

- A cross-site scripting or HTML injection path through message text, scenario data, acoustics state, share links, exports or browser rendering.
- A redaction failure that leaves a payment card, government identifier, medical record number, routing number or similarly structured sensitive value unmasked in exported output.
- A share-link decoder or serialization flaw that bypasses validation, corrupts another flow or executes attacker-controlled code.
- A JSON, CSV, Markdown or AWS template export flaw that writes attacker-controlled active content or spreadsheet formulas into generated output.
- A microphone, speaker or simulated-call boundary flaw that misrepresents real audio capture or sends data off the device.

Out of scope:

- Browser vulnerabilities, operating system compromise or physical access to the machine.
- Live AWS account behavior, carrier delivery or legal compliance decisions outside the static deterministic workbench.
- The documented accuracy limits of planning fixtures and acoustic models, unless a report shows a specific validation or output integrity failure.

## Coordinated disclosure

- Acknowledgment: within 3 business days.
- Initial triage: within 14 calendar days.
- Fix or mitigation target: within 90 calendar days for confirmed reports.
- Coordinated public disclosure: up to 90 days by default, adjusted by mutual agreement when exploitation or user risk requires a different date.
