# baby-data-refresh Specification

## Purpose

Keeps active baby workspace queries current while preserving cached data and edited drafts.

## Requirements

### Requirement: Foreground baby data refresh
The web application SHALL refresh stale active queries for the current Baby Profile when the document becomes visible or regains focus. It SHALL coalesce duplicate foreground events and reuse in-flight requests. No new background polling SHALL be added. Account-only or unauthenticated screens SHALL not mount this refresh controller.

#### Scenario: Return after another device records care
- **WHEN** a User returns to a visible baby page with stale active queries
- **THEN** those queries refetch without page reload while fresh, inactive and other-baby queries remain untouched

### Requirement: Manual refresh status and cached content
The web application SHALL provide manual refresh for current-baby active queries and show refreshing, offline or failure status plus the oldest successful update time across those queries. Failures SHALL retain cached records, summaries and trends. Refresh SHALL preserve edited form drafts and baby switching SHALL reset the controller scope.

#### Scenario: Retry without discarding data or draft
- **WHEN** a refresh fails while cached data and an edited draft exist
- **THEN** cached content and the edited draft remain visible, the last successful update time remains and a retry action is available

#### Scenario: Switch baby or leave the baby workspace
- **WHEN** a User switches babies, signs out or navigates to an account-only page
- **THEN** old foreground listeners are removed and subsequent refreshes target only the active authorized baby workspace
