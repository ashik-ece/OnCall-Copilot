---
id: rb-5xx-spike
title: Responding to a 5xx error spike
---
## Triage {#triage}
Confirm the spike on the error_rate metric and note when it started. The alert threshold is an error rate above 5% for 5 minutes.

## Check recent deploys {#check-deploys}
List deploys for the affected service in the hour before the first bad data point. A code or config deploy shortly before the spike is the most likely cause.

## Mitigation {#mitigation}
If a deploy lines up with the start of the spike, roll back to the previous version before debugging further. See the rollback runbook.

## Escalation {#escalation}
If there is no matching deploy, check upstream dependencies and page the owning team. Escalate to sev1 if customers cannot log in or pay.
