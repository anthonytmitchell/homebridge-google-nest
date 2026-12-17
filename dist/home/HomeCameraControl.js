"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.HomeCameraControl = void 0;
const HomeMcpClient_1 = require("./HomeMcpClient");
/**
 * Keeps each camera's on/off state in sync with Google Home and lets HomeKit switch cameras.
 *
 * - Matches every SDM camera to its Google Home camera by name (see matchName).
 * - Polls Google Home for each camera's streaming state and connectivity.
 * - Gives each matched Camera a setHomePower() that sends the on/off command.
 *
 * Needs a Google Home refresh token in the plugin config (homeRefreshToken). Without one this
 * class does nothing and the plugin behaves exactly as before.
 */
class HomeCameraControl {
    constructor(log, config, cameras) {
        this.log = log;
        this.config = config;
        // Google Home camera id/type by display name, refreshed on every poll (ids can change).
        this.latest = new Map();
        this.pausedUntil = 0;
        this.lastErrorLog = 0;
        this.polling = false;
        this.matched = false;
        this.cameras = cameras;
        this.client = new HomeMcpClient_1.HomeMcpClient(config.homeClientId || config.clientId, config.homeClientSecret || config.clientSecret, config.homeRefreshToken, config.homeStructureId || undefined);
    }
    /** True when the config has what is needed to talk to Google Home. */
    static isConfigured(config) {
        return !!config.homeRefreshToken && config.homeControl !== false;
    }
    start() {
        this.log.info(`Google Home camera control enabled for ${this.cameras.length} camera(s).`);
        for (const camera of this.cameras) {
            camera.setHomePower = (on) => this.setPower(camera, on);
            camera.homeOffAsNoResponse = this.config.homeOffAsNoResponse !== false;
            camera.homeStatePending = true;
        }
        this.schedule(2000);
    }
    stop() {
        if (this.timer)
            clearTimeout(this.timer);
        this.timer = undefined;
    }
    pollIntervalMs() {
        var _a;
        const seconds = Math.max(HomeCameraControl.MIN_POLL_SECONDS, (_a = this.config.homePollSeconds) !== null && _a !== void 0 ? _a : HomeCameraControl.DEFAULT_POLL_SECONDS);
        return seconds * 1000;
    }
    schedule(delayMs) {
        var _a, _b;
        if (this.timer)
            clearTimeout(this.timer);
        this.timer = setTimeout(() => {
            this.poll().finally(() => this.schedule(this.pollIntervalMs()));
        }, delayMs);
        (_b = (_a = this.timer).unref) === null || _b === void 0 ? void 0 : _b.call(_a);
    }
    logErrorThrottled(message) {
        if (Date.now() - this.lastErrorLog < HomeCameraControl.ERROR_LOG_INTERVAL_MS)
            return;
        this.lastErrorLog = Date.now();
        this.log.error(message);
    }
    async poll() {
        var _a;
        if (this.polling || Date.now() < this.pausedUntil)
            return;
        this.polling = true;
        try {
            const states = await this.client.getCameraStates();
            this.latest.clear();
            for (const state of states)
                this.latest.set(state.displayName, state);
            this.apply(states);
        }
        catch (error) {
            if (error === null || error === void 0 ? void 0 : error.rateLimited)
                this.pausedUntil = Date.now() + HomeCameraControl.RATE_LIMIT_PAUSE_MS;
            this.logErrorThrottled(`Google Home camera control: ${(_a = error === null || error === void 0 ? void 0 : error.message) !== null && _a !== void 0 ? _a : error}`);
        }
        finally {
            this.polling = false;
            // After the first attempt (success or not), stop holding snapshot requests back.
            for (const camera of this.cameras)
                camera.homeStatePending = false;
        }
    }
    // Matching is done once states are first read, then reused (names rarely change).
    apply(states) {
        if (!this.matched) {
            this.matchAll(states);
            this.matched = true;
        }
        for (const camera of this.cameras) {
            if (!camera.homeName)
                continue;
            const state = this.latest.get(camera.homeName);
            if (!state)
                continue;
            camera.homeControlActive = true;
            camera.homeConnectivity = state.connectivity;
            if (state.on === undefined)
                continue;
            // Just after a command, Google may still report the old state for a few seconds.
            const settling = Date.now() - camera.homePowerCommandedAt < HomeCameraControl.SETTLE_MS;
            if (settling && state.on !== camera.homePowerOn)
                continue;
            const previous = camera.homePowerOn;
            camera.updateHomePower(state.on);
            if (previous !== undefined && previous !== state.on) {
                this.log.info(`Camera was turned ${state.on ? 'on' : 'off'}.`, camera.getDisplayName());
            }
        }
    }
    static normalize(name) {
        return name.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    }
    matchAll(states) {
        var _a, _b, _c, _d;
        const overrides = (_a = this.config.homeCameraNames) !== null && _a !== void 0 ? _a : {};
        const byName = new Map();
        for (const state of states) {
            const key = HomeCameraControl.normalize(state.displayName);
            byName.set(key, [...((_b = byName.get(key)) !== null && _b !== void 0 ? _b : []), state]);
        }
        const claimed = new Set();
        for (const camera of this.cameras) {
            const sdmId = (_c = camera.getName().split('/').pop()) !== null && _c !== void 0 ? _c : camera.getName();
            const label = camera.getDisplayName();
            let wanted = overrides[sdmId];
            let candidates;
            if (wanted) {
                candidates = [wanted];
            }
            else {
                const room = camera.getRoomName();
                candidates = [camera.getCustomName(), camera.getDisplayName(), room ? room + ' camera' : undefined]
                    .filter((n) => !!n);
            }
            let found;
            for (const candidate of candidates) {
                const hits = (_d = byName.get(HomeCameraControl.normalize(candidate))) !== null && _d !== void 0 ? _d : [];
                const free = hits.filter(h => !claimed.has(h.displayName));
                if (free.length === 1) {
                    found = free[0];
                    break;
                }
            }
            if (found) {
                claimed.add(found.displayName);
                camera.homeName = found.displayName;
                // The id tail tells apart cameras that share a name (e.g. two "Garage Camera" accessories).
                this.log.info(`Matched to Google Home camera "${found.displayName}" (SDM device ...${sdmId.slice(-6)}).`, label);
            }
            else {
                this.log.warn(`No unique Google Home camera matches this one. To fix, add to "homeCameraNames" in the plugin settings: "${sdmId}": "<name shown in the Google Home app>". Google Home cameras seen: ${states.map(s => '"' + s.displayName + '"').join(', ')}.`, label);
            }
        }
    }
    async setPower(camera, on) {
        if (!camera.homeName)
            throw new Error('This camera is not matched to a Google Home camera.');
        let target = this.latest.get(camera.homeName);
        if (!target) {
            await this.poll();
            target = this.latest.get(camera.homeName);
        }
        if (!target)
            throw new Error('Google Home does not list this camera.');
        try {
            await this.client.setCameraOn(target, on);
        }
        catch (error) {
            // Ids can change; refresh once and retry before giving up.
            await this.poll();
            const fresh = this.latest.get(camera.homeName);
            if (!fresh)
                throw error;
            await this.client.setCameraOn(fresh, on);
        }
        this.log.info(`Camera turned ${on ? 'on' : 'off'} from HomeKit.`, camera.getDisplayName());
        camera.homePowerCommandedAt = Date.now();
        camera.updateHomePower(on);
        // Confirm with Google once the camera has had time to change state.
        this.schedule(HomeCameraControl.SETTLE_MS - 3000);
    }
}
exports.HomeCameraControl = HomeCameraControl;
HomeCameraControl.DEFAULT_POLL_SECONDS = 60;
HomeCameraControl.MIN_POLL_SECONDS = 15;
// After sending a command, ignore a poll that still shows the old state for this long.
HomeCameraControl.SETTLE_MS = 15 * 1000;
HomeCameraControl.RATE_LIMIT_PAUSE_MS = 60 * 1000;
HomeCameraControl.ERROR_LOG_INTERVAL_MS = 5 * 60 * 1000;
//# sourceMappingURL=HomeCameraControl.js.map