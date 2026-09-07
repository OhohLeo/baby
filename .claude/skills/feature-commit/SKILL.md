---
name: feature-commit
description: Step `commit` of the baby blackboard feature workflow — turn staged changes into a Conventional Commits message that passes commitlint. Invoked by /feature commit and by feature-implement for each §5 item.
---
# Feature — commit

## Workflow
1. Read the staged changes (`git diff --staged`). If they mix several logical changes, stop and ask for the staging area to be split — one commit, one change.
2. Run the gate for the domains touched, before writing the message: `yarn workspace iot-contracts run validate-all` for `contracts/`, `cd ui && yarn run check` for `ui/`, `cd esp32-s3 && ./test.sh lint && ./test.sh unit` for `esp32-s3/`. The first two also run in the pre-commit hook.
3. Write the message:
   - subject `<type>(<scope>): <description>` — ≤50 chars, lowercase, no trailing period;
   - body wrapped at 72 chars, hyphenated lists, backticks for code symbols;
   - no Markdown headings, bold or links.
   Types: `feat`, `fix`, `docs`, `style`, `refactor`, `chore`, `test` only — `test` is required, the §5 commit plans emit `test(...)` commits.
4. `git commit`. Husky/commitlint validates the message; on rejection, rewrite it rather than bypassing the hook.

When invoked from `feature-implement`, the §5 item's subject is the intended message.

Once the branch is merged into `main`, `./worktree.sh remove <feature-name>` frees the worktree.
Never automatic — it refuses on uncommitted or unmerged work, and that refusal is the point.
