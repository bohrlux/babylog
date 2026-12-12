# milk-stash Specification

## Purpose

Manages breast milk pumping sessions, refrigerated and freezer stash bags, expiry alerts, FIFO inventory ordering, and atomic conversion into bottle breast milk feeding records per Baby Profile.

## ADDED Requirements

### Requirement: Pumping bag CRUD, validation, and FIFO inventory overview
The system SHALL provide `GET`, `POST`, `PUT /:id`, and `DELETE /:id` under `/api/babies/:babyId/milk-stash` validating `left_ml`/`right_ml` (`0..500`), total `amount_ml` (`1..1000`, auto-summed when omitted or checked equal to `left_ml + right_ml`), `storage` (`fridge | freezer`), non-future `pumped_at`, optional `expires_at` (defaulting to `+96h` fridge or `+180d` freezer), sorting active bags FIFO (`pumped_at ASC`) with `expiring_soon`/`expired` flags and totals.

#### Scenario: Create, update, list FIFO, and delete milk stash bags
- **WHEN** an authenticated caregiver creates fridge and freezer pumping bags (including auto-summed `left_ml + right_ml`), toggles one from `in_stock` to `thawed`, lists `?status=active`, and deletes an unused bag
- **THEN** active bags return FIFO by `pumped_at ASC` with `fridge_total_ml`, `freezer_total_ml`, `in_stock_count`, `expiring_soon_count`, and accurate per-bag flags scoped strictly to `:babyId`

### Requirement: Atomic bag consumption with optional bottle breast feeding record
The system SHALL provide `POST /api/babies/:babyId/milk-stash/:id/consume` accepting optional `log_feeding`, `consumed_at`, and `note`, returning HTTP 409 if the bag is already `consumed`, marking the bag `consumed` with `consumed_at`, and when `log_feeding` is true creating a bottle breast milk `FeedingRecord` atomically in the same database transaction and linking `feeding_record_id`.

#### Scenario: Consume a stash bag atomically into a bottle feeding record
- **WHEN** a caregiver posts to `/api/babies/:babyId/milk-stash/:id/consume` with `log_feeding: true` and later attempts to consume the same bag again
- **THEN** the first call responds HTTP 200 with updated `bag` (`status: "consumed"`) and linked `feeding_record` in `feeding_records`, while the second call returns HTTP 409 without creating duplicate feeding records

### Requirement: Caregiver permission matrix and validation guards for milk stash
The system MUST enforce caregiver permissions (`owner`/`manager`/`recorder` writable, `viewer` HTTP 403) and baby ownership on `/api/babies/:babyId/milk-stash*`, return HTTP 401/404 for anonymous/foreign requests, return HTTP 409 when editing a `consumed` bag, and return HTTP 400 on mismatched volumes, future timestamps, invalid statuses, or excessive expiry dates.

#### Scenario: Reject unauthorized roles, consumed-bag edits, and invalid payloads
- **WHEN** a viewer sends a write, a recorder submits mismatched `left_ml + right_ml != amount_ml` or invalid `status`, a user edits an already `consumed` bag, or User B targets User A's bag
- **THEN** the server returns HTTP 403 for viewer, HTTP 409 for editing a consumed bag, HTTP 404 for User A's bag, and HTTP 400 with Chinese errors for invalid payloads without corrupting inventory state

### Requirement: Pumping and freezer milk stash UI on Feeding workspace
The web application SHALL render a milk stash card on `/feeding` showing fridge and freezer stock totals, expiring-soon counters, active vs. consumed tabs, FIFO bag rows with left/right breakdown, thaw status toggles, pumping create/edit drawer, delete confirmation, and one-tap consume with bottle feeding sync.

#### Scenario: Manage milk stash inventory and log bottle feeding from bag on Feeding page
- **WHEN** an authenticated caregiver records a pumping bag, switches active/consumed filters, toggles thaw status, or confirms one-tap consume on `/feeding`
- **THEN** the web application updates `/api/babies/:babyId/milk-stash*` and refreshes both the stash card totals and the feeding records timeline
