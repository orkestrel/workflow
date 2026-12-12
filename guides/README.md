# Guides

A dual-axis index into this repository's guides: by concept, and by directory (see
`.claude/rules/documentation.md` § Parity).

## By concept

| Concept  | Spec                         | Source                                                                                    | Tests                                                                                                                         |
| -------- | ---------------------------- | ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Workflow | [`workflow.md`](workflow.md) | [`src/core`](../src/core), [`src/browser`](../src/browser), [`src/server`](../src/server) | [`tests/src/core`](../tests/src/core), [`tests/src/browser`](../tests/src/browser), [`tests/src/server`](../tests/src/server) |

## By directory

| Directory     | Guide                        |
| ------------- | ---------------------------- |
| `src/core`    | [`workflow.md`](workflow.md) |
| `src/browser` | [`workflow.md`](workflow.md) |
| `src/server`  | [`workflow.md`](workflow.md) |

## Vendored guides

Every other guide in this folder is a byte-identical mirror shipped by a dependency or by the
`@orkestrel/scaffold` shared file set. Each documents that package's surface, not anything
sourced in this repository, so none is a spec in the preceding concept index.
