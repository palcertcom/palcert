# Phase 3 production promotion

[PR #10](https://github.com/palcertcom/palcert/pull/10) introduced the Phase 3 changes.
The [candidate build](https://github.com/palcertcom/palcert/actions/runs/51019388913)
for `9255f8f6e7f46fb1d98fac17b97908ebe84ca5af` passed its checks with production promotion on hold.

This documentation-only follow-up initiates the approved release through the usual merged-main workflow.
Use the new run's manifest and staging evidence for the release identity.
The approved database policy covers 84 migrations. This release adds none.

For deployment evidence, check the production receipt against the merge commit and manifest digest.
Confirm that [public readiness](https://app.palcert.com/health/ready) reports the same release.
The standalone PDF pilot remains separate from the production web interface.
