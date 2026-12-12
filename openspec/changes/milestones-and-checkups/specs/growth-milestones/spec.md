# growth-milestones Specification

## Purpose

Manages developmental milestones across motor, language, social, and custom domains as well as structured pediatric well-child checkup archives scoped strictly to each Baby Profile.

## Requirements

### Requirement: Developmental milestone and pediatric checkup CRUD
The system SHALL provide `GET`, `POST`, `PUT /:id`, and `DELETE /:id` under `/api/babies/:babyId/milestones` and `/api/babies/:babyId/checkups` accepting optional `tz=<IANA>`, validating milestone `category` (`gross_motor | fine_motor | language | social | other`), `title` (`1..80` runes), `achieved_date` (`YYYY-MM-DD`, `[1900-01-01, today]`), and checkup `checkup_date` (`YYYY-MM-DD`, `[1900-01-01, today]`), non-empty details, and optional `next_checkup_date > checkup_date`, returning reverse-chronological items scoped to `:babyId`.

#### Scenario: Create, list, update, and delete milestones and pediatric checkups
- **WHEN** an authenticated caregiver creates, updates, lists, and deletes milestones and pediatric checkup records (including clearing optional `next_checkup_date` on update) for `:babyId`
- **THEN** the server persists normalized fields, sorts milestones by `achieved_date DESC` and checkups by `checkup_date DESC`, clears omitted optional columns cleanly on update, and isolates `:babyId` from sibling babies

### Requirement: Caregiver permission matrix and validation guards for growth archives
The system MUST enforce baby ownership and caregiver permissions (`owner`/`manager`/`recorder` writable, `viewer` HTTP 403) on `/milestones*` and `/checkups*`, return HTTP 401/404 for anonymous/unknown/foreign requests, and reject future dates, invalid milestone categories, empty checkup details, invalid timezones, or `next_checkup_date <= checkup_date` with HTTP 400.

#### Scenario: Reject unauthorized roles, future dates, and invalid milestone/checkup inputs
- **WHEN** an anonymous client, User B, a viewer caregiver, or a recorder submitting a future `achieved_date`, invalid `category`, empty checkup details, or `next_checkup_date <= checkup_date` calls milestone or checkup endpoints
- **THEN** the server returns HTTP 401, 404, 403, or 400 respectively with Chinese validation errors and zero partial writes

### Requirement: Milestones and pediatric checkups sections on Growth workspace
The web application SHALL render developmental milestone and pediatric checkup sections on `/growth`, offering milestone category filters, common age-based presets, next checkup reminders, create/edit drawers, and delete confirmations respecting caregiver write permissions.

#### Scenario: Manage developmental milestones and checkups on Growth page
- **WHEN** an authenticated caregiver visits `/growth`, picks a preset or custom milestone, records a pediatric checkup with clinic/hemoglobin/vitamin D advice, or deletes an entry
- **THEN** the web application invokes `/api/babies/:babyId/milestones*` and `/api/babies/:babyId/checkups*` with browser `tz` and refreshes the Growth cards
