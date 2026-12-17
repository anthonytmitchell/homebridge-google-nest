import {Device} from './Device';
import * as Responses from './Responses';
import {GenerateRtspStream, GenerateWebRtcStream} from './Responses';
import * as Events from './Events';
import {ResourceEventEvent, ThreadStateType} from './Events';
import * as Commands from './Commands';
import {CameraLiveStream_GenerateWebRtcStream} from './Commands';
import axios from 'axios';
import fs from "fs";
import path from "path";
import _ from "lodash";
import * as Traits from "./Traits";
import {describeApiError, isRateLimited} from "./ApiError";

export class Camera extends Device {

    protected static readonly MAX_EVENT_AGE_SECONDS = 30;

    private image: Buffer | null = null;

    getDisplayName(): string {
        return this.displayName ? this.displayName + ' Camera' : 'Unknown';
    }

    onMotion: (() => void) | undefined;

    // Called on motion/person events from WebRTC cameras (which have no event image), so a
    // fresh snapshot can be grabbed from a short stream.
    onMotionSnapshot: (() => void) | undefined;

    // Where the last frame seen during a live view is kept. Set by the streaming delegate.
    snapshotFile: string | undefined;

    // Google's stream quota is per project, so a rate limit hit by one camera applies to all of them.
    private static rateLimitedUntil = 0;
    private static readonly RATE_LIMIT_BACKOFF_MS = 60 * 1000;

    // Set when Google says "The camera is not available for streaming" (turned off / unreachable).
    private streamUnavailable = false;
    private nextStreamAttempt = 0;
    private static readonly UNAVAILABLE_RETRY_MS = 30 * 1000;

    protected onCommandError(name: string, error: any): void {
        if (!name.includes('CameraLiveStream')) return;
        if (isRateLimited(error)) {
            Camera.rateLimitedUntil = Date.now() + Camera.RATE_LIMIT_BACKOFF_MS;
        } else if (/not available for streaming/i.test(describeApiError(error))) {
            this.streamUnavailable = true;
            this.nextStreamAttempt = Date.now() + Camera.UNAVAILABLE_RETRY_MS;
        }
    }

    // ---- Google Home control (set up by HomeCameraControl when a Home refresh token is configured)
    // Name matched in the Google Home app, e.g. "Kitchen Camera".
    homeName: string | undefined;
    // True/false once Google Home has told us whether streaming is on; undefined until known.
    homePowerOn: boolean | undefined;
    // ONLINE / OFFLINE / PARTIAL_ONLINE as reported by Google Home.
    homeConnectivity: string | undefined;
    // True once this camera is matched to a Google Home camera and its state is being read.
    homeControlActive = false;
    // Show a camera that is switched off as "No Response" in HomeKit (set from the plugin config).
    homeOffAsNoResponse = true;
    // True from startup until the first read from Google Home has finished, so a snapshot request
    // right after a restart waits briefly instead of showing a picture from before the camera was turned off.
    homeStatePending = false;
    // Switches the camera on or off through Google Home. Set by HomeCameraControl.
    setHomePower: ((on: boolean) => Promise<void>) | undefined;
    // When HomeKit (or the power switch) last sent an on/off command, so a poll that still shows the
    // old state a moment later does not flip the switch back.
    homePowerCommandedAt = 0;

    private readonly homePowerListeners: Array<(on: boolean) => void> = [];

    // Called whenever the camera's on/off state changes (to keep HomeKit's controls in sync).
    addHomePowerListener(listener: (on: boolean) => void): void {
        this.homePowerListeners.push(listener);
    }

    // Records the camera's on/off state and tells listeners when it changed.
    updateHomePower(on: boolean): void {
        const changed = this.homePowerOn !== on;
        this.homePowerOn = on;
        if (changed) {
            for (const listener of this.homePowerListeners) {
                try {
                    listener(on);
                } catch (e: any) {
                    this.log.debug(`Power listener failed: ${e?.message ?? e}`, this.getDisplayName());
                }
            }
        }
    }

    // The name set for the camera in the Google Home / Nest app, when SDM reports it.
    getCustomName(): string | undefined {
        const info = this.device?.traits?.[Traits.Constants.Info] as Traits.Info | undefined;
        return info?.customName || undefined;
    }

    // The room name SDM reports (the plugin shows "<room> Camera").
    getRoomName(): string | undefined {
        return this.displayName || undefined;
    }

    // True when Google Home says the camera is switched off (not the same as unreachable).
    isTurnedOff(): boolean {
        return this.homeControlActive && this.homePowerOn === false;
    }

