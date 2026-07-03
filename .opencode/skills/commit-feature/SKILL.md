---
name: commit-feature
description: "Generate Conventional Commits-compliant commit messages from staged changes. Follows 50/72 rule, atomicity, and linting."
---

## Workflow
1. **Input**: Receives `git diff --staged` output.
2. **Validation**: Run the relevant per-domain check so linting passes before generating —
   `yarn workspace iot-contracts run validate-all` for `contracts/`, `yarn workspace ui run check` for
   `ui/`. The same gates run in the `pre-commit` hook.
3. **Generation**: Produces a commit message adhering to Conventional Commits, 50/72 rule, and atomicity.
4. **Commit**: Attempts `git commit -m "<generated_message>"`.
5. **Linting**: Husky/Commitlint validates the message. If rejected, regenerates or escalates.

## Rules
- **Atomicity**: Reject multi-logical changes. Ask user to split staging area.
- **Types**: `feat`, `fix`, `docs`, `style`, `refactor`, `chore`, `test` only. (`test` is required —
  the `@esp32` / `@ui` §5 commit plans emit `test(...)` commits.)
- **Formatting**:
  - Title: `<type>(<scope>): <description>` (≤50 chars, lowercase, no period).
  - Body: Wrapped at 72 chars, hyphenated lists, backticks for code symbols.
  - No Markdown headers/bold/hyperlinks.
- **Validation**: Run the per-domain check (step 2) before generation.

## Integration
Invoked by `@main` as workflow step 6 (post-implementation) — see `main.md`. Each `implement-feature`
§5 commit is created through this skill so the subject is the intended Conventional-Commit message.