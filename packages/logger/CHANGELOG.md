# @rallycash/logger

## 0.2.1

### Patch Changes

- 04f9c91: Send ingest batches when the caller has no session header. A bearer token is still attached when one exists.

## 0.2.0

### Minor Changes

- 6941bde: Add an ingest transport that batches logs to a host-supplied URL, and encode Grafana credentials without Node Buffer so Expo can load the module. Grafana records keep a caller-supplied timestamp.
