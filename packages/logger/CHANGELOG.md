# @rallycash/logger

## 0.2.0

### Minor Changes

- 6941bde: Add an ingest transport that batches logs to a host-supplied URL, and encode Grafana credentials without Node Buffer so Expo can load the module. Grafana records keep a caller-supplied timestamp.
