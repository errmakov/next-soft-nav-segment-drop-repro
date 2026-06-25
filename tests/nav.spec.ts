import { expect, Page, test } from "@playwright/test"

// Reproduces (a) the dropped forward soft-nav and (b) the spurious bounce BACK to /staff.
// Mirrors the real test's history: goto /staff -> click schedule A -> reload -> goto
// /staff -> click schedule B, with a persistent prefetching Navbar present throughout.
// After landing on schedule B we watch for any spurious navigation back to the /staff
// list (which in the real app unmounts the open modal).

const ITERATIONS = Number(process.env.ITER ?? 20)
const COMMIT_TIMEOUT = Number(process.env.COMMIT_TIMEOUT ?? 4000)
const BOUNCE_WATCH_MS = Number(process.env.BOUNCE_WATCH_MS ?? 4000)

async function clickSchedule(page: Page, id: number): Promise<void> {
    const row = page.getByTestId(`staff-row-${id}`)
    await expect(row).toBeVisible()
    const link = row.getByRole("link", { name: /расписание/i })
    await expect(link).toBeVisible()
    await link.click()
}

test("soft-nav to schedule commits and does not bounce back to /staff", async ({ page }) => {
    test.setTimeout(10 * 60 * 1000)
    page.on("console", (m) => console.log(`[browser:${m.type()}] ${m.text()}`))

    const navs: string[] = []
    page.on("framenavigated", (f) => {
        if (f === page.mainFrame()) navs.push(f.url())
    })

    let dropped = 0
    let bounced = 0
    const details: string[] = []

    for (let i = 0; i < ITERATIONS; i++) {
        const a = (i % 12) + 1
        const b = ((i + 1) % 12) + 1

        // History: schedule A -> reload -> goto /staff -> schedule B (mirrors steps #2-#5).
        await page.goto("/staff")
        await clickSchedule(page, a)
        await expect(page)
            .toHaveURL(new RegExp(`/staff/${a}/schedule`), { timeout: COMMIT_TIMEOUT })
            .catch(() => {})
        await page.reload()
        await page.goto("/staff")
        await clickSchedule(page, b)

        let committed = true
        try {
            await expect(page).toHaveURL(new RegExp(`/staff/${b}/schedule`), { timeout: COMMIT_TIMEOUT })
        } catch {
            committed = false
            dropped++
            details.push(`iter#${i}: forward nav to staff#${b} DROPPED, url=${page.url()}`)
        }

        if (committed) {
            // Watch for a spurious bounce back to the /staff list over the window.
            navs.length = 0
            await page.waitForTimeout(BOUNCE_WATCH_MS)
            const leftSchedule = !/\/staff\/\d+\/schedule/.test(page.url())
            const sawStaffList = navs.some((u) => /\/staff(\?|$)/.test(u))
            if (leftSchedule || sawStaffList) {
                bounced++
                details.push(`iter#${i}: staff#${b} BOUNCED -> now ${page.url()} ; navsDuringWatch=[${navs.join(" , ")}]`)
                console.log(`[BOUNCE] ${details[details.length - 1]}`)
            }
        }
    }

    console.log(`\n=== RESULT: dropped=${dropped} bounced=${bounced} / ${ITERATIONS} ===`)
    details.forEach((d) => console.log("  " + d))

    expect(dropped + bounced, `\n${details.join("\n")}`).toBe(0)
})
