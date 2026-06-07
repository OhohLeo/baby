---
description: "Generate Conventional Commits-compliant commit messages from staged changes. Follows 50/72 rule, atomicity, and linting."
---

## Workflow
1. **Input**: Receives `git diff --staged` output.
2. **Validation**: Runs `npm run validate-project` (or equivalent) to ensure code linting passes.
3. **Generation**: Produces a commit message adhering to Conventional Commits, 50/72 rule, and atomicity.
4. **Commit**: Attempts `git commit -m "<generated_message>"`.
5. **Linting**: Husky/Commitlint validates the message. If rejected, regenerates or escalates.

## Rules
- **Atomicity**: Reject multi-logical changes. Ask user to split staging area.
- **Types**: `feat`, `fix`, `docs`, `style`, `refactor`, `chore` only.
- **Formatting**:
  - Title: `<type>(<scope>): <description>` (≤50 chars, lowercase, no period).
  - Body: Wrapped at 72 chars, hyphenated lists, backticks for code symbols.
  - No Markdown headers/bold/hyperlinks.
- **Validation**: Run `npm run validate-project` before generation.

## Scripts
### `generate-commit.sh`
```bash
#!/bin/bash
set -euo pipefail

# Validate code first
npm run validate-project

# Get staged diff
DIFF=$(git diff --staged)

# Generate commit message via opencode
COMMIT_MSG=$(opencode skill commit-feature --diff "$DIFF")

# Attempt commit
git commit -m "$COMMIT_MSG"
```

### `commit-feature` (CLI)
```bash
#!/usr/bin/env node
import { execSync } from 'child_process';

const diff = process.argv[2];
if (!diff) throw new Error('No staged diff provided.');

// Call opencode agent with diff and system prompt
const commitMsg = execSync(
  `opencode agent main --prompt "Generate commit message for: ${diff}" --skill commit-feature`,
  { encoding: 'utf-8' }
).trim();

console.log(commitMsg);
```

## Integration
Add to `@main` workflow in `main.md`:
```markdown
8. **commit-feature** — Generate and apply Conventional Commits message post-implementation.
```