    // True once Google has refused a stream because the camera is off or unreachable.
    isStreamUnavailable(): boolean {
        return this.streamUnavailable;
    }

    // A reason to refuse a stream request right now without calling Google (which only makes
    // rate limiting worse), or undefined if it is fine to try.
    streamBlockedReason(): string | undefined {
        if (this.isTurnedOff()) return 'camera is turned off';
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
    async isOffline(): Promise<boolean> {
        // With Google Home control the real state is known. A camera Google reports as OFFLINE is
        // always "No Response" in HomeKit; a camera that is switched off is too, unless the user
        // chose to show off cameras as plain tiles (homeOffAsNoResponse: false).
        if (this.homeControlActive && this.homePowerOn !== undefined) {
            if (this.homeConnectivity === 'OFFLINE') return true;
            return this.homeOffAsNoResponse && this.homePowerOn === false;
        }
        if (this.streamUnavailable) return true;
        const connectivity = await this.getTrait<Traits.Connectivity>(Traits.Constants.Connectivity);
        return connectivity?.status === Traits.ConnectivityStatusType.OFFLINE;
    }

    private lastSnapshotSource: string | undefined;

    // Logged at info level, but only when the source changes, so it stays quiet.
    private noteSnapshotSource(source: string): void {
        if (source === this.lastSnapshotSource) return;
        this.lastSnapshotSource = source;
        this.log.info(`Snapshot source: ${source}`, this.getDisplayName());
    }

    async getSnapshot(): Promise<Buffer | undefined> {
        for (let waited = 0; this.homeStatePending && waited < 5000; waited += 250) {
            await new Promise(resolve => setTimeout(resolve, 250));
        }

        // A camera switched off shows a plain tile (HomeKit adds its own Off label), never a
        // stale picture of what the camera saw before it was turned off.
        if (this.isTurnedOff()) {
            this.noteSnapshotSource('plain grey tile (camera is turned off)');
            return await fs.promises.readFile(path.join(__dirname, "..", "res", "camera-offline.jpg"));
        }

        // An offline camera gets a clear message instead of a stale picture or a logo.
        if (await this.isOffline()) {
            this.noteSnapshotSource('offline image (Google reports the camera as OFFLINE)');
            return await fs.promises.readFile(path.join(__dirname, "..", "res", "camera-offline.jpg"));
        }

        if (this.image) {
            this.noteSnapshotSource('recent event image');
            return this.image;
        }

        // Last frame cached from a live view (any age is better than a logo).
        if (this.snapshotFile) {
            try {
                const cached = await fs.promises.readFile(this.snapshotFile);
                if (cached.length > 0) {
                    this.noteSnapshotSource('cached frame from the last live view');
                    return cached;
                }
            } catch (e: any) {
                this.noteSnapshotSource(`logo (no cached frame yet: ${e?.code ?? e})`);
            }
        } else {
            this.noteSnapshotSource('logo (snapshot caching is not enabled for this camera)');
        }

        //Nest cams do not have any method to get a current snapshot,
        //starting streams up just to retrieve one is slow and will cause
        //the SDM API to hit a rate limit of creating too many streams
        if ((await this.getVideoProtocol()) === Traits.ProtocolType.RTSP)
            return await fs.promises.readFile(path.join(__dirname, "..", "res", "nest-logo.jpg"));
        else
            return await fs.promises.readFile(path.join(__dirname, "..", "res", "google-logo.jpg"));
    }

    getResolutions(): [number, number, number][] {
        return [
            [320, 180, 30],
            [320, 240, 15], // Apple Watch requires this configuration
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

    async getEventImage(eventId: string, date: Date): Promise<void> {

        const dateDiff = (Date.now() - date.getTime())/1000;
        if (dateDiff > Camera.MAX_EVENT_AGE_SECONDS) {
            this.log.debug(`Camera event image is too old (${dateDiff} sec), ignoring.`, this.getDisplayName());
            return;
        }

        try {
            const generateResponse = await this.executeCommand<Commands.CameraEventImage_GenerateImage, Responses.GenerateImage>(Commands.Constants.CameraEventImage_GenerateImage, {
                eventId: eventId
            });

            if (!generateResponse) return;

            const imageResponse = await axios.get(generateResponse.url, {
                headers: {
                    'Authorization': 'Basic ' + generateResponse.token
                },
                responseType: 'text',
                responseEncoding: 'base64'
            });
            this.image = Buffer.from(imageResponse.data, 'base64');
            setTimeout(() => this.image = null, 10000);
            if (this.snapshotFile) {
                fs.promises.writeFile(this.snapshotFile, this.image)
                    .catch(e => this.log.debug(`Could not cache event image: ${e}`, this.getDisplayName()));
            }
        } catch (error: any) {
            this.log.error(`Could not execute event image GET request: ${describeApiError(error)}`, this.getDisplayName());
        }
    }

    async getCameraLiveStream(): Promise<Traits.CameraLiveStream | null> {
        return await this.getTrait<Traits.CameraLiveStream>(Traits.Constants.CameraLiveStream);
    }

    async getVideoProtocol(): Promise<Traits.ProtocolType> {
        if ((await this.getCameraLiveStream())?.supportedProtocols.includes(Traits.ProtocolType.WEB_RTC)) {
            return Traits.ProtocolType.WEB_RTC;
        } else {
            return Traits.ProtocolType.RTSP;
        }
    }

    async generateStream(params?: string): Promise<GenerateRtspStream | GenerateWebRtcStream | undefined> {
        let result: GenerateRtspStream | GenerateWebRtcStream | undefined;
        if ((await this.getVideoProtocol()) === Traits.ProtocolType.WEB_RTC) {
            if (!params)
                throw new Error('Must specify params for WebRTC streams.');
            result = await this.executeCommand<CameraLiveStream_GenerateWebRtcStream, GenerateWebRtcStream>(Commands.Constants.CameraLiveStream_GenerateWebRtcStream, {
                offerSdp: params
            })
        } else {
            result = await this.executeCommand<null, GenerateRtspStream>(Commands.Constants.CameraLiveStream_GenerateRtspStream)
        }
        if (result) this.streamUnavailable = false; // camera streams again
        return result;
    }

    async stopStream(id: string): Promise<void> {
        if ((await this.getVideoProtocol()) === Traits.ProtocolType.WEB_RTC) {
            await this.executeCommand<Commands.CameraLiveStream_StopWebRtcStream, null>(Commands.Constants.CameraLiveStream_StopWebRtcStream, {
                mediaSessionId: id
            });
        } else {
            await this.executeCommand<Commands.CameraLiveStream_StopRtspStream, null>(Commands.Constants.CameraLiveStream_StopRtspStream, {
                streamExtensionToken: id
            });
        }
    }

    protected isEventStale(event: Events.Event): boolean {
        const ageSeconds = (Date.now() - new Date(event.timestamp).getTime())/1000;

        // Both a missing timestamp and an unparseable one land here: new Date(undefined)
        // and new Date('nonsense') each yield NaN from getTime(). Fail OPEN in that case
        // — treat the event as fresh and let it through. A malformed or absent timestamp
        // must never be able to silently swallow real motion or a doorbell ring; the cost
        // of being wrong that way is a missed alert, versus a duplicate one the other way.
        if (Number.isNaN(ageSeconds)) return false;

        if (ageSeconds > Camera.MAX_EVENT_AGE_SECONDS) {
            this.log.debug(`Camera event is too old (${ageSeconds} sec), ignoring.`, this.getDisplayName());
            return true;
        }

        return false;
    }

    event(event: ResourceEventEvent): void {
        super.event(event);
        if (this.isEventStale(event)) return;

        _.forEach(event.resourceUpdate.events, (value, key) => {
            switch (key) {
                case Events.Constants.CameraMotion:
                case Events.Constants.CameraPerson:

                    if (event.eventThreadState && event.eventThreadState != ThreadStateType.STARTED)
                        return;

                    this.getVideoProtocol()
                        .then(protocol => {
                            if (protocol === Traits.ProtocolType.WEB_RTC) {
                                if (this.onMotion)
                                    this.onMotion();
                                if (this.onMotionSnapshot)
                                    this.onMotionSnapshot();
                            } else {
                                this.getEventImage((value as Events.CameraMotion).eventId, new Date(event.timestamp))
                                    .then(() => {
                                        if (this.onMotion)
                                            this.onMotion();
                                    });
                            }
                        });
                    break;
                case Events.Constants.CameraSound:

                    if (event.eventThreadState && event.eventThreadState != ThreadStateType.STARTED)
                        return;

                    this.getVideoProtocol()
                        .then(protocol => {
                            if (protocol === Traits.ProtocolType.RTSP) {
                                this.getEventImage((value as Events.CameraSound).eventId, new Date(event.timestamp));
                            }
                        });
                    break;
            }
        });
    }
}
