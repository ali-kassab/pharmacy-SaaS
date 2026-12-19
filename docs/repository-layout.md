# Repository layout — owner decision L-001

|                 |                                                                                                                                                                 |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Decision ID** | L-001                                                                                                                                                           |
| **Date**        | 19 December 2026, 23:04 EET                                                                                                                                     |
| **Source**      | The project owner's own instruction, relayed to the implementation agent by the main agent                                                                      |
| **Scope**       | Repository layout and the frontend applications                                                                                                                 |
| **Status**      | Binding. The specification does not define folder structure, so this is the owner's to set. Any change requires his approval, asked for through the main agent. |

## The layout

```
backend/
frontend/
  web/
  desktop/
  mobile/
  shared/
    ui/
```

## The rules, as the owner stated them

- `web` holds the React web application.
- `desktop` holds the Electron application.
- `mobile` holds the Flutter application in Dart and stays technically independent.
- `shared/ui` holds the React components shared between web and desktop.
- Copying shared components into the two projects, or keeping two versions of one, is forbidden.
- Do not put all the web code in `shared/ui` — sharing is for shared components and functions only.
- Any difference in experience between web and desktop is handled inside that platform, without
  affecting the shared components.

## What this decision settles

1. Each application has one home: React web in `frontend/web`, Electron in `frontend/desktop`, Flutter
   in `frontend/mobile`.
2. Mobile is technically independent of the two React applications.
3. Shared React code has exactly one home, `frontend/shared/ui`, and exactly one version. Copying a
   shared component into an application, or maintaining a fork of it, is not allowed.
4. `shared/ui` is not a dumping ground: application-specific code stays in its application.

## What this decision does not settle

These are recorded as open. The agent does not decide them; the owner does.

1. **How the shared package is consumed.** A workspace package, a path alias, or a build step are all
   consistent with the rules above and produce different tooling. Undecided.
2. **Whether the Electron app wraps the web build or has its own entry point.** Either is consistent
   with "reuse React UI where practical" in section 2 of the specification. Undecided.
3. **Where the backend lives.** The layout above shows a `backend/` directory, while the backend
   currently sits at the repository root (`src/`, `test/`, `prisma/`, and the root configuration
   files). Moving it is not authorised by this decision and has not been done. If the owner wants the
   backend under `backend/`, that is a separate instruction and a separate change.

## How this is applied

- Nothing is created now: no empty frontend directories, no placeholder packages. The layout is
  applied when the frontend work starts, which is Phase 2 at the earliest (section 3 of the
  specification).
- The backend is not restructured.
- This decision does not affect any backend task, including T-004.
