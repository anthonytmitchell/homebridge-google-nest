import axios from 'axios';
import {describeApiError, signInHint} from '../sdm/ApiError';

/**
 * Minimal client for Google's Home MCP server (https://home.googleapis.com/mcp), the official
 * Google Home interface that can read a camera's on/off state and switch it.
 *
 * Only what the plugin needs: list camera states, and set a camera on or off. It is read from
 * and written to through three MCP tools: list_home_states and run_home_actions.
 *
 * Credentials: an OAuth refresh token for the scope home.platform.v2. Tokens are never logged;
 * errors are summarised with describeApiError, which leaves request headers out.
 */

const MCP_URL = 'https://home.googleapis.com/mcp';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SET_STATUS_COMMAND = 'google.PushAvStreamTransportTrait.SetTransportStatus';
const TRANSPORT_TRAIT = 'google.PushAvStreamTransport';
const STATUS_ACTIVE = 'TRANSPORT_STATUS_ENUM_ACTIVE';
const STATUS_INACTIVE = 'TRANSPORT_STATUS_ENUM_INACTIVE';
const CAMERA_TYPES = ['GoogleCameraDevice', 'GoogleDoorbellDevice'];

export interface HomeCameraState {
    /** Short id used in commands, e.g. "device@755". It can change, so re-read it from each poll. */
    id: string;
    /** The type Google reports, needed when sending a command. */
    type: string;
    /** Name shown in the Google Home app, e.g. "Kitchen Camera". */
    displayName: string;
    /** True when streaming is on, false when switched off, undefined when Google did not say. */
    on: boolean | undefined;
    /** ONLINE, OFFLINE or PARTIAL_ONLINE when Google reports it. */
    connectivity: string | undefined;
}

export class HomeMcpClient {
    private accessToken: string | undefined;
    private accessTokenExpiresAt = 0;
    private refreshing: Promise<string> | undefined;

    constructor(
        private readonly clientId: string,
        private readonly clientSecret: string,
        private readonly refreshToken: string,
        private readonly structureId?: string) {
    }

    /** Current state of every camera and doorbell Google Home lets this app see. */
    async getCameraStates(): Promise<HomeCameraState[]> {
        const args: Record<string, unknown> = {filter: {shortenedResourceTypes: CAMERA_TYPES}};
        if (this.structureId) args.structureId = this.structureId;
        const result = await this.callTool('list_home_states', args);

        const states: HomeCameraState[] = [];
        for (const entry of (result?.states ?? [])) {
            if (typeof entry?.id !== 'string' || typeof entry?.displayName !== 'string') continue;
            const transport = entry.traits?.[TRANSPORT_TRAIT]?.state?.currentConnections;
            let on: boolean | undefined;
            if (Array.isArray(transport) && transport.length > 0) {
                on = transport.some((c: any) => c?.transportStatus === STATUS_ACTIVE);
            }
            states.push({
                id: entry.id,
                type: typeof entry.type === 'string' ? entry.type : CAMERA_TYPES[0],
                displayName: entry.displayName,
                on: on,
                connectivity: entry.resourceConnectivityState ?? entry.traits?.Connectivity?.state?.connectivity
            });
        }
        return states;
    }

    /** Switch a camera's streaming on or off. Throws if Google rejects the command. */
    async setCameraOn(camera: Pick<HomeCameraState, 'id' | 'type'>, on: boolean): Promise<void> {
        const request = (extra: Record<string, unknown>) => ({
            homeActionRequests: [{
                id: camera.id,
                type: camera.type,
                command: SET_STATUS_COMMAND,
                parameters: {transportStatus: on ? STATUS_ACTIVE : STATUS_INACTIVE, ...extra}
            }]
        });
        try {
            await this.callTool('run_home_actions', request({}));
        } catch (error: any) {
            // Some devices want the connection id spelled out; retry once with the id seen in state.
            if (!/connection/i.test(String(error?.message ?? ''))) throw error;
            await this.callTool('run_home_actions', request({connectionId: 0}));
        }
    }

    private async getAccessToken(): Promise<string> {
        if (this.accessToken && Date.now() < this.accessTokenExpiresAt - 60000) return this.accessToken;
        if (!this.refreshing) {
            this.refreshing = (async () => {
                try {
                    const body = new URLSearchParams({
                        client_id: this.clientId,
                        client_secret: this.clientSecret,
                        refresh_token: this.refreshToken,
                        grant_type: 'refresh_token'
                    });
                    const response = await axios.post(TOKEN_URL, body.toString(), {
                        headers: {'Content-Type': 'application/x-www-form-urlencoded'}
                    });
                    this.accessToken = response.data.access_token as string;
                    this.accessTokenExpiresAt = Date.now() + (Number(response.data.expires_in) || 3000) * 1000;
                    return this.accessToken;
                } catch (error: any) {
                    throw new Error(`Google Home sign-in failed: ${describeApiError(error)}${signInHint(error)}`);
                } finally {
                    this.refreshing = undefined;
                }
            })();
        }
        return this.refreshing;
    }

    private async callTool(name: string, args: Record<string, unknown>): Promise<any> {
        const token = await this.getAccessToken();
        let text: string;
        try {
            const response = await axios.post(MCP_URL, {
                jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name: name, arguments: args}
            }, {
                headers: {Authorization: 'Bearer ' + token, Accept: 'application/json, text/event-stream'},
                responseType: 'text',
                transformResponse: [(data: any) => data],
                timeout: 20000
            });
            text = String(response.data);
        } catch (error: any) {
            if (error?.response?.status === 401) this.accessToken = undefined;
            const rateLimited = error?.response?.status === 429;
            throw Object.assign(new Error(`Google Home ${name} failed: ${describeApiError(error)}`), {rateLimited});
        }

        // The server answers with plain JSON or a server-sent event stream.
        if (/^data:/m.test(text)) {
            text = text.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trim()).join('\n');
        }
        const message = JSON.parse(text);
        if (message.error) {
            throw new Error(`Google Home ${name} error: ${String(message.error.message ?? 'unknown').slice(0, 300)}`);
        }
        if (message.result?.isError) {
            const detail = message.result?.content?.[0]?.text ?? 'unknown';
            throw new Error(`Google Home ${name} error: ${String(detail).slice(0, 300)}`);
        }
        if (message.result?.structuredContent) return message.result.structuredContent;
        const content = message.result?.content?.[0]?.text;
        return content ? JSON.parse(content) : {};
    }
}
