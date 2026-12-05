-- Phase 2.9 G1 (2/4): platform tables (organizations, identity, settings, runs,
-- usage, outbox, command log, provider metadata).
--
-- Row shape (decision D1): real columns for keys and references, the rest of the
-- entity in `body jsonb`. Where a column duplicates a body field, a CHECK keeps
-- them equal, so the two can never drift.
-- RLS is enabled and forced in migration 4; policies arrive in G2.

create table app.organizations (
  id text primary key
    check (id ~ '^org_[A-Za-z0-9_-]{1,80}$' and id <> 'org_unclaimed'),
  name text not null check (char_length(btrim(name)) between 1 and 120),
  slug text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(slug) <= 60),
  status text not null default 'active'
    check (status in ('active', 'suspended', 'pending_deletion', 'deleted')),
  -- Compare-and-set for the whole aggregate (like today's snapshot revision).
  revision bigint not null default 0 check (revision >= 0),
  created_at timestamptz not null default now()
);
comment on table app.organizations is 'Tenant root. Deleted only by an explicit purge job (on delete restrict everywhere).';

create table app.profiles (
  user_id uuid primary key references auth.users (id) on delete cascade,
  display_name text not null default '' check (char_length(display_name) <= 120),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table app.memberships (
  organization_id text not null references app.organizations (id) on delete restrict,
  user_id uuid not null references auth.users (id) on delete cascade,
  role text not null check (role in ('viewer', 'member', 'manager', 'admin', 'owner')),
  status text not null check (status in ('invited', 'active', 'suspended', 'removed')),
  joined_at timestamptz,
  created_at timestamptz not null default now(),
  primary key (organization_id, user_id)
);
comment on table app.memberships is 'Owner invariants (>= 1 active owner) are enforced in G2.';

create table app.invitations (
  organization_id text not null references app.organizations (id) on delete restrict,
  id text not null,
  email text not null check (email = lower(email) and email ~ '^[^@\s]+@[^@\s]+$'),
  role text not null check (role in ('viewer', 'member', 'manager', 'admin', 'owner')),
  -- Only the hash of the invitation token is stored.
  token_hash bytea not null unique check (octet_length(token_hash) = 32),
  status text not null check (status in ('pending', 'accepted', 'revoked', 'expired')),
  expires_at timestamptz not null,
  invited_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (organization_id, id)
);

create table app.organization_settings (
  organization_id text primary key references app.organizations (id) on delete restrict,
  body jsonb not null check (jsonb_typeof(body) = 'object'),
  updated_at timestamptz not null default now()
);

-- Agent runs (Phase 2.3 run store): versioned for compare-and-set.
-- Live reference: the employee. History references (message, retried execution,
-- continued run, plan/meeting link) stay in the body: runs outlive them.
create table app.runs (
  organization_id text not null references app.organizations (id) on delete restrict,
  id text not null check (id = body ->> 'id'),
  employee_id text not null check (employee_id = body ->> 'employeeId'),
  version bigint not null check (version >= 1),
  status text not null check (status = body ->> 'status'),
  body jsonb not null check (jsonb_typeof(body) = 'object'),
  updated_at timestamptz not null default now(),
  primary key (organization_id, id)
);

-- Provider-reported usage, one per finished run (idempotent). History: survives run pruning.
create table app.usage_records (
  organization_id text not null references app.organizations (id) on delete restrict,
  idempotency_key text not null check (idempotency_key = body ->> 'idempotencyKey'),
  run_id text not null check (run_id = body ->> 'runId'),
  employee_id text not null check (employee_id = body ->> 'employeeId'),
  body jsonb not null check (jsonb_typeof(body) = 'object' and body ->> 'organizationId' = organization_id),
  created_at timestamptz not null default now(),
  primary key (organization_id, idempotency_key)
);

-- Transactional outbox of event envelopes (Phase 2.8 envelopes). Append-only.
create table app.event_outbox (
  organization_id text not null references app.organizations (id) on delete restrict,
  idempotency_key text not null check (idempotency_key = envelope ->> 'idempotencyKey'),
  seq bigint generated always as identity,
  envelope jsonb not null
    check (jsonb_typeof(envelope) = 'object' and envelope ->> 'organizationId' = organization_id),
  created_at timestamptz not null default now(),
  delivered_at timestamptz,
  primary key (organization_id, idempotency_key)
);

-- Command idempotency: the same key from the same actor returns the stored result;
-- the same key with a different canonical request is a conflict (G4 logic).
create table app.command_log (
  organization_id text not null references app.organizations (id) on delete restrict,
  actor_kind text not null check (actor_kind in ('user', 'employee')),
  actor_id text not null,
  idempotency_key text not null check (char_length(idempotency_key) between 1 and 200),
  command_type text not null,
  canonical_hash bytea not null check (octet_length(canonical_hash) = 32),
  result jsonb not null,
  revision bigint not null,
  created_at timestamptz not null default now(),
  primary key (organization_id, actor_kind, actor_id, idempotency_key)
);

-- BYOK metadata only; key material never lives in app tables (Vault, G5).
create table app.credentials_meta (
  organization_id text not null references app.organizations (id) on delete restrict,
  credential_ref text not null check (credential_ref ~ '^cred_[A-Za-z0-9_-]{1,80}$'),
  provider_kind text not null check (provider_kind in ('gemini', 'openai_compatible')),
  last4 text not null check (char_length(last4) <= 4),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  primary key (organization_id, credential_ref)
);

create table app.provider_configurations (
  organization_id text not null references app.organizations (id) on delete restrict,
  id text not null check (id = body ->> 'id'),
  mode text not null check (mode in ('managed', 'byok', 'local') and mode = body ->> 'mode'),
  credential_ref text check (credential_ref is not distinct from body ->> 'credentialRef'),
  body jsonb not null check (
    jsonb_typeof(body) = 'object'
    -- Defence in depth: no field that looks like key material (TS validation is primary).
    and not (body ?| array['apiKey', 'api_key', 'key', 'secret', 'token', 'password'])
  ),
  updated_at timestamptz not null default now(),
  primary key (organization_id, id),
  foreign key (organization_id, credential_ref)
    references app.credentials_meta (organization_id, credential_ref)
    deferrable initially deferred
);
