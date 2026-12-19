# Repository layout: owner decision L-001

|                  |                                                                                                                                                                 |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Decision ID**  | L-001                                                                                                                                                           |
| **Date**         | 19 December 2026, 23:04 EET                                                                                                                                     |
| **Source**       | The project owner's own instruction, relayed to the implementation agent by the main agent                                                                      |
| **Scope**        | Repository layout and the frontend applications                                                                                                                 |
| **Status**       | Binding. The specification does not define folder structure, so this is the owner's to set. Any change requires his approval, asked for through the main agent. |
| **What this is** | The owner's decision, written down and followed. It records what he set; it does not propose a structure of its own.                                            |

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
- Do not put all the web code in `shared/ui`. Sharing is for shared components and functions only.
- Any difference in experience between web and desktop is handled inside that platform, without
  affecting the shared components.

## What this decision settles

1. Each application has one home: React web in `frontend/web`, Electron in `frontend/desktop`, Flutter
   in `frontend/mobile`.
2. Mobile is technically independent of the two React applications.
3. Shared React code has exactly one home, `frontend/shared/ui`, and exactly one version. Copying a
   shared component into an application, or maintaining a fork of it, is not allowed.
4. `shared/ui` is not a dumping ground: application-specific code stays in its application.

## Scheduled, not open: the backend moves under `backend/`

The layout above places the backend in `backend/`. The backend currently sits at the repository root
(`src/`, `test/`, `prisma/` and the root configuration files), and it **moves when Phase 2 starts**, in
the same change that creates the frontend directories, and not before. That timing is the owner's,
confirmed on 19 December 2026: the layout applies when the frontend work begins, so the move belongs to
that change rather than to a working, CI-green backend mid-phase.

Until then the backend stays where it is, and nothing in the repository refers to a `backend/` path.

## What this decision does not settle

Two points are open, and both are the owner's to settle when Phase 2 needs them:

1. **How the shared package is consumed.** A workspace package, a path alias and a build step are all
   consistent with his rules and imply different tooling.
2. **Whether the Electron app wraps the web build or has its own entry point.** Both are consistent
   with "reuse React UI where practical" in section 2 of the specification.

## How this is applied

- Nothing is created now: no empty frontend directories, no placeholder packages, and no backend move.
  The layout is applied when the frontend work starts, which is Phase 2 (section 3 of the
  specification).
- This decision does not affect any backend task, including T-004.
