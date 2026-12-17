"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.HomeMcpClient = void 0;
const axios_1 = __importDefault(require("axios"));
const ApiError_1 = require("../sdm/ApiError");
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
class HomeMcpClient {
    constructor(clientId, clientSecret, refreshToken, structureId) {
        this.clientId = clientId;
        this.clientSecret = clientSecret;
        this.refreshToken = refreshToken;
        this.structureId = structureId;
        this.accessTokenExpiresAt = 0;
    }
    /** Current state of every camera and doorbell Google Home lets this app see. */
    async getCameraStates() {
        var _a, _b, _c, _d, _e, _f, _g, _h;
        const args = { filter: { shortenedResourceTypes: CAMERA_TYPES } };
        if (this.structureId)
            args.structureId = this.structureId;
        const result = await this.callTool('list_home_states', args);
        const states = [];
        for (const entry of ((_a = result === null || result === void 0 ? void 0 : result.states) !== null && _a !== void 0 ? _a : [])) {
            if (typeof (entry === null || entry === void 0 ? void 0 : entry.id) !== 'string' || typeof (entry === null || entry === void 0 ? void 0 : entry.displayName) !== 'string')
                continue;
            const transport = (_d = (_c = (_b = entry.traits) === null || _b === void 0 ? void 0 : _b[TRANSPORT_TRAIT]) === null || _c === void 0 ? void 0 : _c.state) === null || _d === void 0 ? void 0 : _d.currentConnections;
            let on;
            if (Array.isArray(transport) && transport.length > 0) {
                on = transport.some((c) => (c === null || c === void 0 ? void 0 : c.transportStatus) === STATUS_ACTIVE);
            }
            states.push({
                id: entry.id,
                type: typeof entry.type === 'string' ? entry.type : CAMERA_TYPES[0],
                displayName: entry.displayName,
                on: on,
                connectivity: (_e = entry.resourceConnectivityState) !== null && _e !== void 0 ? _e : (_h = (_g = (_f = entry.traits) === null || _f === void 0 ? void 0 : _f.Connectivity) === null || _g === void 0 ? void 0 : _g.state) === null || _h === void 0 ? void 0 : _h.connectivity
            });
        }
        return states;
    }
    /** Switch a camera's streaming on or off. Throws if Google rejects the command. */
    async setCameraOn(camera, on) {
        var _a;
        const request = (extra) => ({
            homeActionRequests: [{
                    id: camera.id,
                    type: camera.type,
                    command: SET_STATUS_COMMAND,
                    parameters: { transportStatus: on ? STATUS_ACTIVE : STATUS_INACTIVE, ...extra }
                }]
        });
        try {
            await this.callTool('run_home_actions', request({}));
        }
        catch (error) {
            // Some devices want the connection id spelled out; retry once with the id seen in state.
            if (!/connection/i.test(String((_a = error === null || error === void 0 ? void 0 : error.message) !== null && _a !== void 0 ? _a : '')))
                throw error;
            await this.callTool('run_home_actions', request({ connectionId: 0 }));
        }
    }
    async getAccessToken() {
        if (this.accessToken && Date.now() < this.accessTokenExpiresAt - 60000)
            return this.accessToken;
        if (!this.refreshing) {
            this.refreshing = (async () => {
                try {
                    const body = new URLSearchParams({
                        client_id: this.clientId,
                        client_secret: this.clientSecret,
                        refresh_token: this.refreshToken,
                        grant_type: 'refresh_token'
                    });
                    const response = await axios_1.default.post(TOKEN_URL, body.toString(), {
                        headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
                    });
                    this.accessToken = response.data.access_token;
                    this.accessTokenExpiresAt = Date.now() + (Number(response.data.expires_in) || 3000) * 1000;
                    return this.accessToken;
                }
                catch (error) {
                    throw new Error(`Google Home sign-in failed: ${(0, ApiError_1.describeApiError)(error)}${(0, ApiError_1.signInHint)(error)}`);
                }
                finally {
                    this.refreshing = undefined;
                }
            })();
        }
        return this.refreshing;
    }
    async callTool(name, args) {
        var _a, _b, _c, _d, _e, _f, _g, _h, _j, _k, _l, _m;
        const token = await this.getAccessToken();
        let text;
        try {
            const response = await axios_1.default.post(MCP_URL, {
                jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: name, arguments: args }
            }, {
                headers: { Authorization: 'Bearer ' + token, Accept: 'application/json, text/event-stream' },
                responseType: 'text',
                transformResponse: [(data) => data],
                timeout: 20000
            });
            text = String(response.data);
        }
        catch (error) {
            if (((_a = error === null || error === void 0 ? void 0 : error.response) === null || _a === void 0 ? void 0 : _a.status) === 401)
                this.accessToken = undefined;
            const rateLimited = ((_b = error === null || error === void 0 ? void 0 : error.response) === null || _b === void 0 ? void 0 : _b.status) === 429;
            throw Object.assign(new Error(`Google Home ${name} failed: ${(0, ApiError_1.describeApiError)(error)}`), { rateLimited });
        }
        // The server answers with plain JSON or a server-sent event stream.
        if (/^data:/m.test(text)) {
            text = text.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trim()).join('\n');
        }
        const message = JSON.parse(text);
        if (message.error) {
            throw new Error(`Google Home ${name} error: ${String((_c = message.error.message) !== null && _c !== void 0 ? _c : 'unknown').slice(0, 300)}`);
        }
        if ((_d = message.result) === null || _d === void 0 ? void 0 : _d.isError) {
            const detail = (_h = (_g = (_f = (_e = message.result) === null || _e === void 0 ? void 0 : _e.content) === null || _f === void 0 ? void 0 : _f[0]) === null || _g === void 0 ? void 0 : _g.text) !== null && _h !== void 0 ? _h : 'unknown';
            throw new Error(`Google Home ${name} error: ${String(detail).slice(0, 300)}`);
        }
        if ((_j = message.result) === null || _j === void 0 ? void 0 : _j.structuredContent)
            return message.result.structuredContent;
        const content = (_m = (_l = (_k = message.result) === null || _k === void 0 ? void 0 : _k.content) === null || _l === void 0 ? void 0 : _l[0]) === null || _m === void 0 ? void 0 : _m.text;
        return content ? JSON.parse(content) : {};
    }
}
exports.HomeMcpClient = HomeMcpClient;
//# sourceMappingURL=HomeMcpClient.js.map