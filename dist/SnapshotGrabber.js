"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.SnapshotGrabber = void 0;
const child_process_1 = require("child_process");
const stream_1 = require("stream");
const NestStreamer_1 = require("./NestStreamer");
/**
 * Opens a short Nest stream, saves one frame to camera.snapshotFile, and closes the stream.
 * Used to refresh the cached snapshot on motion events. Never throws.
 */
class SnapshotGrabber {
    constructor(log, camera, config) {
        this.log = log;
        this.camera = camera;
        this.config = config;
        this.busy = false;
        this.lastGrab = 0;
    }
    isBusy() {
        return this.busy;
    }
    /** True if enough time has passed since the last grab (cooldown in seconds). */
    cooledDown(cooldownSeconds) {
        return Date.now() - this.lastGrab >= cooldownSeconds * 1000;
    }
    async grab() {
        var _a, _b;
        const file = this.camera.snapshotFile;
        if (!file || this.busy)
            return;
        this.busy = true;
        this.lastGrab = Date.now();
        const name = this.camera.getDisplayName();
        const streamer = await (0, NestStreamer_1.getStreamer)(this.log, this.camera, this.config);
        let initialized = false;
        try {
            this.log.debug('Grabbing snapshot after motion.', name);
            const nestStream = await streamer.initialize();
            initialized = true;
            const args = nestStream.args +
                ' -an -sn -dn -frames:v 1' +
                ' -vf scale=1280:-2' +
                ' -codec:v mjpeg -pix_fmt yuvj420p -q:v 4' +
                ' -f image2 -update 1 -atomic_writing 1 -y ' + file;
            let ffmpegPath = require('ffmpeg-for-homebridge');
            if (!ffmpegPath)
                ffmpegPath = 'ffmpeg';
            await new Promise((resolve) => {
                var _a, _b;
                const proc = (0, child_process_1.spawn)(ffmpegPath, args.split(/\s+/), { env: process.env, stdio: 'pipe' });
                const timer = setTimeout(() => {
                    this.log.debug('Snapshot grab timed out.', name);
                    proc.kill('SIGKILL');
                }, SnapshotGrabber.TIMEOUT_MS);
                (_a = proc.stdin) === null || _a === void 0 ? void 0 : _a.on('error', () => { });
                if (nestStream.stdin && proc.stdin) {
                    const sdp = new stream_1.Readable();
                    sdp._read = () => { };
                    sdp.push(nestStream.stdin);
                    sdp.push(null);
                    sdp.pipe(proc.stdin);
                }
                (_b = proc.stderr) === null || _b === void 0 ? void 0 : _b.resume();
                proc.on('error', (e) => {
                    this.log.error('Snapshot ffmpeg failed to start: ' + e.message, name);
                    clearTimeout(timer);
                    resolve();
                });
                proc.on('exit', (code) => {
                    clearTimeout(timer);
                    this.log.debug(`Snapshot ffmpeg exited with code ${code}.`, name);
                    resolve();
                });
            });
        }
        catch (e) {
            this.log.debug(`Snapshot grab failed: ${(_a = e === null || e === void 0 ? void 0 : e.message) !== null && _a !== void 0 ? _a : e}`, name);
        }
        finally {
            if (initialized) {
                try {
                    await streamer.teardown();
                }
                catch (e) {
                    this.log.debug(`Snapshot stream teardown failed: ${(_b = e === null || e === void 0 ? void 0 : e.message) !== null && _b !== void 0 ? _b : e}`, name);
                }
            }
            this.busy = false;
        }
    }
}
exports.SnapshotGrabber = SnapshotGrabber;
SnapshotGrabber.TIMEOUT_MS = 20000;
//# sourceMappingURL=SnapshotGrabber.js.map