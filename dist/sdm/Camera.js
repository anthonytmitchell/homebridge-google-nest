"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    Object.defineProperty(o, k2, { enumerable: true, get: function() { return m[k]; } });
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || function (mod) {
    if (mod && mod.__esModule) return mod;
    var result = {};
    if (mod != null) for (var k in mod) if (k !== "default" && Object.prototype.hasOwnProperty.call(mod, k)) __createBinding(result, mod, k);
    __setModuleDefault(result, mod);
    return result;
};
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.Camera = void 0;
const Device_1 = require("./Device");
const Events = __importStar(require("./Events"));
const Events_1 = require("./Events");
const Commands = __importStar(require("./Commands"));
const axios_1 = __importDefault(require("axios"));
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const lodash_1 = __importDefault(require("lodash"));
const Traits = __importStar(require("./Traits"));
const ApiError_1 = require("./ApiError");
class Camera extends Device_1.Device {
    constructor() {
        super(...arguments);
        this.image = null;
        // Set when Google says "The camera is not available for streaming" (turned off / unreachable).
        this.streamUnavailable = false;
        this.nextStreamAttempt = 0;
        // True once this camera is matched to a Google Home camera and its state is being read.
        this.homeControlActive = false;
        // Show a camera that is switched off as "No Response" in HomeKit (set from the plugin config).
        this.homeOffAsNoResponse = true;
        // True from startup until the first read from Google Home has finished, so a snapshot request
        // right after a restart waits briefly instead of showing a picture from before the camera was turned off.
        this.homeStatePending = false;
        // When HomeKit (or the power switch) last sent an on/off command, so a poll that still shows the
        // old state a moment later does not flip the switch back.
        this.homePowerCommandedAt = 0;
        this.homePowerListeners = [];
    }
    getDisplayName() {
        return this.displayName ? this.displayName + ' Camera' : 'Unknown';
    }
    onCommandError(name, error) {
        if (!name.includes('CameraLiveStream'))
            return;
        if ((0, ApiError_1.isRateLimited)(error)) {
            Camera.rateLimitedUntil = Date.now() + Camera.RATE_LIMIT_BACKOFF_MS;
        }
        else if (/not available for streaming/i.test((0, ApiError_1.describeApiError)(error))) {
            this.streamUnavailable = true;
            this.nextStreamAttempt = Date.now() + Camera.UNAVAILABLE_RETRY_MS;
        }
    }
    // Called whenever the camera's on/off state changes (to keep HomeKit's controls in sync).
    addHomePowerListener(listener) {
        this.homePowerListeners.push(listener);
    }
    // Records the camera's on/off state and tells listeners when it changed.
    updateHomePower(on) {
        var _a;
        const changed = this.homePowerOn !== on;
        this.homePowerOn = on;
        if (changed) {
            for (const listener of this.homePowerListeners) {
                try {
                    listener(on);
                }
                catch (e) {
                    this.log.debug(`Power listener failed: ${(_a = e === null || e === void 0 ? void 0 : e.message) !== null && _a !== void 0 ? _a : e}`, this.getDisplayName());
                }
            }
        }
    }
    // The name set for the camera in the Google Home / Nest app, when SDM reports it.
    getCustomName() {
        var _a, _b;
        const info = (_b = (_a = this.device) === null || _a === void 0 ? void 0 : _a.traits) === null || _b === void 0 ? void 0 : _b[Traits.Constants.Info];
        return (info === null || info === void 0 ? void 0 : info.customName) || undefined;
    }
    // The room name SDM reports (the plugin shows "<room> Camera").
    getRoomName() {
        return this.displayName || undefined;
    }
    // True when Google Home says the camera is switched off (not the same as unreachable).
    isTurnedOff() {
        return this.homeControlActive && this.homePowerOn === false;
    }
    // True once Google has refused a stream because the camera is off or unreachable.
    isStreamUnavailable() {
        return this.streamUnavailable;
    }
    // A reason to refuse a stream request right now without calling Google (which only makes
    // rate limiting worse), or undefined if it is fine to try.
    streamBlockedReason() {
        if (this.isTurnedOff())
            return 'camera is turned off';
        const now = Date.now();
        if (now < Camera.rateLimitedUntil) {
            return `Google is rate-limiting stream requests, retrying in ${Math.ceil((Camera.rateLimitedUntil - now) / 1000)}s`;
        }
        if (this.streamUnavailable && now < this.nextStreamAttempt) {
            return 'camera is not available for streaming (turned off or offline)';
        }
        return undefined;
    }
    // True when the camera is offline: Google reports it, or it refused a stream as unavailable.
    async isOffline() {
        // With Google Home control the real state is known. A camera Google reports as OFFLINE is
        // always "No Response" in HomeKit; a camera that is switched off is too, unless the user
        // chose to show off cameras as plain tiles (homeOffAsNoResponse: false).
        if (this.homeControlActive && this.homePowerOn !== undefined) {
            if (this.homeConnectivity === 'OFFLINE')
                return true;
            return this.homeOffAsNoResponse && this.homePowerOn === false;
        }
        if (this.streamUnavailable)
            return true;
        const connectivity = await this.getTrait(Traits.Constants.Connectivity);
        return (connectivity === null || connectivity === void 0 ? void 0 : connectivity.status) === Traits.ConnectivityStatusType.OFFLINE;
    }
    // Logged at info level, but only when the source changes, so it stays quiet.
    noteSnapshotSource(source) {
        if (source === this.lastSnapshotSource)
            return;
        this.lastSnapshotSource = source;
        this.log.info(`Snapshot source: ${source}`, this.getDisplayName());
    }
    async getSnapshot() {
        var _a;
        for (let waited = 0; this.homeStatePending && waited < 5000; waited += 250) {
            await new Promise(resolve => setTimeout(resolve, 250));
        }
        // A camera switched off shows a plain tile (HomeKit adds its own Off label), never a
        // stale picture of what the camera saw before it was turned off.
        if (this.isTurnedOff()) {
            this.noteSnapshotSource('plain grey tile (camera is turned off)');
            return await fs_1.default.promises.readFile(path_1.default.join(__dirname, "..", "res", "camera-offline.jpg"));
        }
        // An offline camera gets a clear message instead of a stale picture or a logo.
        if (await this.isOffline()) {
            this.noteSnapshotSource('offline image (Google reports the camera as OFFLINE)');
            return await fs_1.default.promises.readFile(path_1.default.join(__dirname, "..", "res", "camera-offline.jpg"));
        }
        if (this.image) {
            this.noteSnapshotSource('recent event image');
            return this.image;
        }
        // Last frame cached from a live view (any age is better than a logo).
        if (this.snapshotFile) {
            try {
                const cached = await fs_1.default.promises.readFile(this.snapshotFile);
                if (cached.length > 0) {
                    this.noteSnapshotSource('cached frame from the last live view');
                    return cached;
                }
            }
            catch (e) {
                this.noteSnapshotSource(`logo (no cached frame yet: ${(_a = e === null || e === void 0 ? void 0 : e.code) !== null && _a !== void 0 ? _a : e})`);
            }
        }
        else {
            this.noteSnapshotSource('logo (snapshot caching is not enabled for this camera)');
        }
        //Nest cams do not have any method to get a current snapshot,
        //starting streams up just to retrieve one is slow and will cause
        //the SDM API to hit a rate limit of creating too many streams
        if ((await this.getVideoProtocol()) === Traits.ProtocolType.RTSP)
            return await fs_1.default.promises.readFile(path_1.default.join(__dirname, "..", "res", "nest-logo.jpg"));
        else
            return await fs_1.default.promises.readFile(path_1.default.join(__dirname, "..", "res", "google-logo.jpg"));
    }
    getResolutions() {
        return [
            [320, 180, 30],
            [320, 240, 15],
            [320, 240, 30],
            [480, 270, 30],
            [480, 360, 30],
            [640, 360, 30],
            [640, 480, 30],
            [1280, 720, 30],
            [1280, 960, 30],
            [1920, 1080, 30],
            [1600, 1200, 30]
        ];
    }
    async getEventImage(eventId, date) {
        const dateDiff = (Date.now() - date.getTime()) / 1000;
        if (dateDiff > Camera.MAX_EVENT_AGE_SECONDS) {
            this.log.debug(`Camera event image is too old (${dateDiff} sec), ignoring.`, this.getDisplayName());
            return;
        }
        try {
            const generateResponse = await this.executeCommand(Commands.Constants.CameraEventImage_GenerateImage, {
                eventId: eventId
            });
            if (!generateResponse)
                return;
            const imageResponse = await axios_1.default.get(generateResponse.url, {
                headers: {
                    'Authorization': 'Basic ' + generateResponse.token
                },
                responseType: 'text',
                responseEncoding: 'base64'
            });
            this.image = Buffer.from(imageResponse.data, 'base64');
            setTimeout(() => this.image = null, 10000);
            if (this.snapshotFile) {
                fs_1.default.promises.writeFile(this.snapshotFile, this.image)
                    .catch(e => this.log.debug(`Could not cache event image: ${e}`, this.getDisplayName()));
            }
        }
        catch (error) {
            this.log.error(`Could not execute event image GET request: ${(0, ApiError_1.describeApiError)(error)}`, this.getDisplayName());
        }
    }
    async getCameraLiveStream() {
        return await this.getTrait(Traits.Constants.CameraLiveStream);
    }
    async getVideoProtocol() {
        var _a;
        if ((_a = (await this.getCameraLiveStream())) === null || _a === void 0 ? void 0 : _a.supportedProtocols.includes(Traits.ProtocolType.WEB_RTC)) {
            return Traits.ProtocolType.WEB_RTC;
        }
        else {
            return Traits.ProtocolType.RTSP;
        }
    }
    async generateStream(params) {
        let result;
        if ((await this.getVideoProtocol()) === Traits.ProtocolType.WEB_RTC) {
            if (!params)
                throw new Error('Must specify params for WebRTC streams.');
            result = await this.executeCommand(Commands.Constants.CameraLiveStream_GenerateWebRtcStream, {
                offerSdp: params
            });
        }
        else {
            result = await this.executeCommand(Commands.Constants.CameraLiveStream_GenerateRtspStream);
        }
        if (result)
            this.streamUnavailable = false; // camera streams again
        return result;
    }
    async stopStream(id) {
        if ((await this.getVideoProtocol()) === Traits.ProtocolType.WEB_RTC) {
            await this.executeCommand(Commands.Constants.CameraLiveStream_StopWebRtcStream, {
                mediaSessionId: id
            });
        }
        else {
            await this.executeCommand(Commands.Constants.CameraLiveStream_StopRtspStream, {
                streamExtensionToken: id
            });
        }
    }
    isEventStale(event) {
        const ageSeconds = (Date.now() - new Date(event.timestamp).getTime()) / 1000;
        // Both a missing timestamp and an unparseable one land here: new Date(undefined)
        // and new Date('nonsense') each yield NaN from getTime(). Fail OPEN in that case
        // — treat the event as fresh and let it through. A malformed or absent timestamp
        // must never be able to silently swallow real motion or a doorbell ring; the cost
        // of being wrong that way is a missed alert, versus a duplicate one the other way.
        if (Number.isNaN(ageSeconds))
            return false;
        if (ageSeconds > Camera.MAX_EVENT_AGE_SECONDS) {
            this.log.debug(`Camera event is too old (${ageSeconds} sec), ignoring.`, this.getDisplayName());
            return true;
        }
        return false;
    }
    event(event) {
        super.event(event);
        if (this.isEventStale(event))
            return;
        lodash_1.default.forEach(event.resourceUpdate.events, (value, key) => {
            switch (key) {
                case Events.Constants.CameraMotion:
                case Events.Constants.CameraPerson:
                    if (event.eventThreadState && event.eventThreadState != Events_1.ThreadStateType.STARTED)
                        return;
                    this.getVideoProtocol()
                        .then(protocol => {
                        if (protocol === Traits.ProtocolType.WEB_RTC) {
                            if (this.onMotion)
                                this.onMotion();
                            if (this.onMotionSnapshot)
                                this.onMotionSnapshot();
                        }
                        else {
                            this.getEventImage(value.eventId, new Date(event.timestamp))
                                .then(() => {
                                if (this.onMotion)
                                    this.onMotion();
                            });
                        }
                    });
                    break;
                case Events.Constants.CameraSound:
                    if (event.eventThreadState && event.eventThreadState != Events_1.ThreadStateType.STARTED)
                        return;
                    this.getVideoProtocol()
                        .then(protocol => {
                        if (protocol === Traits.ProtocolType.RTSP) {
                            this.getEventImage(value.eventId, new Date(event.timestamp));
                        }
                    });
                    break;
            }
        });
    }
}
exports.Camera = Camera;
Camera.MAX_EVENT_AGE_SECONDS = 30;
// Google's stream quota is per project, so a rate limit hit by one camera applies to all of them.
Camera.rateLimitedUntil = 0;
Camera.RATE_LIMIT_BACKOFF_MS = 60 * 1000;
Camera.UNAVAILABLE_RETRY_MS = 30 * 1000;
//# sourceMappingURL=Camera.js.map