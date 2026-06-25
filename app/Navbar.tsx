"use client"

import Link from "next/link"

// Mirrors the real dashboard nav menu: a persistent bar of prefetched <Link>s rendered
// on every page (including the schedule page). The "/staff" link here is the suspect —
// its prefetch on the schedule page is a candidate trigger for the spurious bounce back
// to /staff.
export function Navbar(): JSX.Element {
    return (
        <nav data-testid="navbar" style={{ display: "flex", gap: 12, padding: 8, borderBottom: "1px solid #ccc" }}>
            <Link href="/dashboard" data-testid="nav-dashboard">
                Расписание
            </Link>
            <Link href="/staff" data-testid="nav-staff">
                Персонал
            </Link>
            <Link href="/" data-testid="nav-home">
                Home
            </Link>
        </nav>
    )
}
