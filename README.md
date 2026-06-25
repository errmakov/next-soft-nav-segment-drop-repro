# Next.js soft-navigation segment drop — `loading.tsx` + an in-flight Server Action

Minimal, **deterministic** reproduction for
**[vercel/next.js#86151](https://github.com/vercel/next.js/issues/86151)**
("`loading.js` sometimes causes soft-navigation to get stuck and not render the new page,
despite receiving it from the server"), including the DOM signature described in the
auto-closed **[#94170](https://github.com/vercel/next.js/issues/94170)** (`$RC` Suspense
swap silently no-ops; resolved content left in a hidden `<div>`).

> **Status:** reproduces on **`next@16.2.9` + `react@19.2.7`** at ~100% and on
> **`next@16.3.0-canary.67`** at ~95% (the canary additionally logs
> `⨯ Error: The destination stream closed early.` server-side). Still open, no upstream fix.

## TL;DR

On a **client-side (soft) navigation** to a route that has a `loading.tsx` / `<Suspense>`
boundary on its path, **while a Server Action is resolving**, the URL commits but the
**destination page segment never renders**. No skeleton resolves, no error boundary fires —
the user is left on stale or empty content and has to navigate again to recover.

The RSC payload for the destination arrives correctly; the resolved markup is sitting
**server-rendered in a hidden `<div id="S:N" hidden>`** and is never swapped in.

This reproduction observes the failure as **Signature A**: the URL moves to
`/staff/[id]/schedule`, the segment never renders, and the navigation bounces back to
`/staff` with the previous page still mounted. (The real app that motivated this also sees
**Signature B** — the `[id]` layout chrome renders but its `{children}` segment is empty.)

## The bug needs TWO ingredients (factorially isolated)

1. **A `loading.tsx` / `<Suspense>` boundary on the path.** This is the counterintuitive
   part: the boundary is what *enables* the bug. Remove it and the drop disappears entirely.
2. **A Server Action resolving during the boundary-gated navigation.** Here that is
   `CompanyProvider`'s slow fetch-on-mount actions (`getServices` 800 ms / `getCompanyProfile`
   600 ms), still in flight when the schedule link is clicked shortly after a page load.

| `loading.tsx` boundary | Server Action in-flight during the nav | drops (per attempt) |
| --- | --- | --- |
| **ON** | **ON** (reload before each attempt) | **~100 %** (30/30) |
| **OFF** | ON (reload before each attempt) | **0 %** (0/30) |
| ON | only at cold start (one long session, no reload) | ~0.4 % (1/240) |

The boundary is the gate: with it ON the drop is ~100 %, with it OFF it is 0 %. The Server
Action only overlaps the navigation right after a fresh load, so **reloading before each
attempt makes the drop deterministic** — which is exactly how the upstream repro reproduces
("after a full page reload it gets stuck again on the first navigation"). In one long-lived
session the overlap exists only once, so the in-session residual is ~0.4 %.

## To Reproduce

Requires Node 20+ and a Chromium for Playwright (`npx playwright install chromium`).

```bash
npm install
npm run repro       # = PROD=1 ITER=25 playwright test segment-drop
```

`npm run repro` builds the app in **production mode** (`next build && next start` on
`:3100` — the bug does not appear in `next dev`), then, for each attempt:

```
hard-load /dashboard  ->  Link click /staff  ->  Link click /staff/[id]/schedule
```

and counts attempts where the schedule segment failed to render within a generous 5 s probe
(a real drop is terminal; a slow load is not). Observed output:

```
=== SEGMENT-DROP SAMPLE  ITER=25 ===
staff arrivals : ok=25 drop=0
sched arrivals : ok=0  drop=25
TOTAL navs=50 drops=25 (50.0%)
  #0  SCHED-DROP cls=SIG-A stale(staff@schedule) url=http://localhost:3100/staff
  #1  SCHED-DROP cls=SIG-A stale(staff@schedule) url=http://localhost:3100/staff
  ... (every schedule navigation drops)
```

i.e. **every** `staff -> schedule` navigation drops; the `staff` navigations (no boundary on
that path) all succeed.

### Reproduce by hand

```bash
npm run build && npm run start
```

1. Open <http://localhost:3100/dashboard>.
2. **Immediately** click **Персонал** (→ `/staff`), then a row's 📅 link
   (→ `/staff/[id]/schedule`) — quickly, while the page just loaded.
3. The URL flips to the schedule route but the segment never renders and you bounce back to
   `/staff`. Reload and repeat — it happens again every time.

### Toggles / knobs

| env | default | effect |
| --- | --- | --- |
| `RELOAD` | `1` | Hard-reload before each attempt (recreates the in-flight-action window). `RELOAD=0` measures the rare in-session residual instead. |
| `ITER` | `25` (`repro`) | Number of attempts. |
| `THROTTLE` | `off` | `fast4g` / `slow4g` emulate Chrome network profiles via CDP. **Not required** — the drop reproduces at 100 % without throttling — but the OP notes the race is timing-sensitive ("Fast 4G" almost always, "Slow 4G" never), so the knob is provided. |
| boundary | on | To toggle ingredient #1, rename `app/staff/[id]/schedule/loading.tsx` and rebuild — the drop rate goes to 0 %. |

## Current vs. expected behavior

- **Expected:** the soft navigation commits *and* the destination segment renders (the
  `loading.tsx` fallback paints, then the resolved content swaps in).
- **Actual:** the URL commits but the segment never renders, even though the server returned
  the correct RSC payload; the navigation bounces back to the previous route.

## The DOM / stream signature (#94170)

On a drop, the boundary opener is emitted as `$~` (postpone) instead of `$?`, and the `$RC`
swap that should move the resolved subtree out of the hidden div no-ops:

```html
<div id="main-content">
  <!--$~-->                         <!-- opener is "$~" (postpone), not "$?" -->
  <template id="B:0"></template>
  <main aria-busy="true">…skeleton…</main>
  <!--/$-->
</div>
…
<div id="S:0" hidden>
  <main>…REAL content, server-rendered, fully ready…</main>   <!-- never swapped in -->
</div>
```

On `16.3.0-canary.67` the same scenario also logs, server-side, repeated
`⨯ Error: The destination stream closed early.` — the server observing that the client
abandoned the RSC stream for the dropped navigation.

The community root-cause hypothesis on #86151 (see @EthicalJobsJesse's comments) is an
**`ActionQueueContext` ↔ `appRouterState` desync**: a resolving Server Action mutates the
action queue mid-navigation, so the navigation's `setState` never propagates. The mutable
action queue lives in
[`app-router-instance.ts`](https://github.com/vercel/next.js/blob/canary/packages/next/src/client/components/app-router-instance.ts);
when a navigation discards a pending action, the discarded branch runs remaining actions but
the in-flight transition promise can be left unresolved.

## Why removing `loading.tsx` is not a usable workaround

Deleting the boundary kills *this* drop, but reintroduces a **worse** failure on
`force-dynamic` routes: without a loading boundary the soft navigation has nothing to commit
to, so the URL stays on the old page for the **full ~1.3 s server render**, and the
transition can be dropped entirely (URL never commits). You also lose streaming/SSR. So you
trade one flake for a worse one.

## What was ruled out

- **Network throttling is not the lever.** The drop reproduces at 100 % with throttling
  fully off; emulating Fast 4G does not change the rate.
- **Render bulk is not the lever.** Inflating the destination payload/render time
  (mogzol-style `GARBAGE_ITEMS`) did not change the rate; it was removed from this repro.
- **More client churn does not help — it can hide it.** Re-firing the provider's Server
  Actions on every navigation drove the drop to 0 %.
- The decisive variables are exactly the two factorial ingredients above: the **boundary**
  and a **Server Action resolving inside the boundary-gated navigation window**.
- **Canary does not fix it.** `16.3.0-canary.67` reproduces (~95 %).

## Environment

```
next:      16.2.9   (also reproduces on 16.3.0-canary.67)
react:     19.2.7
react-dom: 19.2.7
node:      20+
mode:      production (next build && next start) — does NOT reproduce in dev
```

## Project shape

A deliberately small app that mirrors a real route's structure so the bug isolates cleanly.
All data is synthetic and in-memory (`app/actions.ts`) — no database, no real data.

| File | Role in the repro |
| --- | --- |
| `app/layout.tsx` | Root layout: persistent prefetching `Navbar` + `Providers`. |
| `app/providers.tsx` | `CompanyProvider`: fires slow fetch-on-mount Server Actions (`getCompanyProfile` 600 ms / `getServices` 800 ms) — the Server Action still in-flight during the navigation. |
| `app/dashboard/page.tsx` | `force-dynamic` page you soft-navigate **from**. |
| `app/dashboard/DashboardContent.tsx` | Client component with a trailing slow Server Action in flight when you click away. |
| `app/staff/page.tsx` | `force-dynamic` `/staff` list (no boundary on this path → never drops). |
| `app/staff/StaffTable.tsx` | React Query table (`refetchOnMount: "always"`) — rows arrive after hydration. |
| `app/staff/[id]/layout.tsx` | Intermediate `force-dynamic` layout (selector + tabs). |
| `app/staff/[id]/schedule/loading.tsx` | **The Suspense boundary — the necessary trigger.** Rename it and the drop rate goes to 0 %. |
| `app/staff/[id]/schedule/page.tsx` | `force-dynamic` destination segment (~1.2 s of server awaits) that drops. |
| `app/staff/[id]/schedule/ScheduleManager.tsx` | Skeleton-gated client manager + a post-nav Server-Action storm (adjacent-week preloads + a debounced validation). |
| `tests/segment-drop.spec.ts` | The sampler (knobs: `RELOAD`, `ITER`, `THROTTLE`). Soft-nav + in-flight Server Action; counts and classifies drops. |
| `tests/nav.spec.ts` | Earlier spec for the "URL never commits / spurious bounce" failure (the no-boundary failure mode). |

## License

MIT — see [LICENSE](./LICENSE).
