# UI conventions (Expo / React Native + TypeScript)

These conventions are **enforced by tooling** — ESLint, Prettier, `tsc` and jscpd are the source
of truth. Run `yarn run check` before committing; the repo's `.githooks/pre-commit` runs the same
gate automatically when `ui/` files are staged.

## Project structure

```
src/
├── app/         expo-router routes (file == route); _layout.tsx defines navigators
├── components/  reusable presentational components
├── hooks/       use* hooks
├── constants/   static values (theme, config)
└── global.css
```

Platform variants use Metro's suffix resolution: `name.tsx` (default / native) alongside
`name.web.tsx` (web). Keep the two in sync — shared logic should be extracted, not duplicated
(jscpd guards this).

## Naming

- **Files**: kebab-case — `app-tabs.tsx`, `use-theme.ts`, `themed-view.tsx`.
- **Components**: PascalCase exports.
- **Hooks**: `use*` prefix.

## Imports

Use the path aliases from `tsconfig.json` instead of deep relative paths:

- `@/*` → `src/*`
- `@/assets/*` → `assets/*`

## TypeScript

`strict` is on. Type all exported functions/components; avoid `any` — prefer `unknown` plus
narrowing, or a precise type.

## Formatting & lint

- **Prettier** (`.prettierrc.json`): single quotes, semicolons, trailing commas, 100-col width.
  `yarn run format` to fix, `yarn run format:check` to verify.
- **ESLint** (`eslint.config.js`): `eslint-config-expo` base; `eslint-config-prettier` last so
  formatting rules never conflict. `yarn run lint` / `yarn run lint:fix`.

## Duplication

`yarn run dup` (jscpd, `.jscpd.json`) fails when copy-paste duplication in `src/` exceeds the
threshold. Extract shared code rather than copying. Platform-variant files (`*.web.tsx`,
`*.ios.tsx`, `*.android.tsx`) are exempt — they intentionally mirror their counterpart's
structure, so their inherent overlap is not flagged.

## Dead code

`yarn run knip` (knip, `knip.json`) reports unused files, exports, types and dependencies. The
commit gate runs the narrower `yarn run knip:files` (`knip --include files`) — it fails on files
that nothing imports, which is high-signal with no false positives. Run the full `yarn run knip`
periodically to catch unused exports and dependencies too.

## One command

`yarn run check` = `format:check` + `lint` + `typecheck` + `dup` + `knip:files`.

## Typed routes

`expo-router` generates the route union into `ui/.expo/types/router.d.ts`, which is gitignored and
written by the dev server. Add a screen under `src/app/` without running `expo start` since, and
`typecheck` reports a phantom error — `router.replace('/library')` "not assignable" while the file
plainly exists. The code is fine; the cache is stale. Regenerate it by starting the dev server once
(`yarn start`, then stop it). CI never sees this: `.expo` is excluded from the Docker context, so
the union is absent there and the type falls back to permissive.
