---
id: rb-latency
title: Investigating elevated latency
---
## Triage {#triage}
Check latency_p95_ms and error_rate together. Latency without errors usually means something got slower rather than broke.

## Configuration changes {#config-changes}
Look for config deploys as well as code deploys. Cache and timeout settings are common causes of a latency increase.

## Dependencies {#dependencies}
If no change lines up, check the services and external providers this service depends on.
