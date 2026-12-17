import {spawn} from 'child_process';
import {Readable} from 'stream';
import {Logger} from 'homebridge';
import {Camera} from './sdm/Camera';
import {Config} from './Config';
import {getStreamer} from './NestStreamer';

/**
 * Opens a short Nest stream, saves one frame to camera.snapshotFile, and closes the stream.
 * Used to refresh the cached snapshot on motion events. Never throws.
 */
export class SnapshotGrabber {
    private static readonly TIMEOUT_MS = 20000;

    private busy = false;
    private lastGrab = 0;

    constructor(private log: Logger, private camera: Camera, private config: Config) {}

    isBusy(): boolean {
        return this.busy;
    }

    /** True if enough time has passed since the last grab (cooldown in seconds). */
    cooledDown(cooldownSeconds: number): boolean {
        return Date.now() - this.lastGrab >= cooldownSeconds * 1000;
    }

    async grab(): Promise<void> {
        const file = this.camera.snapshotFile;
        if (!file || this.busy) return;
        this.busy = true;
        this.lastGrab = Date.now();
        const name = this.camera.getDisplayName();
        const streamer = await getStreamer(this.log, this.camera, this.config);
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
            if (!ffmpegPath) ffmpegPath = 'ffmpeg';

            await new Promise<void>((resolve) => {
                const proc = spawn(ffmpegPath, args.split(/\s+/), {env: process.env, stdio: 'pipe'});
                const timer = setTimeout(() => {
                    this.log.debug('Snapshot grab timed out.', name);
                    proc.kill('SIGKILL');
                }, SnapshotGrabber.TIMEOUT_MS);

                proc.stdin?.on('error', () => { /* EPIPE once ffmpeg is done is fine */ });
                if (nestStream.stdin && proc.stdin) {
                    const sdp = new Readable();
                    sdp._read = () => { };
                    sdp.push(nestStream.stdin);
                    sdp.push(null);
                    sdp.pipe(proc.stdin);
                }
                proc.stderr?.resume();
                proc.on('error', (e: Error) => {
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
        } catch (e: any) {
            this.log.debug(`Snapshot grab failed: ${e?.message ?? e}`, name);
        } finally {
            if (initialized) {
                try {
                    await streamer.teardown();
                } catch (e: any) {
                    this.log.debug(`Snapshot stream teardown failed: ${e?.message ?? e}`, name);
                }
            }
            this.busy = false;
        }
    }
}
