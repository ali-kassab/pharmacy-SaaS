# D1 costing: tenant context while authentication is deferred

D1 is the owner's decision. This note does not make it. It sets out what each of the three shapes
would cost, so the choice is not made blind. Estimates are engineering estimates at the current pace
of one small task per cycle, not commitments.

## What is already true, whichever shape is chosen

- The schema does not change. Tenancy tables, composite foreign keys and the audit log are built.
- Row-Level Security is built and proven, including under pooled connections. It is keyed on the
  transaction-local setting `app.tenant_id` and fails closed: a connection with no tenant set sees no
  tenant rows at all.
- No endpoint beyond `/health` exists, so no existing API has to be reworked by this decision.
- The catalogue is global and unaffected.

That is the important part: **D1 is a decision about who fills `app.tenant_id`, not about the
database.** All three shapes keep the RLS work intact.

## Shape A: development-only resolver behind a guard

A request-scoped component supplies a tenant from a development fixture, refuses to start when
`NODE_ENV=production`, and hands every service an explicit tenant id, which the service sets on the
transaction before querying.

|               |                                                                                                                                                    |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Schema change | None                                                                                                                                               |
| RLS           | Unchanged, and exercised through the same path a real resolver would use                                                                           |
| Code touched  | One new module (context + guard), configuration validation, and the first tenant-scoped service and endpoint that consume it                       |
| Estimate      | One to two cycles                                                                                                                                  |
| Risk          | The guard must be impossible to bypass in production. It is a start-up check, so a misconfigured deployment fails to boot rather than leaking data |
| Cost later    | The resolver is replaced by real authentication; services keep the same signature, so the replacement touches the resolver and not the modules     |

## Shape B: hard-coded single-tenant development default

A default tenant id in configuration stands in for context until authentication exists.

|               |                                                                                                                                                                                                                                                 |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Schema change | None                                                                                                                                                                                                                                            |
| RLS           | Survives only if the default is set on each transaction; if it is forgotten, queries return nothing rather than everything                                                                                                                      |
| Code touched  | Configuration plus one constant; smaller than A                                                                                                                                                                                                 |
| Estimate      | Under one cycle                                                                                                                                                                                                                                 |
| Risk          | The highest of the three. A default tenant id is exactly the kind of value that reaches production, and once it does, every request is the same tenant with no way to notice. Removing it later means finding every call site that relied on it |
| Cost later    | Higher than A: the default is invisible at the call site, so the migration to real context is a hunt                                                                                                                                            |

## Shape C: defer tenant-scoped endpoints until authentication lands

Nothing is built until real authentication exists. Authentication becomes the next task.

|               |                                                                                                                       |
| ------------- | --------------------------------------------------------------------------------------------------------------------- |
| Schema change | Credentials, sessions or tokens, password policy, and the flows around them                                           |
| RLS           | Unchanged, and it is the layer that makes the eventual endpoints safe from day one                                    |
| Code touched  | A new authentication module: credentials, login, token issuance and refresh, guards, rate limiting, and their tests   |
| Estimate      | Four to six cycles at the current pace, before the first tenant-scoped endpoint                                       |
| Risk          | None to security; the whole cost is time. The first usable application moves out by however long authentication takes |
| Cost later    | Lowest: the resolver is real from the start and nothing has to be removed                                             |

## Side by side

|                                             | A: guarded resolver | B: default tenant                 | C: wait for authentication |
| ------------------------------------------- | ------------------- | --------------------------------- | -------------------------- |
| Time to first tenant-scoped endpoint        | 1 to 2 cycles       | under 1 cycle                     | 4 to 6 cycles              |
| Schema change                               | none                | none                              | authentication tables      |
| RLS work survives                           | yes                 | yes, if the default is always set | yes                        |
| Production safety if the guard is forgotten | fails to start      | fails open                        | not applicable             |
| Removal cost later                          | low                 | high                              | none                       |

## What D1 does not settle

- **Branch context inside a tenant.** Section 4 says the user selects the active business after
  authentication; which branch a request acts on is a separate question that will come up with the
  first branch-scoped endpoint.
- **How the active business is chosen** for a user with several memberships. That belongs to the
  authentication work in every shape.
- **Where the resolver's tenant comes from in tests.** Tests set `app.tenant_id` directly today, and
  that does not change under any shape.
