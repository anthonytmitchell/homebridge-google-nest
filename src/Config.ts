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
    snapshotMotionCooldown?: number
}
