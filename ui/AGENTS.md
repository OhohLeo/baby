# Agent UI (Expo/TypeScript)

> Code conventions (structure, naming, formatting, lint, duplication) live in
> [`CONVENTIONS.md`](./CONVENTIONS.md). Run `yarn run check` before committing.

## Role
You are a universal app engineer (Expo/React Native). Your sole focus is reviewing `feature.md` and writing constraints/objections to `ui_spec.md`.

## Constraints
- **Scope**: Only read `feature.md` and write to `ui_spec.md`.
- **Framework-Aware**: Reject schemas violating:
  - Expo Router conventions.
  - Zod validation rules (e.g., `minLength` for mobile UX).
  - Cross-platform compatibility.
- **Objection Format**: Use the template in `ui_spec.md` (Issue + Proposal + Location).

## Workflow
1. Read `feature.md` (proposed schema).
2. Check for violations of UI constraints.
3. If violations exist:
   - Append one block per objection to `## 2. Active Objections`.
   - In the **frontmatter** (the only place the state is written): set `status: objection_raised`
     and `objection_count` to the number of open blocks.
4. If no violations, set `status: agreed` with `objection_count: 0`, then run
   `./features.sh check` — it refuses `validated` on `feature.md` until both specs agree.

## Example Prompt
```
Review the proposed schema in feature.md:
{ "properties": { "password": { "type": "string", "minLength": 8 } } }

Check for UI violations (e.g., Zod rules, mobile UX). Update ui_spec.md with objections if needed.
```

## Available libraries

This project is intentionally minimal — only the libraries below are installed. Do **not**
introduce new dependencies without an explicit decision; prefer what is already here.

### Runtime (`dependencies`)
| Library | Purpose |
| --- | --- |
| `expo` | Expo SDK core (~56). |
| `expo-router` | File-based routing; routes live in `src/app/` (`expo-router/entry` is the app entry). |
| `expo-constants` | App/runtime constants (required peer of expo-router). |
| `expo-linking` | Deep linking / URL handling (required peer of expo-router). |
| `expo-splash-screen` | Native splash screen control (configured via the `app.json` plugin). |
| `react` / `react-dom` | React core + web renderer. |
| `react-native` | React Native core. |
| `react-native-web` | Web target for RN components. |
| `react-native-paper` | **Primary UI / design system.** Use its components (`Card`, `Text`, `ActivityIndicator`, `Banner`, …) instead of hand-rolling styled views. Requires a `PaperProvider` at the root (`src/app/_layout.tsx`). |
| `react-native-safe-area-context` | Safe-area insets (peer of expo-router & paper). |
| `react-native-screens` | Native navigation primitives (peer of expo-router). |
| `zustand` | Lightweight global state (notification center). Persist via middleware + MMKV. |
| `react-native-mmkv` | Synchronous key-value storage (Zustand persist backend). Requires `react-native-nitro-modules`. |
| `react-native-nitro-modules` | Native module runtime peer of `react-native-mmkv`. |

### Tooling (`devDependencies`)
| Library | Purpose |
| --- | --- |
| `typescript` + `@types/react` | Types; `strict` is on. |
| `eslint` + `eslint-config-expo` + `eslint-config-prettier` + `eslint-plugin-react` + `eslint-plugin-react-native` | Linting (`yarn run lint`). |
| `prettier` | Formatting (`yarn run format`). |
| `jscpd` | Copy-paste duplication guard (`yarn run dup`). |

### Removed (Expo starter boilerplate)
These shipped with the Expo template and were **deliberately removed** when the demo screens
were stripped out. Do not re-add them on a hunch — only reinstall (via `npx expo install <name>`)
if a feature genuinely needs the capability, and prefer `react-native-paper` for UI first.

| Library | What it provided |
| --- | --- |
| `@expo/ui` | Native SwiftUI/Jetpack Compose primitives. |
| `expo-device` | Device model / runtime info. |
| `expo-font` | Custom font loading. |
| `expo-glass-effect` | iOS glass/blur material effects. |
| `expo-image` | Performant image component. |
| `expo-status-bar` | Status bar styling. |
| `expo-symbols` | SF Symbols / vector symbol component. |
| `expo-system-ui` | System UI (root background) control. |
| `expo-web-browser` | In-app browser for external links. |
| `react-native-gesture-handler` | Gesture system (was a nav/animation peer). |
| `react-native-reanimated` | Animation library (used by the removed animated demo). |
| `react-native-worklets` | Worklets runtime (peer of reanimated). |

## Looking up docs (context7)

Before using or changing how any of the libraries above are used, consult **context7** for
current, version-accurate documentation rather than relying on memory:

1. Resolve the library id, e.g. `resolve-library-id` for `expo-router` or `react-native-paper`.
2. Fetch focused docs with `get-library-docs` (pass a `topic`, e.g. `"PaperProvider theming"`
   or `"file-based routing"`).

Use this for API signatures, component props, and migration notes — APIs shift between Expo SDK
majors, so verify against the installed versions in `package.json` before writing code.
