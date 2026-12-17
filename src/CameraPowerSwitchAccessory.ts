import {createHash} from 'crypto';
import {API, Logger, PlatformAccessory} from 'homebridge';
import {Platform} from './Platform';
import {Camera} from './sdm/Camera';

/**
 * A plain on/off switch for one camera, shown as a normal tile in the Home app so a camera can be
 * switched on or off quickly (from its room, a widget, Siri, or an automation).
 *
 * It is a separate accessory from the camera, mirroring the same state as the camera's own
 * "Streaming & Recording: Off" setting. Assign it to the camera's room in the Home app so it
 * appears next to the camera. Only created when Google Home control is set up.
 */
export class CameraPowerSwitchAccessory {
    constructor(
        api: API,
        log: Logger,
        platform: Platform,
        accessory: PlatformAccessory,
        camera: Camera) {
        const hap = api.hap;

        const info = accessory.getService(hap.Service.AccessoryInformation) ?? accessory.addService(hap.Service.AccessoryInformation);
        info.setCharacteristic(hap.Characteristic.Manufacturer, 'Nest')
            .setCharacteristic(hap.Characteristic.Model, 'Camera power switch')
            // HomeKit allows at most 64 characters, and a device id is longer, so use a short hash of it.
            .setCharacteristic(hap.Characteristic.SerialNumber, createHash('sha1').update(camera.getName()).digest('hex').slice(0, 16) + '-power');

        const service = accessory.getService(hap.Service.Switch) ?? accessory.addService(hap.Service.Switch, accessory.displayName);

        service.getCharacteristic(hap.Characteristic.On)
            .onGet(() => {
                // Until Google Home has reported the state, say so honestly instead of guessing.
                if (camera.homePowerOn === undefined) {
                    throw new hap.HapStatusError(hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE);
                }
                return camera.homePowerOn;
            })
            .onSet(async (value) => {
                if (!camera.setHomePower) {
                    throw new hap.HapStatusError(hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE);
                }
                try {
                    await camera.setHomePower(value === true);
                } catch (e: any) {
                    log.error(`Could not turn the camera ${value ? 'on' : 'off'}: ${e?.message ?? e}`, camera.getDisplayName());
                    throw new hap.HapStatusError(hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE);
                }
            });

        camera.addHomePowerListener((on: boolean) => {
            service.updateCharacteristic(hap.Characteristic.On, on);
        });
    }
}
