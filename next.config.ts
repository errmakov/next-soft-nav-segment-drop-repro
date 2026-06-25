import type { NextConfig } from "next"

const nextConfig: NextConfig = {
    // Mirror the real app: nothing exotic. Default Turbopack/RSC behaviour.
    //
    // The bug is a production runtime race, not a type problem. We skip
    // type-checking during `next build` only so React 19's removal of the global
    // `JSX` namespace (the `JSX.Element` return annotations in this repo) cannot
    // block the production build that the sampler measures.
    typescript: { ignoreBuildErrors: true },
}

export default nextConfig
