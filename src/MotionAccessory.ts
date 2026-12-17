import {
    PlatformAccessory,
    Logger, API, Service, Nullable, CharacteristicValue
} from 'homebridge';
import {Platform} from './Platform';
import {Config} from './Config';
import {Camera} from "./sdm/Camera";
import {Accessory} from "./Accessory";

export abstract class MotionAccessory<T extends Camera> extends Accessory<T> {
    private readonly motionService: Service;
    private lastMotion: number | undefined;
    private readonly motionDecay: number = 20000;

    constructor(
        api: API,
        log: Logger,
        platform: Platform,
        accessory: PlatformAccessory,
        device: T) {
        super(api, log, platform, accessory, device);

        //create a new Motion service
        this.motionService = <Service>accessory.getService(this.api.hap.Service.MotionSensor);
        if (!this.motionService) {
            this.motionService = accessory.addService(this.api.hap.Service.MotionSensor);
        }
        this.motionService.getCharacteristic(this.platform.Characteristic.MotionDetected)
            .onGet(this.handleMotionDetectedGet.bind(this));

        this.device.onMotion = this.handleMotion.bind(this);
    }

    private handleMotion() {
        this.log.debug('Motion detected!', this.accessory.displayName);
        this.lastMotion = Date.now();
        this.motionService.updateCharacteristic(this.platform.Characteristic.MotionDetected, true);
        setTimeout(() => {
            if (!this.lastMotion || Date.now() - this.lastMotion > this.motionDecay) {
                this.lastMotion = undefined;
                this.motionService.updateCharacteristic(this.platform.Characteristic.MotionDetected, false);
            }
        }, this.motionDecay)
    }

    private async handleMotionDetectedGet(): Promise<Nullable<CharacteristicValue>> {
        // A camera that is off: fail the read, which makes the Home app show the whole accessory
        // as "No Response" (and keep showing it) instead of a stale picture.
        // Only in "noResponse" mode: in the default "image" mode the tile shows a No Response look-alike
        // picture and the camera stays reachable, so HomeKit does not draw a second message over it.
        const config = this.platform.platformConfig as unknown as Config;
        if (config.offlineSnapshot === 'noResponse' && config.offlineNoResponse !== false && await this.device.isOffline()) {
            throw new this.api.hap.HapStatusError(this.api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE);
        }
        return !!(this.lastMotion && Date.now() - this.lastMotion <= this.motionDecay);
    }
}
