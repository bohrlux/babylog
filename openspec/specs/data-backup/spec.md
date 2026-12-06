# data-backup Specification

## Purpose

Provides consistent SQLite snapshots and verified restoration into new data directories.

## Requirements

### Requirement: Consistent snapshot creation
The CLI SHALL create a self-contained SQLite snapshot using SQLite snapshot semantics, publish it only after integrity verification, and include format version, application version, migration version, UTC creation time, byte size and SHA-256 in a manifest. Existing output paths SHALL be refused.

#### Scenario: Snapshot includes committed baseline and atomic batches
- **WHEN** a backup is created while care records are written concurrently
- **THEN** every baseline record committed before snapshot creation is present and each concurrent transaction is represented wholly or not at all

#### Scenario: Snapshot failure preserves source and existing output
- **WHEN** the source is missing, output exists, or writing fails
- **THEN** creation fails without changing the source or overwriting output and no incomplete snapshot is published as successful

### Requirement: Verified restore to a new directory
The CLI SHALL verify manifest shape, file type, checksum, SQLite integrity and migration compatibility before restoring into a new data directory. It SHALL refuse existing target directories and unsupported formats or schemas. Source backup and existing databases SHALL remain unchanged.

#### Scenario: Restore and continue recording
- **WHEN** a compatible backup is restored to a new directory
- **THEN** the service can reopen it, return original care records and persist further records across restart

#### Scenario: Reject corrupt or incompatible backup
- **WHEN** backup metadata, checksum, database integrity or schema compatibility fails verification
- **THEN** restore fails without publishing the target or changing an existing database

### Requirement: Private backup artifacts
The CLI SHALL create backup directories with owner-only permissions and files with owner-only read/write permissions where supported. It SHALL reject symbolic-link backup files and log no credentials or care contents. Failed staging directories SHALL be identifiable for recoverable cleanup.

#### Scenario: Inspect artifact metadata without disclosure
- **WHEN** backup creation or verification completes
- **THEN** output contains artifact paths and verification status without credentials or care contents
