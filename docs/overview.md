# Overview

Aaralink is a property-management app for Ontario rentals. Landlords and property managers
run their properties, tenants, leases, maintenance and rent from their phone, and tenants
use the same app to apply, sign leases, pay rent, request repairs and message their
landlord.

- **Mobile app:** this repo (Expo / React Native, iOS + Android; the same code also builds
  for web).
- **Web admin (AaraPartner):** a separate project, `../Aralink_web`.
- **Backend:** one Supabase project (Postgres, Auth, Storage, Edge Functions, Realtime).

## Who uses it

| Role (`profiles.user_type`) | Lands on | Can do |
|---|---|---|
| `landlord` | Landlord dashboard | Everything for the properties they own |
| `manager` | Landlord dashboard | Same tools for properties they manage (`property_collaborators`, status `active`) |
| `tenant` | Tenant dashboard | See their home, apply, sign leases, pay rent, request maintenance, message their landlord or manager, read notices |
| `ara_partner` | AaraPartner area (`/ara-partner/*`) | Submit referrals, track earnings and payouts. Locked out of the main tabs |

Someone who has only applied (no active tenancy yet) uses the tenant dashboard in an
"applicant" mode that shows their application progress instead of a home.

### How the app decides where you go
`app/_layout.tsx` watches the signed-in user and the current route:
- not signed in → `/(auth)`
- `tenant` → `/(tabs)/tenant-dashboard`
- `landlord` / `manager` → `/(tabs)/landlord-dashboard`
- `ara_partner` → `/ara-partner/dashboard` (never the tabs)
- a Google sign-in that hasn't picked a role yet → `/(auth)/social-role-select`
- email-link callbacks (invite / password tokens in the URL) → `/invite-auth`
- a saved `pendingInviteToken` after login → `/invite?token=…`

## What it does

**Landlords and managers:**
- **Properties:** single-unit, multi-unit, commercial and parking properties, broken down
  into units and rooms (sub-units).
- **Tenants:** invite tenants, view each tenant's details, ledger, lease and maintenance,
  message them, and send them notices.
- **Applications:** invite applicants, review applications, approve them, then generate
  the lease.
- **Leases:** an Ontario Standard Lease wizard generates the PDF. Send it, upload the
  signed copy, and track move-in. Leases can also end early.
- **Maintenance:** a request queue with statuses, vendor assignment, comments and photos.
  Vendors come from the marketplace.
- **Accounting:** income and expenses, charts, revenue by property, and an Excel export of
  a tenant's ledger.
- **Pay rent verification:** approve rent payments that tenants report. Only approved
  payments become income.
- **Notices:** Warning or Critical messages to one tenant or to a whole property.
- **Dashboard:** portfolio stats, rent collection (paid vs overdue), income vs expense,
  and shortcut tiles with "needs attention" counts.

**Tenants:**
- **Home:** property, room and rent, plus banners for landlord notices, rent due or
  overdue, and leases waiting for a signature.
- **Apply and sign:** a multi-step application, lease review, then accept or reject the
  lease.
- **Pay rent:** Interac e-Transfer details, or report a payment made another way. Card
  payments (Stripe) are planned.
- **Maintenance:** submit requests with photos, track them, and leave feedback.
- **Messages:** chat with the landlord or property manager.

**Everyone:** a notifications tab (in-app and push), profile, and settings.

## Tech stack

| Layer | What |
|---|---|
| App | Expo SDK 54, React Native 0.81, React 19, TypeScript |
| Navigation | expo-router 6 (file-based routes in `app/`) |
| State | Zustand stores in `store/` |
| Backend | Supabase JS v2: Postgres with Row Level Security, Auth, Storage, Realtime |
| Server logic | Postgres functions (RPCs, mostly `SECURITY DEFINER`) and Deno Edge Functions |
| Email | Resend (from Edge Functions) |
| Push | Expo push notifications (`expo-notifications`, `send-push-notification` function) |
| Lease PDF | PDF.co API, called from the `generate-lease-pdf` Edge Function |
| Charts | react-native-svg (custom rings and bars) |
| Builds | EAS Build (`development`, `preview`, `production` profiles) |

Next: [Project structure](project-structure.md).
