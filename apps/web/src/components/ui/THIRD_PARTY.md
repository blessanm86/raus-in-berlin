# Shared component provenance

Popover and Checkbox adapt the official shadcn/ui **base-nova** registry components, retrieved 17 November 2026:

- https://ui.shadcn.com/r/styles/base-nova/popover.json
- https://ui.shadcn.com/r/styles/base-nova/checkbox.json

MIT copyright/permission notice is retained in `shadcn-LICENSE.md`. Underlying runtime behavior comes from pinned `@base-ui/react` (MIT, package licence retained by pnpm).

Adaptations: map presentation to the app's existing scoped semantic tokens instead of introducing a global shadcn theme; expose a portal container to keep explicit light/dark themes; replace the registry's icon placeholder with a geometric check SVG. The composition and Base UI interaction primitives are retained. No paid registry resources, CLI init, alternate overlay engine, calendar replacement, global CSS reset or new icon package.

BLE-234 adopts these wrappers in the production filter-controls island while keeping events outside hydration. The measured four requested JS modules total 134,891 bytes gzip (the prior two-module basic filter was 1,175 bytes gzip); the browser test enforces a 200 KiB gzip ceiling. We own copied wrapper changes and must review upstream changes before updating them.

The date filter additionally adapts the composition from John Polacek's MIT `date-range-picker-for-shadcn` (https://github.com/johnpolacek/date-range-picker-for-shadcn), reviewed 17 November 2026. Its copyright/permission notice is preserved in `../date-filter-prototype/UPSTREAM-LICENSE.md`. Adaptations replace its older Radix/DayPicker 8 integrations and browser-local date arithmetic with current Base UI/DayPicker 10 and Berlin ISO-day helpers, omit comparisons/history presets, and keep typed From/To, presets, draft/apply/cancel and responsive calendar composition. The original segmented DateInput is not copied; native date inputs provide labelled entry. BLE-232 changed the date picker to the shared anchored Base UI Popover with collision-aware positioning and scrollable contents. There is no direct root overflow mutation.

BLE-227 owner refinement removes typed From/To entry and explanatory copy. The current picker keeps calendar/preset selection and Apply/Cancel, with a live selected-range summary and DayPicker month/year navigation. This supersedes the earlier typed-entry adaptation description above; attribution and primitive ownership remain unchanged.

BLE-234 uses pinned `@rsql/parser` 1.6.0 and its `@rsql/ast` dependency (MIT) rather than inventing an expression parser. See `design/decisions/filter-query.md` for the supported RSQL profile and research comparison. No SQL interpreter or server-side query execution is involved.
