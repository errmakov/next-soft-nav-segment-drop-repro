import { expect, Page, test } from "@playwright/test"

// Reproduces the RESIDUAL bug (not the URL-commit/bounce the old nav.spec measured):
// a PURE soft-nav (Link click) commits the URL but the destination PAGE SEGMENT does not
// render. Two shapes, mirroring the real app's failure snapshots:
//   Signature A: URL is /staff but <main> still shows the previous page (dashboard) — stale.
//   Signature B: the staff/[id] layout renders (selector/tabs) but the schedule child is empty.
// Matches vercel/next.js#86151 + #94170 (loading.tsx/Suspense-enabled, production-only,
// intermittent). Set NO_LOADING=1 to delete-equivalent test the workaround (see runner).

const ITER = Number(process.env.ITER ?? 40)
const PROBE = Number(process.env.PROBE ?? 5000) // generous: a real drop is terminal, a slow load is not

// Optional network throttling (THROTTLE=fast4g|slow4g|off, default off).
// The reload mechanism below reproduces the drop deterministically WITHOUT any
// throttling, so it is off by default. The knob is kept because the OP of
// vercel/next.js#86151 notes the race is timing-sensitive ("Fast 4G" almost
// always, "Slow 4G" never), and this lets you reproduce that observation.
// Applied client-side via CDP, so no rebuild is needed.
const THROTTLE = (process.env.THROTTLE ?? "off").toLowerCase()
type NetPreset = { downloadThroughput: number; uploadThroughput: number; latency: number }
const NET_PRESETS: Record<string, NetPreset | null> = {
    off: null,
    fast4g: { downloadThroughput: (4 * 1024 * 1024) / 8, uploadThroughput: (3 * 1024 * 1024) / 8, latency: 20 },
    slow4g: { downloadThroughput: (400 * 1024) / 8, uploadThroughput: (400 * 1024) / 8, latency: 400 },
}

// RELOAD=1 (default): hard-reload the source page before each attempt, recreating
// the cold-start window where CompanyProvider's slow Server Actions are in-flight
// during the boundary-gated navigation. This is how the upstream repro reproduces
// reliably ("after a reload it gets stuck again"). RELOAD=0 keeps a single
// long-lived session and measures the much rarer in-session residual instead.
const RELOAD = (process.env.RELOAD ?? "1") === "1"

async function appears(page: Page, testid: string, timeout = PROBE): Promise<boolean> {
    return page
        .getByTestId(testid)
        .first()
        .waitFor({ state: "visible", timeout })
        .then(() => true)
        .catch(() => false)
}
async function shown(page: Page, testid: string): Promise<boolean> {
    return page
        .getByTestId(testid)
        .first()
        .isVisible()
        .catch(() => false)
}

test("pure soft-nav segment-drop sampler (prod)", async ({ page }) => {
    test.setTimeout(20 * 60 * 1000)
    const consoleErrors: string[] = []
    page.on("console", (m) => {
        if (m.type() === "error") consoleErrors.push(m.text())
    })

    const preset = THROTTLE in NET_PRESETS ? NET_PRESETS[THROTTLE] : NET_PRESETS.fast4g
    if (preset) {
        const client = await page.context().newCDPSession(page)
        await client.send("Network.enable")
        await client.send("Network.emulateNetworkConditions", { offline: false, ...preset })
    }
    console.log(`[throttle] ${preset ? THROTTLE : "off"}`)

    await page.goto("/dashboard")
    await expect(page.getByTestId("dashboard-content")).toBeVisible()

    const res = { staffOk: 0, staffDrop: 0, schedOk: 0, schedDrop: 0 }
    const drops: string[] = []

    for (let i = 0; i < ITER; i++) {
        const idx = i % 12

        if (RELOAD && i > 0) {
            // Hard reload: remount CompanyProvider so its slow Server Actions are
            // freshly in-flight for the boundary-gated nav that follows.
            await page.goto("/dashboard")
            await expect(page.getByTestId("dashboard-content")).toBeVisible()
        }

        // ---- soft-nav: dashboard -> /staff  (Signature A target) ----
        await page.getByTestId("nav-staff").click()
        const urlStaff = await page
            .waitForURL(/\/staff$/, { timeout: PROBE })
            .then(() => true)
            .catch(() => false)
        if (await appears(page, "staff-table")) {
            res.staffOk++
        } else {
            res.staffDrop++
            const stale = await shown(page, "dashboard-content")
            const loading = (await shown(page, "table-loading")) || (await shown(page, "query-loading"))
            const cls = !urlStaff
                ? "url-not-committed"
                : stale
                  ? "SIG-A stale(dashboard@/staff)"
                  : loading
                    ? "stuck-loading"
                    : "empty"
            drops.push(`#${i} STAFF-DROP cls=${cls} url=${page.url()} err=${consoleErrors.slice(-2).join("|")}`)
        }

        // ---- soft-nav: /staff -> /staff/[id]/schedule  (Signature B target) ----
        const link = page.getByTestId("staff-schedule").nth(idx)
        if (await link.waitFor({ state: "visible", timeout: PROBE }).then(() => true).catch(() => false)) {
            await link.click()
            const urlSched = await page
                .waitForURL(/\/staff\/\d+\/schedule/, { timeout: PROBE })
                .then(() => true)
                .catch(() => false)
            if (await appears(page, "schedule-content")) {
                res.schedOk++
            } else {
                res.schedDrop++
                const staffStale = await shown(page, "staff-table")
                const skel = await shown(page, "schedule-skeleton")
                const layout = await shown(page, "staff-layout")
                const cls = !urlSched
                    ? "url-not-committed"
                    : staffStale
                      ? "SIG-A stale(staff@schedule)"
                      : skel
                        ? "stuck-skeleton"
                        : layout
                          ? "SIG-B layout-chrome+empty-child"
                          : "empty"
                drops.push(`#${i} SCHED-DROP cls=${cls} url=${page.url()} err=${consoleErrors.slice(-2).join("|")}`)
            }
        }

        if (!RELOAD) {
            // In-session mode: soft-nav back to dashboard to start the next cycle.
            await page.getByTestId("nav-dashboard").click()
            await page.waitForURL(/\/dashboard$/, { timeout: PROBE }).catch(() => {})
        }
    }

    console.log(`\n=== SEGMENT-DROP SAMPLE  ITER=${ITER}  NO_LOADING=${process.env.NO_LOADING ?? "0"} ===`)
    console.log(`staff arrivals : ok=${res.staffOk} drop=${res.staffDrop}`)
    console.log(`sched arrivals : ok=${res.schedOk} drop=${res.schedDrop}`)
    const total = res.staffOk + res.staffDrop + res.schedOk + res.schedDrop
    const dropped = res.staffDrop + res.schedDrop
    console.log(`TOTAL navs=${total} drops=${dropped} (${((100 * dropped) / total).toFixed(1)}%)`)
    drops.forEach((d) => console.log("  " + d))

    expect(true).toBe(true) // measurement only; never hard-fail
})
