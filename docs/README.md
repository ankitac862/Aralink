# Aaralink documentation

Current as of **2026-12-15**. Written from the code and the live database schema, not
copied from older notes.

| Guide | Read it when you want to… |
|---|---|
| [Overview](overview.md) | Understand what the app does, who uses it, and the tech stack |
| [Project structure](project-structure.md) | Find your way around the folders, screens, state and UI conventions |
| [Data model](data-model.md) | Understand the tables, statuses, relationships and access rules |
| [Features](features.md) | See how each feature works end to end and where its code lives |
| [Setup & deploy](setup-and-deploy.md) | Run the app, change the database, deploy functions, build releases |
| [Lease PDF](lease-pdf.md) | Work on the Ontario lease PDF generator |
| [Known issues](known-issues.md) | Avoid known traps and see what's left to clean up |

Other folders:
- [`superpowers/`](superpowers/): design specs and implementation plans for recent
  features (Pay rent, rent-due banner and notices). Each migration links to its spec.
- [`archive/`](archive/README.md): older AI-written notes and one-off SQL scripts, kept
  for history only. **Outdated. Don't run the SQL.**

**Keeping these current:** when you change a flow, update the matching guide in the same
change. Don't add new one-off "FIX_…" or "SUMMARY" files. Put lasting knowledge in the
guide it belongs to, and leave the history to git.
