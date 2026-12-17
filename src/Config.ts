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
    // How a camera that is off or unreachable appears in the Home app: "image" (default, a steady
    // picture that looks like HomeKit's No Response tile) or "noResponse" (HomeKit's own message,
    // which can flicker). "greyImage" is the old name for "image".
    offlineSnapshot?: 'image' | 'noResponse' | 'greyImage',
    // Report a camera that is off to HomeKit as unreachable ("No Response" that stays), by failing
    // reads of its motion sensor (default true).
    offlineNoResponse?: boolean,

    // ---- Google Home camera on/off (optional). Needs a refresh token for the Google Home API,
    // created with the same OAuth client as the SDM plugin (see the README).
    homeRefreshToken?: string,
    homeClientId?: string,
    homeClientSecret?: string,
    // Restrict to one Google Home (structure) id; leave empty to use whatever Google allows.
    homeStructureId?: string,
    // Seconds between reads of each camera's on/off state (default 60, minimum 15).
    homePollSeconds?: number,
    // Set false to turn the Google Home control off while keeping the token in the config.
    homeControl?: boolean,
    // Add an on/off switch tile per camera in the Home app (default true while Google Home control is on).
    homeSwitch?: boolean,
    // Show a camera that is switched off as "No Response" in the Home app (default true).
    // false keeps it a plain grey tile that HomeKit labels itself.
    homeOffAsNoResponse?: boolean,
    // Manual name matching: SDM device id (last part of its name) -> name in the Google Home app.
    homeCameraNames?: Record<string, string>
}
