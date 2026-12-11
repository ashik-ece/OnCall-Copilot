---
id: rb-upstream
title: Upstream dependency outage
---
## Identify {#identify}
Check the provider status page. An outage upstream shows as errors and timeouts with no deploy on our side.

## Degrade gracefully {#degrade}
For the identity provider, extend existing sessions to 12 hours so signed-in users are not logged out. Do not roll back our services.

## Communicate {#communicate}
Post an update in the incident channel every 30 minutes until the provider confirms recovery.
