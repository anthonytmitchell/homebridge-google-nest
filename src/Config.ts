export type Config = {
    clientId: string,
    clientSecret: string,
    projectId: string,
    refreshToken: string,
    subscriptionId: string,
    gcpProjectId?: string,
    vEncoder?: string,
    showFan?: boolean,
    fanDuration?: number,
    analyzeDuration?: number,
    probeSize?: number,
    // Seconds between cached snapshot frames while a live view is open. 0 disables snapshot caching.
    snapshotInterval?: number,
    // Refresh the cached snapshot from a short stream when motion is detected (default true).
    snapshotOnMotion?: boolean,
    // Minimum seconds between motion-triggered refreshes (default 300).
    snapshotMotionCooldown?: number,
    // Minutes between background checks that refresh each camera's snapshot and notice cameras
    // that were turned off or on (default 30, 0 = only check once at startup).
    snapshotRefreshMinutes?: number,
    // How a camera that is off appears in the Home app: "noResponse" (HomeKit's own message,
    // default) or "greyImage" (a plain grey tile).
    offlineSnapshot?: 'noResponse' | 'greyImage',
    // Report a camera that is off to HomeKit as unreachable ("No Response" that stays), by failing
    // reads of its motion sensor (default true).
    offlineNoResponse?: boolean
}
