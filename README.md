# Aaralink

A property-management app for landlords, property managers and tenants in Ontario.
Landlords use it for properties, units and rooms, tenant invites and applications, leases,
rent and accounting, maintenance, messaging, and notices. Tenants use it to apply, review
leases, report rent payments, request maintenance, and message their landlord.

Built with **Expo (SDK 54) / React Native, Expo Router, Zustand and Supabase** (Postgres,
Auth, Storage, Edge Functions).

## Quick start
```bash
npm install
# create .env.local (variable names: docs/setup-and-deploy.md)
npm start          # then open in Expo Go; press r in Metro to reload
```

## Documentation
Start at **[docs/README.md](docs/README.md)**:
- [Overview](docs/overview.md): roles, sign-in routing, tech stack
- [Project structure](docs/project-structure.md): where code lives, conventions
- [Data model](docs/data-model.md): tables, statuses, identity traps, RPCs, cron jobs
- [Features](docs/features.md): how each feature works end to end
- [Setup and deploy](docs/setup-and-deploy.md): env, migrations, Edge Functions, builds
- [Lease PDF](docs/lease-pdf.md): Ontario lease generation
- [Known issues](docs/known-issues.md): tech debt and unused screens

Older notes written during development are kept in [docs/archive/](docs/archive/). They
are out of date.
