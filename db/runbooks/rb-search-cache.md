---
id: rb-search-cache
title: Search query cache settings
service: search-api
---
## Normal settings {#settings}
The query cache TTL is 300s. Values below 60s send most queries to the database replica and raise latency sharply.

## Restoring the cache {#restore}
Revert the config change, then expect latency to recover within about 10 minutes as the cache warms.
