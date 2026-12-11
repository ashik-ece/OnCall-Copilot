---
id: rb-db-pool
title: Database connection pool exhaustion
service: payments-api
---
## Symptoms {#symptoms}
Saturation of the connection pool near 100%, rising latency, and logs saying a timeout occurred while acquiring a connection from the pool. Often follows a sudden traffic increase.

## Diagnosis {#diagnosis}
Compare request_rate with saturation over the same window. If both rise together and no deploy happened, the pool is too small for the traffic.

## Mitigation {#mitigation}
Raise the pool maximum from 50 to 80 connections, and shed non-essential traffic such as refund exports. Do not restart every instance at once.

## Follow-up {#follow-up}
Ask marketing to announce campaigns in advance so capacity can be raised beforehand.
