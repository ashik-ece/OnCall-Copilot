---
id: rb-rollback
title: Rolling back a service
---
## Preconditions {#preconditions}
Confirm which version was running before the bad deploy. Only roll back to a version that has already run in production.

## Procedure {#procedure}
Request the rollback through the copilot or the deploy tool. A person on the on-call roster must approve it, and the requester cannot approve their own request.

## Verification {#verification}
Watch error_rate and latency for 10 minutes after the rollback. If they do not recover, the deploy was probably not the cause.
